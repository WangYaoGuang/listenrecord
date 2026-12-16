//! 系统信息类命令：应用版本、应用数据目录。

use crate::error::{AppError, AppResult};
use tauri::{AppHandle, Manager};

/// 命令 1：返回 Cargo.toml 中的应用版本号。
#[tauri::command]
pub fn app_version(app: AppHandle) -> AppResult<String> {
    Ok(app.package_info().version.to_string())
}

/// 命令 2：返回应用私有数据目录的绝对路径（设置页展示 / 文件适配器使用）。
#[tauri::command]
pub fn get_app_data_dir(app: AppHandle) -> AppResult<String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| AppError::Io(format!("无法获取应用数据目录：{error}")))?;
    Ok(dir.to_string_lossy().to_string())
}
