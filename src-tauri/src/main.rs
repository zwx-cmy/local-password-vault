// 桌面入口：Windows 下使用 GUI 子系统，启动时不弹出命令行窗口。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    password_vault_lib::run()
}
