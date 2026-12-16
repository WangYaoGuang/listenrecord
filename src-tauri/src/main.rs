// 发布版隐藏 Windows 控制台窗口；桌面入口仅调用 lib.rs 的 run()
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    listenrecord_app_lib::run();
}
