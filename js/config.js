// config.js —— 全局参数（全部为公开常量，不含任何密钥或真实数据）
// v2: KDF 由 PBKDF2 升级为 Argon2id；v1 格式仍可读取，用于迁移。
export const CFG = Object.freeze({
  FORMAT: 'pwdvault',
  VERSION: 2,
  LEGACY_VERSION: 1,

  DB_NAME: 'pwdvault-local',
  DB_VERSION: 1,
  DB_STORE: 'vault',
  DB_KEY: 'primary',
  DB_BACKUP_KEY: 'pre-migration-v1', // 迁移前自动保留的 v1 密文备份
  DB_AUTOUNLOCK_KEY: 'auto-unlock',  // 可选：免主密码进入的封装密钥槽位（默认不存在）
  DB_PRERESTORE_KEY: 'pre-restore',  // 恢复前自动保留的临时安全备份（密文）

  MIN_MASTER_LEN: 6, // 主密码最短字符数（UI 按字符数校验，vault 层按字节数兜底）

  // ===== .pwvault 专属加密备份容器 =====
  BACKUP: Object.freeze({
    MAGIC: 'PWVAULT-BACKUP',   // 文件魔数：拒绝非本应用文件/改后缀文件
    CONTAINER_VERSION: 1,      // 容器格式版本（与库版本独立，便于将来演进）
    MIN_CONTAINER_VERSION: 1,
    MAX_CONTAINER_VERSION: 1,  // 高于此版本明确提示不兼容，不静默处理
    EXT: '.pwvault',
    ALG: 'SHA-256',
  }),

  KDF: Object.freeze({
    NAME: 'Argon2id',
    MEMORY_COST: 19456,        // KiB = 19 MiB，OWASP 推荐最低配置
    TIME_COST: 2,
    PARALLELISM: 1,
    MIN_MEMORY_COST: 19456,
    MAX_MEMORY_COST: 262144,   // 256 MiB 上限，防恶意备份 DoS
    MIN_TIME_COST: 2,
    MAX_TIME_COST: 10,
    MAX_PARALLELISM: 4,
    SALT_BYTES: 16,
    KEY_BITS: 256,
    // v1 兼容参数（仅用于读取旧库与迁移）
    LEGACY_NAME: 'PBKDF2',
    LEGACY_HASH: 'SHA-256',
    LEGACY_MIN_ITERATIONS: 600000,
    LEGACY_MAX_ITERATIONS: 5000000,
  }),

  AES: Object.freeze({ NAME: 'AES-GCM', IV_BYTES: 12, TAG_BITS: 128 }),

  // AAD 域按版本生成：pwdvault/v1/* 与 pwdvault/v2/* 相互隔离，
  // 防止旧密文被直接塞进新库（跨版本替换攻击）。
  AAD: Object.freeze({
    versionPrefix: v => `pwdvault/v${v}`,
  }),

  VERIFIER_TEXT: 'PWDVAULT-OK-v2',
  IDLE_MS: 5 * 60 * 1000,
  TEMP_SHOW_MS: 8000,
  CLIPBOARD_CLEAR_MS: 20000,

  MAX_BACKUP_BYTES: 8 * 1024 * 1024,
  MAX_CT_B64: 128 * 1024,
  MAX_ENTRIES: 5000,
  MAX_FIELD_LEN: 2000,
  UUID_RE: /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
});
