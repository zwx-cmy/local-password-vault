// fileio.js —— 备份文件的平台适配层。
// Tauri 环境（Windows 桌面 / Android）：用系统文件选择器，让用户主动选公共目录。
// 纯浏览器环境：降级为 a[download]（下载目录）+ input[file]（选文件读取）。
//
// 关键：本应用"没有服务器"，所有文件读写都是本机操作，不依赖 python -m http.server
// 或任何网络服务。Tauri 下 dialog 返回一个 content:// URI 或路径，
// fs 插件可读写它（dialog 会自动把该路径加入 fs scope）。
import { CFG } from './config.js';

// 动态导入 Tauri 插件：仅在实际处于 Tauri WebView 时才加载，
// 否则浏览器会因找不到 @tauri-apps/api 的 IPC 而报错。
let _tauri = null; // { save, open, writeTextFile, readTextFile, isTauri }
let _loadPromise = null;

export async function detectTauri() {
  if (_tauri) return _tauri.isTauri;
  if (!_loadPromise) {
    _loadPromise = (async () => {
      // Tauri 2 注入 __TAURI_INTERNALS__ 作为运行时标志。
      const isTauri = typeof window !== 'undefined' &&
                      (window.__TAURI_INTERNALS__ !== undefined || window.__TAURI__ !== undefined);
      if (!isTauri) {
        _tauri = { isTauri: false };
        return false;
      }
      try {
        // 用 vendor 的相对路径动态导入，避免裸模块名与 CSP inline 限制。
        const dialog = await import('./vendor/tauri/dialog/index.js');
        const fs = await import('./vendor/tauri/fs/index.js');
        _tauri = {
          isTauri: true,
          save: dialog.save,
          open: dialog.open,
          writeTextFile: fs.writeTextFile,
          readTextFile: fs.readTextFile,
        };
      } catch (_) {
        // 处于 Tauri 但插件未注入（构建配置缺失）：降级，并标记原因。
        _tauri = { isTauri: false, pluginMissing: true };
      }
      return _tauri.isTauri;
    })();
  }
  await _loadPromise;
  return _tauri.isTauri;
}

export async function isNativeFilePicker() { return await detectTauri(); }

// 让用户选择保存位置并写入 .pwvault 文件。
// 返回 { ok, path, mode, warning }：
//   ok=true  path=实际路径/URI  mode='native'|'browser'
export async function saveBackupFile(text, fileName) {
  const native = await detectTauri();
  if (native) {
    try {
      const chosen = await _tauri.save({
        title: '保存加密备份',
        defaultPath: fileName,
        filters: [{ name: '密码库加密备份 (.pwvault)', extensions: ['pwvault'] }],
      });
      if (!chosen) return { ok: false, cancelled: true };
      await _tauri.writeTextFile(chosen, text);
      return { ok: true, path: chosen, mode: 'native' };
    } catch (e) {
      return { ok: false, error: e.message || '保存失败' };
    }
  }
  // 浏览器降级：下载到浏览器默认目录，无法由用户选公共目录。
  try {
    const blob = new Blob([text], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return {
      ok: true, path: fileName, mode: 'browser',
      warning: '当前为浏览器环境，文件已保存到浏览器下载目录。正式 App 中可用系统选择器保存到手机「下载」或「文档」。'
    };
  } catch (e) {
    return { ok: false, error: e.message || '导出失败' };
  }
}

// 让用户从本机选择 .pwvault 文件并读取文本。
// 支持两种方式：Tauri 原生选择器，或 HTML input[file]（浏览器/降级）。
// inputEl 是页面上隐藏的 <input type=file>；native 失败时回退到它。
export async function pickBackupFile(inputEl, onPicked) {
  const native = await detectTauri();
  if (native) {
    try {
      const chosen = await _tauri.open({
        title: '选择加密备份文件',
        multiple: false,
        directory: false,
        filters: [{ name: '密码库加密备份 (.pwvault)', extensions: ['pwvault'] }],
      });
      if (!chosen) return { ok: false, cancelled: true };
      const text = await _tauri.readTextFile(chosen);
      if (typeof text !== 'string' || text.length > CFG.MAX_BACKUP_BYTES) {
        return { ok: false, error: '备份文件过大或无法读取' };
      }
      return { ok: true, text, path: chosen, mode: 'native' };
    } catch (e) {
      return { ok: false, error: e.message || '读取失败' };
    }
  }
  // 浏览器 / 降级：触发 input[file]，由 onPicked 回调把文本交回。
  if (!inputEl) return { ok: false, error: '当前环境不支持选择文件' };
  inputEl.value = '';
  inputEl.click();
  return { ok: true, mode: 'input', pending: true, onPicked };
}

// 读取 input[file] 选中的文件文本（浏览器降级通道）。
export async function readInputFile(file) {
  if (!file) return { ok: false, cancelled: true };
  if (file.size > CFG.MAX_BACKUP_BYTES) return { ok: false, error: '备份文件过大' };
  try {
    const text = await file.text();
    return { ok: true, text, path: file.name, mode: 'input' };
  } catch (e) {
    return { ok: false, error: e.message || '读取失败' };
  }
}
