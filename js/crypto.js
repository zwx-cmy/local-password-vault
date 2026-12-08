// crypto.js —— 唯一允许接触密码学原语的模块。
// v2: Argon2id（@noble/hashes，本地 vendor，RFC 9106）派生主密钥；
//     v1 PBKDF2 仅保留用于迁移解密旧库。
// AES-256-GCM 与 HKDF 仍用浏览器原生 Web Crypto。不打印、不存储明文或密钥。
import { CFG } from './config.js';
import { argon2idAsync } from './vendor/noble/argon2.js';

const enc = new TextEncoder();
const dec = new TextDecoder();

export function utf8(s) { return enc.encode(s); }
export function fromUtf8(bytes) { return dec.decode(bytes); }

// 唯一的随机源：Web Crypto 的 CSPRNG。禁止 Math.random 参与任何安全参数。
export function randomBytes(n) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

export function newUuid() {
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}

// 尽力清零：Uint8Array 可覆盖；JS 字符串不可变，无法真正清零。
export function wipe(bytes) {
  if (bytes && bytes.fill) bytes.fill(0);
}

export function toB64(bytes) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  }
  return btoa(s);
}

export function fromB64(s) {
  if (typeof s !== 'string' || s.length > CFG.MAX_CT_B64) throw new Error('bad base64');
  const raw = atob(s);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

// SHA-256 摘要（仅用于备份容器的完整性/损坏检测，不参与密钥派生）。
// 真正的防篡改由内部 AES-GCM 认证标签保证。
export async function sha256B64(text) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return toB64(new Uint8Array(digest));
}

// 恒定时间字符串比较，避免通过校验时序泄漏信息。
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// v1 兼容：PBKDF2 原始输出，仅用于读取旧库与迁移，不用于新建库。
export async function pbkdf2Bits(passwordBytes, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', passwordBytes, 'PBKDF2', false, ['deriveBits']);
  try {
    return new Uint8Array(await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: CFG.KDF.LEGACY_HASH, salt, iterations },
      base, CFG.KDF.KEY_BITS
    ));
  } finally {
    wipe(passwordBytes);
  }
}

// v2 主密钥派生：Argon2id。异步分块以免长时间阻塞 UI 线程。
// 参数由调用方传入（v2 用 CFG，旧库迁移用旧参数）。
export async function argon2idBits(passwordBytes, salt, params, onProgress) {
  try {
    return await argon2idAsync(passwordBytes, salt, {
      m: params.memoryCost,
      t: params.timeCost,
      p: params.parallelism,
      dkLen: CFG.KDF.KEY_BITS / 8,
      maxmem: CFG.KDF.MAX_MEMORY_COST * 1024,
      onProgress,
      asyncTick: 8,
    });
  } finally {
    wipe(passwordBytes);
  }
}

// HKDF 分域：同一主密钥派生出用途不同的两个子密钥。
// version 决定域分隔符，v1/v2 子密钥不可混用。
async function hkdfSubkey(masterBits, salt, info, extractable = false) {
  const base = await crypto.subtle.importKey('raw', masterBits, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode(info) },
    base,
    { name: CFG.AES.NAME, length: CFG.KDF.KEY_BITS },
    extractable,
    ['encrypt', 'decrypt']
  );
}

// kdf 对象来自库文件：{name, ...}。
// 返回 { wrapKey, dataKey }，均为不可导出的 CryptoKey 句柄。
export async function deriveKeys(passwordBytes, salt, kdf, version, onProgress) {
  let master;
  if (kdf.name === CFG.KDF.NAME) {
    master = await argon2idBits(passwordBytes, salt, {
      memoryCost: kdf.memoryCost,
      timeCost: kdf.timeCost,
      parallelism: kdf.parallelism,
    }, onProgress);
  } else if (kdf.name === CFG.KDF.LEGACY_NAME) {
    master = await pbkdf2Bits(passwordBytes, salt, kdf.iterations);
  } else {
    throw new Error('不支持的密钥派生算法');
  }
  const prefix = CFG.AAD.versionPrefix(version);
  try {
    return {
      wrapKey: await hkdfSubkey(master, salt, prefix + '/verifier/key'),
      // dataKey 句柄可导出，仅用于可选的"免主密码进入"功能：
      // 用户明确开启时才 export 并封装落盘。extractable 不影响加解密正确性，
      // 真正的安全边界是"是否存在本机免密槽位"，默认不存在。
      dataKey: await hkdfSubkey(master, salt, prefix + '/entry/key', true),
    };
  } finally {
    wipe(master);
  }
}

// ===== 免主密码进入：受控的密钥导出/导入（仅 vault.js 调用）=====
// 把会话中的 dataKey 句柄导出为原始字节，供封装后写入本机槽位。
export async function exportKeyBytes(key) {
  return new Uint8Array(await crypto.subtle.exportKey('raw', key));
}

// 从本机槽位恢复 dataKey 句柄。恢复出的句柄设为不可导出，
// 避免落盘字节在会话中被二次导出扩散。
export async function importDataKey(bytes) {
  return crypto.subtle.importKey('raw', bytes,
    { name: CFG.AES.NAME, length: CFG.KDF.KEY_BITS }, false, ['encrypt', 'decrypt']);
}

// 免密槽位校验器的 AAD 域，与条目/校验器域隔离，防止跨用途替换。
export function autoCheckAad(version = CFG.VERSION) {
  return utf8(CFG.AAD.versionPrefix(version) + '/auto-check');
}

// 原始 AES-GCM 接口，供测试向量使用；业务代码只调用 sealText/openText。
export async function aesGcmEncryptRaw(key, iv, plaintext, aad) {
  return new Uint8Array(await crypto.subtle.encrypt(
    { name: CFG.AES.NAME, iv, tagLength: CFG.AES.TAG_BITS, additionalData: aad },
    key, plaintext
  ));
}
export async function aesGcmDecryptRaw(key, iv, ciphertext, aad) {
  return new Uint8Array(await crypto.subtle.decrypt(
    { name: CFG.AES.NAME, iv, tagLength: CFG.AES.TAG_BITS, additionalData: aad },
    key, ciphertext
  ));
}

export function verifierAad(version = CFG.VERSION) {
  return utf8(CFG.AAD.versionPrefix(version) + '/verifier');
}
export function entryAad(id, version = CFG.VERSION) {
  return utf8(CFG.AAD.versionPrefix(version) + '/entry|' + id);
}

// 每条消息独立随机 IV；AAD 绑定用途、版本与条目 ID。
export async function sealText(key, text, aad) {
  const iv = randomBytes(CFG.AES.IV_BYTES);
  const ct = await aesGcmEncryptRaw(key, iv, utf8(text), aad);
  return { iv: toB64(iv), ct: toB64(ct) };
}

export async function openText(key, rec, aad) {
  const pt = await aesGcmDecryptRaw(key, fromB64(rec.iv), fromB64(rec.ct), aad);
  try { return fromUtf8(pt); } finally { wipe(pt); }
}
