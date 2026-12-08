// backup.js —— .pwvault 专属加密备份容器。
// 只做"容器封装/解析 + 完整性校验"，不接触明文、不改加密核心。
//
// 容器是带魔数、版本、内部加密库和 SHA-256 摘要的 JSON 信封。
// 注意：摘要只用于检测文件损坏/截断，真正的防篡改由内部每条密文的
// AES-GCM 认证标签保证（改一个字节，导入时的解密校验必然失败）。
//
// 内部 vault 对象本身就是现有加密结构（entries/verifier 均为密文，
// kdf.salt 是公开派生参数），因此本模块不引入任何新的加密机制。
import { CFG } from './config.js';
import { sha256B64, safeEqual } from './crypto.js';

// 生成一个带日期时间的备份文件名，避免覆盖旧备份。
// 形如 vault-backup-2026-12-08-13-56.pwvault
export function backupFileName(now = new Date()) {
  const p = n => String(n).padStart(2, '0');
  const y = now.getFullYear();
  const mo = p(now.getMonth() + 1);
  const d = p(now.getDate());
  const h = p(now.getHours());
  const mi = p(now.getMinutes());
  return `vault-backup-${y}-${mo}-${d}-${h}-${mi}${CFG.BACKUP.EXT}`;
}

// 把已加密的 vault 对象封装成 .pwvault 容器文本。
// vault 必须来自已解锁会话（V.exportBackup() 的等价物），本模块不校验其内容，
// 解包和库校验在导入时由 vault.js 完成。
export async function packContainer(vault) {
  if (!vault || typeof vault !== 'object') throw new Error('无法打包：备份数据为空');
  const body = JSON.stringify(vault);
  const digest = await sha256B64(body);
  const container = {
    magic: CFG.BACKUP.MAGIC,
    containerVersion: CFG.BACKUP.CONTAINER_VERSION,
    format: CFG.FORMAT,
    kind: 'encrypted-vault-backup',
    createdAt: new Date().toISOString(),
    algorithm: CFG.BACKUP.ALG,
    integrity: digest,
    vault
  };
  return JSON.stringify(container);
}

// 解析 .pwvault 容器文本，返回内部的加密 vault 对象供 vault.js 解密。
// 严格校验：魔数 → 容器版本 → 结构 → 摘要。任何不符都抛出明确错误，
// 且绝不返回部分数据，以免覆盖现有库。
export async function unpackContainer(text) {
  if (typeof text !== 'string' || text.length > CFG.MAX_BACKUP_BYTES) {
    throw new Error('不是有效的密码库备份文件');
  }
  let c;
  try { c = JSON.parse(text); } catch (_) {
    throw new Error('不是有效的密码库备份文件');
  }
  if (!c || typeof c !== 'object' || Array.isArray(c)) {
    throw new Error('不是有效的密码库备份文件');
  }
  // 魔数不匹配：TXT/CSV/普通 JSON/改后缀文件都在这一步被拒绝。
  if (c.magic !== CFG.BACKUP.MAGIC || c.kind !== 'encrypted-vault-backup') {
    throw new Error('不是有效的密码库备份文件');
  }
  // 版本兼容：高于支持范围明确提示，禁止尝试解码未知格式。
  if (!Number.isInteger(c.containerVersion) ||
      c.containerVersion < CFG.BACKUP.MIN_CONTAINER_VERSION) {
    throw new Error('不是有效的密码库备份文件');
  }
  if (c.containerVersion > CFG.BACKUP.MAX_CONTAINER_VERSION) {
    throw new Error(`备份文件版本不兼容（v${c.containerVersion}），请升级本应用后再导入`);
  }
  if (c.algorithm !== CFG.BACKUP.ALG || typeof c.integrity !== 'string') {
    throw new Error('不是有效的密码库备份文件');
  }
  if (!c.vault || typeof c.vault !== 'object' || Array.isArray(c.vault)) {
    throw new Error('不是有效的密码库备份文件');
  }
  // 摘要比对：检测文件是否在传输/存储中损坏或被截断。
  const body = JSON.stringify(c.vault);
  const actual = await sha256B64(body);
  if (!safeEqual(actual, c.integrity)) {
    throw new Error('备份文件已损坏或不完整，未恢复任何数据');
  }
  return c.vault;
}
