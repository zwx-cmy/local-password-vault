// Rust 侧不注册任何自定义 command：加密与存储都在 WebView 内完成。
// 仅注册两个官方插件，用于让用户主动选择公共目录保存/打开 .pwvault 备份文件：
//   - dialog：系统文件选择器（Android 上返回 content:// URI）
//   - fs：写入/读取用户选中的那个文件（dialog 会自动把它加入 fs scope）
// 权限在 capabilities/default.json 中以最小范围授予。
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .run(tauri::generate_context!())
        .expect("failed to run password vault");
}
