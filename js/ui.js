// ui.js —— DOM 交互层。负责渲染、表单、剪贴板、自动锁定。
// 不接触加密细节；所有加解密均通过 vault.js / generator.js 的接口完成。
import * as V from './vault.js';
import * as FIO from './fileio.js';
import { generatePassword } from './generator.js';
import { CFG } from './config.js';

const $ = id => document.getElementById(id);
let entriesCache = [];
let revealTimers = new Map();
let clipboardTimer = null;
let lastActivity = Date.now();
let idleCheck = null;
let pendingRestoreFile = null;   // 恢复弹窗中已选择的备份文件
let restoreFromLock = false;     // 恢复入口是否来自锁屏页（成功后直接进入应用）

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2200);
}

function clearRevealTimers() {
  for (const t of revealTimers.values()) clearTimeout(t);
  revealTimers.clear();
}

function bytesFrom(text) { return new TextEncoder().encode(text); }

function setBusy(busy, text) {
  const btn = $('lock-btn');
  btn.disabled = busy;
  btn.textContent = busy ? (text || '正在派生密钥…') : (busyTextRestore || '解锁');
}

let busyTextRestore = '解锁';
function deriveProgress(p) {
  $('lock-error').textContent = `正在派生密钥… ${Math.round(p * 100)}%`;
}

async function handleLock() {
  const input = $('master-input');
  const pwd = input.value;
  input.value = '';
  $('lock-error').textContent = '';
  if (!pwd) { $('lock-error').textContent = '请输入主密码'; return; }
  let bytes = bytesFrom(pwd);
  setBusy(true);
  try {
    const version = await V.getVaultVersion();
    if (version !== null) {
      await V.unlock(bytes, deriveProgress);
      bytes = null;
    } else {
      if (pwd.length < CFG.MIN_MASTER_LEN) { $('lock-error').textContent = `主密码至少 ${CFG.MIN_MASTER_LEN} 个字符`; return; }
      if (pwd !== $('confirm-input').value) { $('lock-error').textContent = '两次输入不一致'; return; }
      $('confirm-input').value = '';
      await V.createVault(bytes, deriveProgress);
      bytes = null;
    }
    $('lock-error').textContent = '';
    showApp();
  } catch (e) {
    $('lock-error').textContent = e.message || '操作失败';
  } finally {
    setBusy(false);
    if (bytes) bytes.fill(0);
  }
}

// v1 库迁移：原数据在同一事务中先备份再覆盖，失败则原样保留。
async function migrateLegacyUI() {
  const pwd = $('master-input').value;
  $('master-input').value = '';
  $('lock-error').textContent = '';
  if (!pwd) { $('lock-error').textContent = '请输入原主密码'; return; }
  let bytes = bytesFrom(pwd);
  setBusy(true, '正在迁移…');
  try {
    await V.migrateV1ToV2(bytes, deriveProgress);
    bytes = null;
    toast('迁移完成：已升级为 Argon2id 加密，原库已备份');
    await initLockUI();
  } catch (e) {
    $('lock-error').textContent = '迁移失败，原数据未改动：' + (e.message || '未知错误');
  } finally {
    setBusy(false);
    if (bytes) bytes.fill(0);
  }
}

function showApp() {
  clearRevealTimers();
  $('lock-screen').hidden = true;
  $('app').hidden = false;
  $('search-input').value = '';
  renderCards();
  startIdleWatcher();
}

function wipeClipboard() {
  // clipboard.writeText 需要浏览器授权；自动锁定时可能被拒绝，这是尽力而为。
  try { navigator.clipboard.writeText('').catch(() => {}); } catch (_) {}
}

// 若存在尚未执行的清空任务（说明本应用复制过机密），锁定后立即执行，
// 而不是取消任务——否则密码会永久留在剪贴板。没有待执行任务时不误清用户剪贴板。
function clearClipboardNow() {
  if (!clipboardTimer) return;
  clearTimeout(clipboardTimer);
  clipboardTimer = null;
  wipeClipboard();
}

// 统一登记剪贴板清空任务，避免各复制入口行为不一致。
function scheduleClipboardClear() {
  if (clipboardTimer) clearTimeout(clipboardTimer);
  clipboardTimer = setTimeout(() => {
    clipboardTimer = null;
    wipeClipboard();
  }, CFG.CLIPBOARD_CLEAR_MS);
}

// 把解锁期间产生的明文从 DOM 与内存缓存中抹除。
function scrubDom() {
  clearRevealTimers();
  clearClipboardNow();
  if (idleCheck) { clearInterval(idleCheck); idleCheck = null; }
  for (const id of ['f-password', 'f-site', 'f-url', 'f-username', 'f-notes',
                    'gen-output', 'old-master', 'new-master', 'new-master-confirm',
                    'restore-password']) {
    const el = $(id);
    if (!el) continue;
    // <code> 元素没有 value 属性，必须用 textContent 清除。
    if (el.tagName === 'CODE') el.textContent = '—';
    else el.value = '';
  }
  // 卡片节点中不再保留任何条目数据；缓存引用也一并断开。
  $('cards').innerHTML = '';
  entriesCache = [];
  $('search-input').value = '';
  for (const o of document.querySelectorAll('.overlay')) o.classList.remove('show');
}

function lockApp() {
  V.lock();
  scrubDom();
  $('app').hidden = true;
  $('lock-screen').hidden = false;
  $('lock-error').textContent = '';
  $('master-input').value = '';
  $('confirm-input').value = '';
  initLockUI();
}

function startIdleWatcher() {
  if (idleCheck) clearInterval(idleCheck);
  lastActivity = Date.now();
  idleCheck = setInterval(() => {
    if (Date.now() - lastActivity >= CFG.IDLE_MS) lockApp();
  }, 1000);
}

for (const evt of ['mousemove', 'keydown', 'click', 'scroll', 'touchstart']) {
  window.addEventListener(evt, () => { lastActivity = Date.now(); }, { passive: true });
}

// ============ 移动端生命周期：切后台 / 息屏立即锁定 ============
// 与 5 分钟闲置锁定独立；手机切到后台或锁屏时必须立刻收起明文。
function onHidden() {
  if (document.hidden && V.isUnlocked()) lockApp();
}
document.addEventListener('visibilitychange', onHidden);
// 部分 WebView 息屏只触发 blur，不触发 visibilitychange；双保险。
window.addEventListener('blur', () => {
  if (V.isUnlocked()) lockApp();
});

// ============ Android 返回键 ============
// 优先级：有弹窗 → 关最上层弹窗；已解锁 → 锁定；锁屏页 → 退出应用。
// Tauri 提供 @tauri-apps/api/window 的 getCurrentWindow().close()，但那会引入
// IPC 调用；为保持"零 command、零额外权限"，退出交给平台默认行为：
// 在锁屏页不 preventDefault，让 Tauri WebView 自行退出。
function anyOverlayOpen() {
  return [...document.querySelectorAll('.overlay.show')];
}
function handleBack() {
  const overlays = anyOverlayOpen();
  if (overlays.length) {
    closeOverlay(overlays[overlays.length - 1].id);
    return true;
  }
  if (V.isUnlocked()) {
    lockApp();
    return true;
  }
  return false; // 锁屏页：交还平台默认（退出）
}
window.addEventListener('popstate', () => {
  if (handleBack()) history.pushState({ pwdvault: true }, '');
});
// Android 硬件返回键在 WebView 中通常表现为 popstate；部分实现同时发 keydown。
window.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && handleBack()) {
    ev.preventDefault();
    history.pushState({ pwdvault: true }, '');
  }
});
// 压入一个哨兵历史项，使第一次返回键产生 popstate 而不是直接退出页面。
history.pushState({ pwdvault: true }, '');

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function renderCards() {
  if (!V.isUnlocked()) return;
  // 重绘会替换掉持有定时器的 DOM 节点，先撤销旧的临时显示任务。
  clearRevealTimers();
  const all = V.listEntries();
  entriesCache = all;
  const q = ($('search-input').value || '').trim().toLowerCase();
  const list = q
    ? all.filter(e => [e.site, e.url, e.username, e.notes].some(v => (v || '').toLowerCase().includes(q)))
    : all;
  $('entry-count').textContent = String(all.length);
  const box = $('cards');
  if (list.length === 0) {
    box.innerHTML = '<div class="empty"><h3>没有匹配的密码</h3><p>点击右上角添加，或修改搜索条件</p></div>';
    return;
  }
  box.innerHTML = list.map(e => {
    const initial = escapeHtml((e.site || '?').trim().charAt(0).toUpperCase() || '?');
    return `<div class="card" data-id="${escapeHtml(e.id)}">
      <div class="card-head">
        <div class="favicon">${initial}</div>
        <div class="card-title"><h3>${escapeHtml(e.site)}</h3><p>${escapeHtml(e.url)}</p></div>
        <div class="card-ops">
          <button class="icon-btn" data-op="edit" title="编辑" aria-label="编辑">✎</button>
          <button class="icon-btn" data-op="delete" title="删除" aria-label="删除">×</button>
        </div>
      </div>
      ${fieldRow('用户名', e, 'user')}
      ${fieldRow('密码', e, 'pass')}
      ${e.notes ? `<div class="notes">${escapeHtml(e.notes)}</div>` : ''}
    </div>`;
  }).join('');
}

// 密码明文只保存在内存 entriesCache 中，DOM 属性里不写 data-value。
// "显示"时按 id 从缓存读取，隐藏时仅写回掩码字符。
function fieldRow(label, entry, kind) {
  const isPass = kind === 'pass';
  const value = isPass ? '••••••••' : escapeHtml(entry.username || '');
  return `<div class="row">
    <span class="k">${label}</span>
    <span class="v${isPass ? ' masked' : ''}" data-id="${escapeHtml(entry.id)}" data-kind="${kind}">${value}</span>
    ${isPass ? `<button data-op="reveal" title="临时显示">显示</button>` : ''}
    <button data-op="copy" data-target="${kind}" title="复制">复制</button>
  </div>`;
}

$('cards').addEventListener('click', async ev => {
  const btn = ev.target.closest('button[data-op]');
  if (!btn) return;
  const card = ev.target.closest('.card');
  if (!card) return;
  const id = card.dataset.id;
  const entry = entriesCache.find(e => e.id === id);
  if (!entry) return;
  const op = btn.dataset.op;

  if (op === 'reveal') {
    const span = btn.parentElement.querySelector('.v');
    if (span.classList.contains('masked')) {
      const item = entriesCache.find(e => e.id === id);
      if (!item) return;
      // 明文按需从内存缓存取出，不经过 DOM 属性中转。
      span.textContent = item.password;
      span.classList.remove('masked');
      btn.textContent = '隐藏';
      const old = revealTimers.get(id);
      if (old) clearTimeout(old);
      revealTimers.set(id, setTimeout(() => {
        span.textContent = '••••••••';
        span.classList.add('masked');
        btn.textContent = '显示';
        revealTimers.delete(id);
      }, CFG.TEMP_SHOW_MS));
    } else {
      const old = revealTimers.get(id);
      if (old) clearTimeout(old);
      revealTimers.delete(id);
      span.textContent = '••••••••';
      span.classList.add('masked');
      btn.textContent = '显示';
    }
    return;
  }

  if (op === 'copy') {
    const value = btn.dataset.target === 'pass' ? entry.password : entry.username;
    try {
      await navigator.clipboard.writeText(value);
      toast('已复制，20 秒后自动清空剪贴板');
      scheduleClipboardClear();
    } catch (_) {
      toast('复制失败：当前环境不允许访问剪贴板');
    }
    return;
  }

  if (op === 'edit') { openEditor(id); return; }

  if (op === 'delete') {
    if (!confirm('确认删除这条密码？此操作不可撤销。')) return;
    try {
      await V.deleteEntry(id);
      toast('已删除');
      renderCards();
    } catch (e) { toast(e.message); }
  }
});

function closeOverlay(id) {
  // 生成器弹窗关闭后不保留生成的明文密码，即使尚未锁定。
  if (id === 'generator-overlay') $('gen-output').textContent = '—';
  // 恢复弹窗关闭后不再持有备份文件引用与密码输入。
  if (id === 'restore-overlay') {
    pendingRestoreFile = null;
    $('restore-password').value = '';
    $('restore-error').textContent = '';
  }
  $(id).classList.remove('show');
}

function openEditor(id = null) {
  $('editor-title').textContent = id ? '编辑密码' : '添加密码';
  $('edit-id').value = id || '';
  const e = id ? entriesCache.find(x => x.id === id) : null;
  $('f-site').value = e ? e.site : '';
  $('f-url').value = e ? e.url : '';
  $('f-username').value = e ? e.username : '';
  $('f-password').value = e ? e.password : '';
  $('f-notes').value = e ? e.notes : '';
  $('editor-overlay').classList.add('show');
  $('f-site').focus();
}

async function saveEntry() {
  const fields = {
    site: $('f-site').value.trim(),
    url: $('f-url').value.trim(),
    username: $('f-username').value.trim(),
    password: $('f-password').value,
    notes: $('f-notes').value
  };
  if (!fields.site || !fields.password) { toast('网站名称和密码不能为空'); return; }
  try {
    const id = $('edit-id').value;
    if (id) await V.updateEntry(id, fields);
    else await V.addEntry(fields);
    $('f-password').value = '';
    closeOverlay('editor-overlay');
    toast('已保存');
    renderCards();
  } catch (e) { toast(e.message); }
}

function openGenerator() {
  $('generator-overlay').classList.add('show');
  doGenerate();
}
function doGenerate() {
  try {
    $('gen-output').textContent = generatePassword({
      length: Number($('gen-length').value),
      upper: $('g-upper').checked,
      lower: $('g-lower').checked,
      digits: $('g-digits').checked,
      symbols: $('g-symbols').checked
    });
  } catch (e) { $('gen-output').textContent = '请至少选择一种字符类型'; }
}
async function useGenerated() {
  const value = $('gen-output').textContent;
  if (!value || value === '—' || value.includes('请至少')) return;
  $('f-password').value = value;
  closeOverlay('generator-overlay');
  try {
    await navigator.clipboard.writeText(value);
    scheduleClipboardClear();
    toast('已填入并复制，20 秒后自动清空剪贴板');
  } catch (_) {
    toast('已填入密码；剪贴板不可用');
  }
}

async function openSettings() {
  // 打开设置时同步开关的真实状态（免密槽位可能在别处被清除）。
  try { $('auto-unlock-toggle').checked = await V.isAutoUnlockEnabled(); } catch (_) {}
  // 若存在恢复前临时备份，显示"撤销上次恢复"入口。
  try { $('undo-restore-setting').hidden = !(await V.hasPreRestoreBackup()); } catch (_) {}
  $('settings-overlay').classList.add('show');
}

// 撤销上次恢复：用临时安全备份回到覆盖前的数据。
// 需要输入那次备份的主密码（即覆盖前库的主密码）来解密快照。
async function undoRestore() {
  if (!confirm('撤销上次恢复？当前数据会被「恢复覆盖之前」的数据替换，且这次撤销后无法再次撤销。确认继续？')) return;
  const pwd = prompt('请输入恢复之前那套数据使用的主密码：');
  if (!pwd) return;
  let bytes = bytesFrom(pwd);
  try {
    await V.restoreFromPreRestore(bytes);
    bytes = null;
    closeOverlay('settings-overlay');
    toast('已撤销恢复，回到覆盖前的数据');
    renderCards();
  } catch (e) {
    toast(e.message || '撤销失败');
  } finally {
    if (bytes) bytes.fill(0);
  }
}

// 免主密码进入开关：开启需二次确认，明确告知零知识保护会被削弱。
async function toggleAutoUnlock(ev) {
  const on = ev.target.checked;
  if (on) {
    const ok = confirm(
      '确定开启"免主密码进入"吗？\n\n' +
      '开启后，解锁密钥会保存在这台设备上，打开软件不再询问主密码。\n' +
      '这意味着任何能读取本机数据的人都能打开你的密码本——零知识保护将失效。\n\n' +
      '仅在完全信任的个人设备上开启。随时可在设置中关闭，关闭即彻底删除本机密钥。'
    );
    if (!ok) { ev.target.checked = false; return; }
  }
  try {
    if (on) await V.enableAutoUnlock();
    else await V.disableAutoUnlock();
    toast(on ? '已开启免主密码进入' : '已关闭，本机解锁密钥已删除');
  } catch (e) {
    ev.target.checked = !on;
    toast(e.message || '操作失败');
  }
}

async function exportBackupFile() {
  try {
    const text = await V.exportBackupContainer(); // .pwvault 专属加密容器
    const fileName = V.backupFileName();
    const result = await FIO.saveBackupFile(text, fileName);
    if (result.cancelled) return;
    if (!result.ok) { toast(result.error || '导出失败'); return; }

    // 显示实际保存位置 + 卸载/丢失风险提示。
    const native = result.mode === 'native';
    $('export-result').innerHTML = native
      ? `备份文件已保存到：<br><code class="path">${escapeHtml(result.path)}</code><br>请在文件管理器中确认它确实位于「下载」或「文档」等公共目录。`
      : `备份文件 <code>${escapeHtml(result.path)}</code> 已下载到浏览器默认目录。`;
    if (result.warning) $('export-warn').textContent = '⚠ ' + result.warning;
    else $('export-warn').textContent = '⚠ 请在文件管理器中确认该文件确实保存在手机「下载」或「文档」目录。如果只保存在应用私有目录，卸载软件时会被一起删除。建议再复制一份到电脑、U 盘或私人网盘，不要只留一份。忘记主密码后，即使备份还在也无法恢复。';
    $('exported-overlay').classList.add('show');
  } catch (e) {
    toast(e.message || '导出失败');
  }
}

// ============ 备份恢复（锁屏页 / 设置页共用一个弹窗） ============
// 卸载重装或清除数据后，本机没有库，设置页打不开，
// 所以锁屏页必须能直接选备份文件恢复，否则数据不可找回。
function openRestore(fromLock = false) {
  restoreFromLock = !!fromLock;
  pendingRestoreFile = null; // { text, path }
  $('restore-filename').textContent = '尚未选择文件';
  $('restore-password').value = '';
  $('restore-error').textContent = '';
  $('restore-overlay').classList.add('show');
}

// 选择备份文件：Tauri 原生选择器直接拿到文本；浏览器降级走 input[file]。
async function pickRestoreFile() {
  const err = $('restore-error');
  err.textContent = '正在打开文件选择器…';
  const result = await FIO.pickBackupFile($('import-file'));
  if (result.cancelled) { err.textContent = ''; return; }
  if (result.ok && result.mode === 'input') {
    // 浏览器降级：已触发 input.click，等待 change 回调 onRestoreFileChosen。
    err.textContent = '';
    return;
  }
  if (!result.ok) { err.textContent = result.error || '无法读取文件'; return; }
  pendingRestoreFile = { text: result.text, path: result.path };
  $('restore-filename').textContent = result.path || '已选择备份文件';
  err.textContent = '';
}

// 浏览器降级通道：input[file] 的 change 回调。
async function onRestoreFileChosen(ev) {
  const file = ev.target.files[0];
  ev.target.value = ''; // 允许重复选同一文件
  if (!file) return;
  const result = await FIO.readInputFile(file);
  if (!result.ok) { $('restore-error').textContent = result.error || '读取失败'; return; }
  pendingRestoreFile = { text: result.text, path: result.path };
  $('restore-filename').textContent = result.path;
  $('restore-error').textContent = '';
}

async function submitRestore() {
  const err = $('restore-error');
  err.textContent = '';
  if (!pendingRestoreFile) { err.textContent = '请先选择备份文件'; return; }
  const pwd = $('restore-password').value;
  $('restore-password').value = '';
  if (!pwd) { err.textContent = '请输入该备份的主密码'; return; }

  // 本机已有库时，恢复会整体覆盖——明确二次确认。
  // 注意：vault.importBackup 内部只在校验全部通过后才会备份当前库并覆盖，
  // 校验失败时当前数据分毫不动。
  let exist = false;
  try { exist = await V.hasVault(); } catch (_) {}
  if (exist && !confirm('恢复会用备份文件覆盖本机现有的全部数据。覆盖前会自动保留一份临时安全备份（可撤销一次）。确认继续？')) return;

  let bytes = bytesFrom(pwd);
  try {
    err.textContent = '正在校验备份并派生密钥…';
    await V.importBackup(pendingRestoreFile.text, bytes);
    bytes = null;
    err.textContent = '';
    const hadPrev = await V.hasPreRestoreBackup().catch(() => false);
    pendingRestoreFile = null;
    closeOverlay('restore-overlay');
    toast(hadPrev ? '已从备份恢复；误操作可在设置中撤销一次' : '已从备份恢复数据');
    if (restoreFromLock || $('app').hidden) showApp();
    else renderCards();
  } catch (e) {
    err.textContent = e.message || '恢复失败：备份损坏或主密码错误';
  } finally {
    if (bytes) bytes.fill(0);
  }
}

const MASTER_FIELDS = ['old-master', 'new-master', 'new-master-confirm'];

function clearMasterFields() {
  for (const id of MASTER_FIELDS) $(id).value = '';
}

function openChangeMaster() {
  clearMasterFields();
  $('master-error').textContent = '';
  $('master-overlay').classList.add('show');
}

// 注意：必须先读完三个输入框的值再校验，校验通过后才允许清空。
// 历史缺陷：曾在校验前清空 DOM，导致"确认新主密码"读到空串，
// 比较结果恒为 true，用户无论输入多少次都提示"两次输入不一致"。
async function submitChangeMaster() {
  const err = $('master-error');
  const oldPwd = $('old-master').value;
  const newPwd = $('new-master').value;
  const confirmPwd = $('new-master-confirm').value;
  err.textContent = '';
  if (!oldPwd) { err.textContent = '请输入原主密码'; return; }
  if (newPwd.length < CFG.MIN_MASTER_LEN) { err.textContent = `新主密码至少 ${CFG.MIN_MASTER_LEN} 个字符`; return; }
  if (newPwd !== confirmPwd) { err.textContent = '两次输入不一致'; return; }
  let oldBytes = bytesFrom(oldPwd);
  let newBytes = bytesFrom(newPwd);
  try {
    await V.changeMasterPassword(oldBytes, newBytes);
    oldBytes = null; newBytes = null;
    clearMasterFields();
    closeOverlay('master-overlay');
    toast('主密码已修改');
  } catch (e) {
    // 失败时保留输入，便于用户就地修正后重试。
    err.textContent = e.message || '修改失败';
  } finally {
    if (oldBytes) oldBytes.fill(0);
    if (newBytes) newBytes.fill(0);
  }
}

async function clearVaultUI() {
  if (!confirm('这将删除本机全部加密数据且不可恢复。确认继续？')) return;
  if (!confirm('请再次确认：主密码丢失后数据无法找回。')) return;
  try {
    await V.clearAll();
    lockApp();
    toast('保险库已清空');
  } catch (e) { toast(e.message); }
}

async function initLockUI() {
  const exist = await V.hasVault();
  const version = await V.getVaultVersion();
  const legacy = version === 1;
  busyTextRestore = legacy ? '迁移到 Argon2id' : (exist ? '解锁' : '创建保险库');
  $('confirm-field').hidden = exist;
  $('migrate-btn').hidden = !legacy;
  $('lock-btn').hidden = legacy;
  $('lock-btn').textContent = busyTextRestore;
  $('lock-sub').textContent = legacy
    ? '检测到旧版加密库，需要升级后继续使用'
    : (exist ? '输入主密码解锁' : '设置主密码，创建本地加密保险库');
  $('lock-hint').textContent = legacy
    ? '迁移会自动备份原库（同事务原子写入），失败则原数据保持不变。请先用原主密码解锁确认数据无误。'
    : (exist
      ? '数据仅加密保存在本机浏览器，采用 Argon2id + AES-256-GCM。主密码丢失无法找回。'
      : '主密码不会离开本机，也不存储在任何地方。请务必牢记；丢失后数据无法恢复。');
}

window.handleLock = handleLock;
window.lockApp = lockApp;
window.renderCards = renderCards;
window.openEditor = openEditor;
window.saveEntry = saveEntry;
window.openGenerator = openGenerator;
window.doGenerate = doGenerate;
window.useGenerated = useGenerated;
window.openSettings = openSettings;
window.undoRestore = undoRestore;
window.exportBackupFile = exportBackupFile;
window.openRestore = openRestore;
window.pickRestoreFile = pickRestoreFile;
window.submitRestore = submitRestore;
window.openChangeMaster = openChangeMaster;
window.submitChangeMaster = submitChangeMaster;
window.clearVaultUI = clearVaultUI;
window.closeOverlay = closeOverlay;
window.migrateLegacyUI = migrateLegacyUI;

// ============ 统一事件委托（替代内联 onclick，兼容严格 CSP） ============
// Tauri 的 CSP 为 script-src 'self'，不含 unsafe-inline，
// 因此 index.html 里不能写 onclick/oninput，全部由此处代理。
const ACTS = {
  unlock: handleLock,
  lock: lockApp,
  migrate: migrateLegacyUI,
  settings: openSettings,
  'auto-unlock': toggleAutoUnlock,
  'undo-restore': undoRestore,
  add: () => openEditor(),
  save: saveEntry,
  generator: openGenerator,
  generate: doGenerate,
  'use-generated': useGenerated,
  'change-master': openChangeMaster,
  'submit-master': submitChangeMaster,
  export: exportBackupFile,
  // 锁屏页未解锁 → 恢复成功后直接进入应用；设置页已解锁 → 留在应用内。
  restore: () => openRestore(!V.isUnlocked()),
  'restore-pick': pickRestoreFile,
  'restore-confirm': submitRestore,
  'clear-vault': clearVaultUI,
  close: el => closeOverlay(el.dataset.arg),
  // input 事件
  search: renderCards,
  'gen-length': () => {
    $('gen-length-value').textContent = $('gen-length').value;
    doGenerate();
  },
  'gen-option': doGenerate,
  'import-file': onRestoreFileChosen
};

// ============ 冷启动：若已开启免密，尝试自动解锁直接进入 ============
// 自动解锁失败（槽位损坏/被清除）时静默回退到主密码界面，不暴露细节。
(async function bootstrap() {
  try {
    const exist = await V.hasVault();
    if (exist && await V.isAutoUnlockEnabled()) {
      await V.autoUnlock();
      showApp();
      return;
    }
  } catch (_) { /* 回退到主密码解锁 */ }
  await initLockUI();
})();

document.addEventListener('click', ev => {
  const el = ev.target.closest('[data-act]');
  if (!el || el.tagName === 'INPUT') return; // input 交给 input/change 通道
  const fn = ACTS[el.dataset.act];
  if (fn) fn(el);
});
document.addEventListener('input', ev => {
  const el = ev.target.closest('[data-act]');
  if (!el || el.tagName !== 'INPUT') return;
  if (el.type !== 'range' && el.type !== 'text') return;
  const fn = ACTS[el.dataset.act];
  if (fn) fn(el);
});
document.addEventListener('change', ev => {
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  if (el.type === 'checkbox' || el.type === 'file') {
    const fn = ACTS[el.dataset.act];
    if (fn) fn(ev);
  }
});
