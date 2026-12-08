// store.js —— IndexedDB 持久化层。只写入已经加密的 vault 对象；
// 本模块从不接触明文条目、主密码或密钥。
import { CFG } from './config.js';

function requestPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(CFG.DB_NAME, CFG.DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CFG.DB_STORE)) {
        db.createObjectStore(CFG.DB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('数据库升级被其他标签页阻塞'));
  });
  return dbPromise;
}

export async function loadVault() {
  const db = await openDB();
  const tx = db.transaction(CFG.DB_STORE, 'readonly');
  const result = await requestPromise(tx.objectStore(CFG.DB_STORE).get(CFG.DB_KEY));
  return result || null;
}

export async function saveVault(vault) {
  const db = await openDB();
  const tx = db.transaction(CFG.DB_STORE, 'readwrite');
  tx.objectStore(CFG.DB_STORE).put(vault, CFG.DB_KEY);
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('事务中止'));
  });
}

// 在同一事务中：把旧库写入备份槽位，并用新库覆盖主槽位。
// IndexedDB 事务保证原子性——任一步失败则整体回滚，原数据不被覆盖。
export async function migrateAtomic(newVault, legacyVault) {
  const db = await openDB();
  const tx = db.transaction(CFG.DB_STORE, 'readwrite');
  const store = tx.objectStore(CFG.DB_STORE);
  store.put(legacyVault, CFG.DB_BACKUP_KEY);
  store.put(newVault, CFG.DB_KEY);
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('迁移事务中止'));
  });
}

export async function loadLegacyBackup() {
  const db = await openDB();
  const tx = db.transaction(CFG.DB_STORE, 'readonly');
  const result = await requestPromise(tx.objectStore(CFG.DB_STORE).get(CFG.DB_BACKUP_KEY));
  return result || null;
}

export async function clearLegacyBackup() {
  const db = await openDB();
  const tx = db.transaction(CFG.DB_STORE, 'readwrite');
  tx.objectStore(CFG.DB_STORE).delete(CFG.DB_BACKUP_KEY);
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('事务中止'));
  });
}

export async function clearVault() {
  const db = await openDB();
  const tx = db.transaction(CFG.DB_STORE, 'readwrite');
  tx.objectStore(CFG.DB_STORE).delete(CFG.DB_KEY);
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('事务中止'));
  });
}

// ===== 可选的"免主密码进入"槽位 =====
// 仅在用户明确开启时写入；默认不存在 => 每次启动都必须输入主密码。
// 槽位里保存的是被本机密钥封装的 dataKey，不是主密码本身。
export async function loadAutoUnlock() {
  const db = await openDB();
  const tx = db.transaction(CFG.DB_STORE, 'readonly');
  const result = await requestPromise(tx.objectStore(CFG.DB_STORE).get(CFG.DB_AUTOUNLOCK_KEY));
  return result || null;
}

// 与 vault 覆盖在同一事务内原子写入/清除，避免出现"库换了但免密钥还是旧的"。
export async function saveAutoUnlock(rec) {
  const db = await openDB();
  const tx = db.transaction(CFG.DB_STORE, 'readwrite');
  if (rec === null) tx.objectStore(CFG.DB_STORE).delete(CFG.DB_AUTOUNLOCK_KEY);
  else tx.objectStore(CFG.DB_STORE).put(rec, CFG.DB_AUTOUNLOCK_KEY);
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('事务中止'));
  });
}

export async function clearAutoUnlock() { await saveAutoUnlock(null); }

// ===== 恢复前的临时安全备份 =====
// 导入会覆盖主库：覆盖前先把当前密文库写入独立槽位，
// 这样即便用户在恢复后反悔，原数据仍可找回。只存密文，store 不接触明文。
export async function savePreRestore(vault) {
  const db = await openDB();
  const tx = db.transaction(CFG.DB_STORE, 'readwrite');
  tx.objectStore(CFG.DB_STORE).put(vault, CFG.DB_PRERESTORE_KEY);
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('事务中止'));
  });
}

export async function loadPreRestore() {
  const db = await openDB();
  const tx = db.transaction(CFG.DB_STORE, 'readonly');
  const result = await requestPromise(tx.objectStore(CFG.DB_STORE).get(CFG.DB_PRERESTORE_KEY));
  return result || null;
}

export async function clearPreRestore() {
  const db = await openDB();
  const tx = db.transaction(CFG.DB_STORE, 'readwrite');
  tx.objectStore(CFG.DB_STORE).delete(CFG.DB_PRERESTORE_KEY);
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('事务中止'));
  });
}
