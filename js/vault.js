// vault.js —— 保险库状态机。负责：创建/解锁/锁定、条目增删改查、备份导入导出、v1→v2 迁移。
// 明文条目仅存在于本模块的 session.plaintext，锁定后立刻清空引用；
// 任何持久化接口写入的都是密文。
import { CFG } from './config.js';
import * as C from './crypto.js';
import * as S from './store.js';
import * as B from './backup.js';

let session = null;

export function isUnlocked() { return session !== null; }
export async function hasVault() { return (await S.loadVault()) !== null; }
export async function getVaultVersion() {
  const v = await S.loadVault();
  return v ? v.version : null;
}
export async function hasLegacyBackup() { return (await S.loadLegacyBackup()) !== null; }

function assert(cond, msg) { if (!cond) throw new Error(msg); }

function wipePlain(p) {
  for (const k of Object.keys(p)) p[k] = '';
}
const wipe = C.wipe;

function clearSession() {
  if (!session) return;
  for (const p of session.plaintext) wipePlain(p);
  session.plaintext.length = 0;
  session.wrapKey = null;
  session.dataKey = null;
  session.vault = null;
  session = null;
}

function commonCheck(v) {
  assert(v && typeof v === 'object', '备份格式错误');
  assert(v.format === CFG.FORMAT, '备份格式不匹配');
  assert(v.version === CFG.VERSION || v.version === CFG.LEGACY_VERSION, '备份版本不支持');
  assert(v.kdf && typeof v.kdf === 'object', 'KDF 参数缺失');
  assert(typeof v.kdf.salt === 'string', 'salt 缺失');
  const salt = C.fromB64(v.kdf.salt);
  assert(salt.length === CFG.KDF.SALT_BYTES, 'salt 长度错误');
  assert(v.verifier && typeof v.verifier.iv === 'string' && typeof v.verifier.ct === 'string', '校验器缺失');
  assert(C.fromB64(v.verifier.iv).length === CFG.AES.IV_BYTES, '校验器 IV 长度错误');
  assert(v.verifier.ct.length > 0 && v.verifier.ct.length <= CFG.MAX_CT_B64, '校验器密文异常');
  assert(Array.isArray(v.entries) && v.entries.length <= CFG.MAX_ENTRIES, '条目数量异常');
  for (const e of v.entries) {
    assert(e && typeof e.id === 'string' && CFG.UUID_RE.test(e.id), '条目 ID 异常');
    assert(typeof e.iv === 'string' && C.fromB64(e.iv).length === CFG.AES.IV_BYTES, '条目 IV 长度错误');
    assert(typeof e.ct === 'string' && e.ct.length > 0 && e.ct.length <= CFG.MAX_CT_B64, '条目密文异常');
  }
  return salt;
}

// 导入边界的严格结构校验：拒绝被下调或异常的 KDF 参数（防降级 / DoS）。
function validateVault(v) {
  const salt = commonCheck(v);
  if (v.version === CFG.VERSION) {
    assert(v.kdf.name === CFG.KDF.NAME, 'KDF 算法不受支持');
    for (const k of ['memoryCost', 'timeCost', 'parallelism']) {
      assert(Number.isInteger(v.kdf[k]) && v.kdf[k] > 0, `KDF ${k} 参数异常`);
    }
    assert(v.kdf.memoryCost >= CFG.KDF.MIN_MEMORY_COST &&
           v.kdf.memoryCost <= CFG.KDF.MAX_MEMORY_COST, 'KDF 内存参数被篡改');
    assert(v.kdf.timeCost >= CFG.KDF.MIN_TIME_COST &&
           v.kdf.timeCost <= CFG.KDF.MAX_TIME_COST, 'KDF 时间参数被篡改');
    assert(v.kdf.parallelism >= 1 && v.kdf.parallelism <= CFG.KDF.MAX_PARALLELISM, 'KDF 并行参数异常');
  } else {
    assert(v.kdf.name === CFG.KDF.LEGACY_NAME && v.kdf.hash === CFG.KDF.LEGACY_HASH, '旧库 KDF 参数不受支持');
    assert(Number.isInteger(v.kdf.iterations) &&
           v.kdf.iterations >= CFG.KDF.LEGACY_MIN_ITERATIONS &&
           v.kdf.iterations <= CFG.KDF.LEGACY_MAX_ITERATIONS, 'KDF 迭代次数被篡改');
  }
  return salt;
}

function checkFields(o) {
  assert(o && typeof o === 'object', '条目内容损坏');
  for (const k of ['site', 'url', 'username', 'password', 'notes']) {
    assert(typeof o[k] === 'string' && o[k].length <= CFG.MAX_FIELD_LEN, '条目字段异常');
  }
}

function pickFields(o) {
  return {
    site: o.site, url: o.url, username: o.username,
    password: o.password, notes: o.notes
  };
}

// 用库文件中的参数派生密钥并完整解密校验；失败不写任何存储。
async function openVaultObject(v, passwordBytes, onProgress) {
  const salt = validateVault(v);
  const keys = await C.deriveKeys(passwordBytes, salt, v.kdf, v.version, onProgress);
  const expected = v.version === CFG.VERSION ? CFG.VERIFIER_TEXT : 'PWDVAULT-OK-v1';
  let verify;
  try {
    verify = await C.openText(keys.wrapKey, v.verifier, C.verifierAad(v.version));
  } catch (_) {
    throw new Error('主密码错误');
  }
  if (verify !== expected) throw new Error('主密码错误');

  const plaintext = [];
  try {
    for (const e of v.entries) {
      const json = await C.openText(keys.dataKey, e, C.entryAad(e.id, v.version));
      const obj = JSON.parse(json);
      checkFields(obj);
      plaintext.push({ id: e.id, ...pickFields(obj) });
    }
  } catch (_) {
    for (const p of plaintext) wipePlain(p);
    throw new Error('保险库数据损坏或被篡改');
  }
  return { wrapKey: keys.wrapKey, dataKey: keys.dataKey, vault: v, plaintext };
}

export async function createVault(passwordBytes, onProgress) {
  // UI 层按"字符数"校验；此处按 UTF-8 字节数做防御性下限兜底。
  assert(passwordBytes.length >= CFG.MIN_MASTER_LEN, `主密码至少 ${CFG.MIN_MASTER_LEN} 个字符`);
  const salt = C.randomBytes(CFG.KDF.SALT_BYTES);
  const kdf = {
    name: CFG.KDF.NAME,
    memoryCost: CFG.KDF.MEMORY_COST,
    timeCost: CFG.KDF.TIME_COST,
    parallelism: CFG.KDF.PARALLELISM,
    salt: C.toB64(salt)
  };
  const keys = await C.deriveKeys(passwordBytes, salt, kdf, CFG.VERSION, onProgress);
  const verifier = await C.sealText(keys.wrapKey, CFG.VERIFIER_TEXT, C.verifierAad(CFG.VERSION));
  const vault = {
    format: CFG.FORMAT,
    version: CFG.VERSION,
    kdf,
    verifier,
    entries: [],
    updatedAt: Date.now()
  };
  await S.saveVault(vault);
  await S.clearAutoUnlock(); // 新库的 dataKey 与任何旧槽位无关
  clearSession();
  session = { wrapKey: keys.wrapKey, dataKey: keys.dataKey, vault, plaintext: [] };
}

export async function unlock(passwordBytes, onProgress) {
  const v = await S.loadVault();
  assert(v !== null, '尚未创建保险库');
  const next = await openVaultObject(v, passwordBytes, onProgress);
  clearSession();
  session = next;
}

export function lock() { clearSession(); }

export function listEntries() {
  assert(session !== null, '保险库已锁定');
  return session.plaintext.map(p => ({ ...p }));
}

async function sealEntry(obj) {
  const id = C.newUuid();
  const json = JSON.stringify(pickFields(obj));
  const sealed = await C.sealText(session.dataKey, json, C.entryAad(id, session.vault.version));
  return { id, iv: sealed.iv, ct: sealed.ct, updatedAt: Date.now() };
}

export async function addEntry(fields) {
  assert(session !== null, '保险库已锁定');
  checkFields(fields);
  const rec = await sealEntry(fields);
  session.vault.entries.push(rec);
  session.vault.updatedAt = Date.now();
  await S.saveVault(session.vault);
  session.plaintext.push({ id: rec.id, ...pickFields(fields) });
  return rec.id;
}

export async function updateEntry(id, fields) {
  assert(session !== null, '保险库已锁定');
  checkFields(fields);
  const idx = session.vault.entries.findIndex(e => e.id === id);
  assert(idx >= 0, '条目不存在');
  const fresh = await C.sealText(session.dataKey, JSON.stringify(pickFields(fields)),
                                 C.entryAad(id, session.vault.version));
  session.vault.entries[idx] = { id, iv: fresh.iv, ct: fresh.ct, updatedAt: Date.now() };
  session.vault.updatedAt = Date.now();
  await S.saveVault(session.vault);
  Object.assign(session.plaintext.find(p => p.id === id), pickFields(fields));
}

export async function deleteEntry(id) {
  assert(session !== null, '保险库已锁定');
  const idx = session.vault.entries.findIndex(e => e.id === id);
  assert(idx >= 0, '条目不存在');
  session.vault.entries.splice(idx, 1);
  session.vault.updatedAt = Date.now();
  await S.saveVault(session.vault);
  const pidx = session.plaintext.findIndex(p => p.id === id);
  if (pidx >= 0) {
    wipePlain(session.plaintext[pidx]);
    session.plaintext.splice(pidx, 1);
  }
}

// 导出为 .pwvault 专属加密容器（不是裸 JSON 改后缀）。
export async function exportBackupContainer() {
  assert(session !== null, '保险库已锁定');
  return B.packContainer(session.vault);
}

// 生成带日期时间的 .pwvault 文件名。
export function backupFileName(now) { return B.backupFileName(now); }

// 查询是否存在恢复前的临时安全备份（用于"撤销恢复"提示）。
export async function hasPreRestoreBackup() { return (await S.loadPreRestore()) !== null; }

// 从临时安全备份恢复（撤销一次误恢复）。校验通过后覆盖当前库。
export async function restoreFromPreRestore(passwordBytes, onProgress) {
  const snap = await S.loadPreRestore();
  assert(snap !== null, '没有可撤销的临时备份');
  // 用快照自身的参数完整解密校验，通过后才覆盖。
  const next = await openVaultObject(snap, passwordBytes, onProgress);
  await S.saveVault(snap);
  await S.clearAutoUnlock();
  await S.clearPreRestore(); // 已撤销，快照用完即删
  clearSession();
  session = next;
}

// 导入 .pwvault 容器恢复。
// 关键顺序：解包校验 → 完整解密校验 → （成功后）备份当前库 → 覆盖。
// 任何一步失败都在写入之前，当前数据与临时备份均不受影响。
export async function importBackup(text, passwordBytes, onProgress) {
  const v = await B.unpackContainer(text); // 魔数/版本/摘要校验；拒绝非本应用文件
  const next = await openVaultObject(v, passwordBytes, onProgress); // 密码完整性校验
  // 校验全部通过：若本机已有库，先把当前密文库存为临时安全备份。
  const current = await S.loadVault();
  if (current !== null) await S.savePreRestore(current);
  await S.saveVault(v);
  await S.clearAutoUnlock(); // 导入库的 dataKey 与本机旧槽位无关，避免错配
  clearSession();
  session = next;
}

// v1 → v2 原子迁移：先在内存完整解密旧库，再用 Argon2id 重加密，
// 最后在同一个 IndexedDB 事务中写入备份槽位 + 新主槽位。
// 任一步失败都不会覆盖原数据。
export async function migrateV1ToV2(passwordBytes, onProgress) {
  const legacy = await S.loadVault();
  assert(legacy !== null, '尚未创建保险库');
  assert(legacy.version === CFG.LEGACY_VERSION, '当前库不是 v1 格式');
  // openVaultObject 会清零传入的字节数组，必须保留副本：
  // 一份用于 Argon2id 重加密，一份用于迁移后重新解密恢复会话。
  const reencryptBytes = passwordBytes.slice();
  const restoreBytes = passwordBytes.slice();
  const old = await openVaultObject(legacy, passwordBytes);
  try {
    const salt = C.randomBytes(CFG.KDF.SALT_BYTES);
    const kdf = {
      name: CFG.KDF.NAME,
      memoryCost: CFG.KDF.MEMORY_COST,
      timeCost: CFG.KDF.TIME_COST,
      parallelism: CFG.KDF.PARALLELISM,
      salt: C.toB64(salt)
    };
    const keys = await C.deriveKeys(reencryptBytes, salt, kdf, CFG.VERSION, onProgress);
    const verifier = await C.sealText(keys.wrapKey, CFG.VERIFIER_TEXT, C.verifierAad(CFG.VERSION));
    const entries = [];
    for (const p of old.plaintext) {
      const json = JSON.stringify(pickFields(p));
      const sealed = await C.sealText(keys.dataKey, json, C.entryAad(p.id, CFG.VERSION));
      entries.push({ id: p.id, iv: sealed.iv, ct: sealed.ct, updatedAt: Date.now() });
    }
    const migrated = {
      format: CFG.FORMAT, version: CFG.VERSION, kdf, verifier,
      entries, updatedAt: Date.now()
    };
    await S.migrateAtomic(migrated, legacy);
    await S.clearAutoUnlock(); // v1 免密槽位（若有）用的是旧 dataKey，迁移后失效
    // 用新密钥从新库重新解密恢复会话：old.plaintext 会在 finally 中被清零，
    // 不能复用同一数组引用，否则迁移后会话里的明文会被一并抹掉。
    const restored = await openVaultObject(migrated, restoreBytes);
    clearSession();
    session = restored;
  } finally {
    for (const p of old.plaintext) wipePlain(p);
    wipe(reencryptBytes);
    wipe(restoreBytes);
  }
}

// 迁移成功后，用户确认无误再删除备份槽位。
export async function discardLegacyBackup() { await S.clearLegacyBackup(); }

export async function changeMasterPassword(oldBytes, newBytes, onProgress) {
  assert(session !== null, '保险库已锁定');
  assert(newBytes.length >= CFG.MIN_MASTER_LEN, `新主密码至少 ${CFG.MIN_MASTER_LEN} 个字符`);
  const oldSalt = C.fromB64(session.vault.kdf.salt);
  const oldKeys = await C.deriveKeys(oldBytes, oldSalt, session.vault.kdf, session.vault.version);
  try {
    const expected = session.vault.version === CFG.VERSION ? CFG.VERIFIER_TEXT : 'PWDVAULT-OK-v1';
    const verify = await C.openText(oldKeys.wrapKey, session.vault.verifier,
                                    C.verifierAad(session.vault.version));
    if (verify !== expected) throw new Error('原主密码错误');
  } catch (e) {
    if (e.message === '原主密码错误') throw e;
    throw new Error('原主密码错误');
  }

  const salt = C.randomBytes(CFG.KDF.SALT_BYTES);
  const kdf = {
    name: CFG.KDF.NAME,
    memoryCost: CFG.KDF.MEMORY_COST,
    timeCost: CFG.KDF.TIME_COST,
    parallelism: CFG.KDF.PARALLELISM,
    salt: C.toB64(salt)
  };
  const keys = await C.deriveKeys(newBytes, salt, kdf, CFG.VERSION, onProgress);
  const verifier = await C.sealText(keys.wrapKey, CFG.VERIFIER_TEXT, C.verifierAad(CFG.VERSION));
  const plaintext = session.plaintext;
  const reencrypted = [];
  for (const p of plaintext) {
    const json = JSON.stringify(pickFields(p));
    const sealed = await C.sealText(keys.dataKey, json, C.entryAad(p.id, CFG.VERSION));
    reencrypted.push({ id: p.id, iv: sealed.iv, ct: sealed.ct, updatedAt: Date.now() });
  }
  const vault = {
    format: CFG.FORMAT, version: CFG.VERSION, kdf, verifier,
    entries: reencrypted, updatedAt: Date.now()
  };
  await S.saveVault(vault);
  // dataKey 已更换：旧的免密槽位无法再解密新库，必须清除。
  await S.clearAutoUnlock();
  session.wrapKey = keys.wrapKey;
  session.dataKey = keys.dataKey;
  session.vault = vault;
  session.plaintext = plaintext;
}

export async function clearAll() {
  await S.clearVault();
  await S.clearLegacyBackup();
  await S.clearAutoUnlock();
  clearSession();
}

// ============ 可选的"免主密码进入" ============
// 安全边界说明：此功能本质是"把解密能力持久化到本机"，
// 与零知识模型存在根本张力。默认槽位不存在；仅用户明确开启时写入。
// 任何能读取本机 IndexedDB 的人都可借此解密，故开启前必须二次确认。
const AUTO_KIND = 'auto-unlock-v1';

function assertAuto(a) {
  assert(a && typeof a === 'object', '免密配置损坏');
  assert(a.format === CFG.FORMAT, '免密配置格式不匹配');
  assert(a.kind === AUTO_KIND, '免密配置版本不支持');
  assert(a.version === CFG.VERSION || a.version === CFG.LEGACY_VERSION, '免密配置的库版本不支持');
  assert(typeof a.keyB64 === 'string' && C.fromB64(a.keyB64).length === CFG.KDF.KEY_BITS / 8,
         '免密密钥长度异常');
  assert(a.check && typeof a.check.iv === 'string' && typeof a.check.ct === 'string', '免密校验器缺失');
  assert(C.fromB64(a.check.iv).length === CFG.AES.IV_BYTES, '免密校验器 IV 异常');
  assert(a.check.ct.length > 0 && a.check.ct.length <= CFG.MAX_CT_B64, '免密校验器密文异常');
  assert(Number.isInteger(a.createdAt), '免密配置时间异常');
}

export async function isAutoUnlockEnabled() {
  return (await S.loadAutoUnlock()) !== null;
}

// 仅可在已解锁会话中开启：导出当前 dataKey + 校验器，写入独立槽位。
export async function enableAutoUnlock() {
  assert(session !== null, '保险库已锁定');
  const raw = await C.exportKeyBytes(session.dataKey);
  try {
    const b64 = C.toB64(raw);
    const check = await C.sealText(session.dataKey, CFG.VERIFIER_TEXT,
                                   C.autoCheckAad(session.vault.version));
    await S.saveAutoUnlock({
      format: CFG.FORMAT, kind: AUTO_KIND, version: session.vault.version,
      keyB64: b64, check, createdAt: Date.now()
    });
  } finally {
    wipe(raw);
  }
}

// 关闭即彻底删除槽位；无法恢复，必须重新输入主密码。
export async function disableAutoUnlock() { await S.clearAutoUnlock(); }

// 用已持久化的 dataKey 恢复会话（不经主密码）。校验器与库版本双重绑定。
export async function autoUnlock() {
  const a = await S.loadAutoUnlock();
  assert(a !== null, '未开启免主密码进入');
  assertAuto(a);
  const raw = C.fromB64(a.keyB64);
  let checkFailed = false;
  try {
    const dataKey = await C.importDataKey(raw);
    let ok;
    try {
      ok = await C.openText(dataKey, a.check, C.autoCheckAad(a.version));
    } catch (_) {
      checkFailed = true;
      throw new Error('免密配置校验失败');
    }
    if (ok !== CFG.VERIFIER_TEXT) { checkFailed = true; throw new Error('免密配置校验失败'); }
    const v = await S.loadVault();
    assert(v !== null, '尚未创建保险库');
    if (v.version !== a.version) { checkFailed = true; throw new Error('免密配置与当前库不匹配'); }
    validateVault(v);
    const plaintext = [];
    try {
      for (const e of v.entries) {
        const json = await C.openText(dataKey, e, C.entryAad(e.id, v.version));
        const obj = JSON.parse(json);
        checkFields(obj);
        plaintext.push({ id: e.id, ...pickFields(obj) });
      }
    } catch (_) {
      for (const p of plaintext) wipePlain(p);
      throw new Error('保险库数据损坏或被篡改');
    }
    clearSession();
    // 免密恢复不产生 wrapKey（它只用于校验主密码），保持 null 即可。
    session = { wrapKey: null, dataKey, vault: v, plaintext };
  } catch (e) {
    // 明确的配置失效：主动清除坏槽位，避免每次启动都卡在错误上。
    if (checkFailed) await S.clearAutoUnlock();
    throw e;
  } finally {
    wipe(raw);
  }
}
