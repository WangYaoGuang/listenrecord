//! 文件与迁移类命令：文本读写、纪要导出、localStorage 一次性迁移。
//!
//! 安全约定：所有用户可写路径先经过 `validate_user_path` 前缀校验，
//! 只允许落在「应用私有数据目录」或「用户主目录」内，拒绝 /etc、/usr 等越权路径。

use super::RecordingPayload;
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// 命令 3：把文本写入用户指定路径（路径应来自 dialog.save() 返回值）。
#[tauri::command]
pub fn write_text_file(path: String, content: String, app: AppHandle) -> AppResult<()> {
    let target = validate_user_path(&app, &path)?;
    ensure_parent(&target)?;
    fs::write(&target, content)?;
    Ok(())
}

/// 命令 4：读取文本文件（用于桌面端从 records.json / settings.json 恢复数据）。
#[tauri::command]
pub fn read_text_file(path: String, app: AppHandle) -> AppResult<String> {
    let target = validate_user_path(&app, &path)?;
    fs::read_to_string(&target).map_err(|error| AppError::Io(format!("读取文件失败：{error}")))
}

/// 命令 5：把一条听记导出为 Markdown 或 JSON，返回实际写入的绝对路径。
#[tauri::command]
pub fn export_recording(
    record: RecordingPayload,
    target_path: String,
    format: String,
    app: AppHandle,
) -> AppResult<String> {
    let target = validate_user_path(&app, &target_path)?;
    ensure_parent(&target)?;
    let content = if format.eq_ignore_ascii_case("json") {
        serde_json::to_string_pretty(&record)?
    } else {
        to_markdown(&record)
    };
    fs::write(&target, content)?;
    Ok(target.to_string_lossy().to_string())
}

/// 命令 9：把前端 localStorage 的 JSON 快照一次性写入应用私有文件。
/// payload 形如 `{ "records": [...], "settings": {...} }`，UTF-8 + 2 空格缩进。
#[tauri::command]
pub fn migrate_from_localstorage(payload: String, app: AppHandle) -> AppResult<()> {
    let value: Value = serde_json::from_str(&payload)
        .map_err(|error| AppError::Serialize(format!("迁移数据不是合法 JSON：{error}")))?;
    let records = value
        .get("records")
        .ok_or_else(|| AppError::Serialize("迁移数据缺少 records 字段".to_string()))?;
    let settings = value
        .get("settings")
        .ok_or_else(|| AppError::Serialize("迁移数据缺少 settings 字段".to_string()))?;

    let data_dir = app.state::<AppState>().data_dir.clone();
    fs::create_dir_all(&data_dir)?;
    // R8：先写临时文件再原子 rename，避免中途失败留下半迁移状态。
    let records_target = data_dir.join("records.json");
    let settings_target = data_dir.join("settings.json");
    let records_tmp = data_dir.join("records.json.part");
    let settings_tmp = data_dir.join("settings.json.part");
    fs::write(&records_tmp, serde_json::to_string_pretty(records)?)?;
    fs::write(&settings_tmp, serde_json::to_string_pretty(settings)?)?;
    fs::rename(&records_tmp, &records_target)?;
    fs::rename(&settings_tmp, &settings_target)?;
    Ok(())
}

/// 与前端 `nlp.ts#toMarkdown` 保持一致的 Markdown 导出格式。
fn to_markdown(record: &RecordingPayload) -> String {
    let mut lines: Vec<String> = Vec::new();
    lines.push(format!("# {}", record.title));
    lines.push(String::new());
    lines.push(format!("> 记录时间：{}  ", record.created_at));
    lines.push(format!(
        "> 时长：{} 分 {} 秒  ",
        (record.duration / 60.0) as i64,
        (record.duration % 60.0) as i64
    ));
    let source = if record.source == "demo" {
        "演示数据"
    } else {
        "本机实时听记"
    };
    lines.push(format!("> 来源：{}", source));
    lines.push(String::new());
    lines.push("## AI 会议纪要".to_string());
    lines.push(String::new());
    if record.summary.is_empty() {
        lines.push("- 暂无小结".to_string());
    } else {
        for item in &record.summary {
            lines.push(format!("- {item}"));
        }
    }
    lines.push(String::new());
    lines.push("## 待办事项".to_string());
    lines.push(String::new());
    if record.todos.is_empty() {
        lines.push("- 暂无待办".to_string());
    } else {
        for todo in &record.todos {
            let mark = if todo.done { "x" } else { " " };
            lines.push(format!(
                "- [{mark}] {}（{}）",
                todo.text, todo.assignee
            ));
        }
    }
    lines.push(String::new());
    lines.push("## 完整转写".to_string());
    lines.push(String::new());
    for segment in &record.segments {
        lines.push(format!(
            "**{} {}**：{}",
            segment.time, segment.speaker, segment.text
        ));
    }
    lines.push(String::new());
    lines.push("---".to_string());
    lines.push(String::new());
    lines.push("*由 听记 ListenRecord 生成 · 数据仅保存在本机*".to_string());
    lines.join("\n")
}

/// 确保写入目标的父目录存在。
fn ensure_parent(target: &Path) -> AppResult<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    Ok(())
}

/// 路径校验：校验**规范化后的完整目标**，仅允许应用数据目录或用户主目录（R7）。
fn validate_user_path(app: &AppHandle, raw: &str) -> AppResult<PathBuf> {
    if raw.trim().is_empty() {
        return Err(AppError::Io("目标路径不能为空".to_string()));
    }
    let target = PathBuf::from(raw);
    if target.file_name().is_none() {
        return Err(AppError::Io("目标路径缺少文件名".to_string()));
    }
    if target
        .components()
        .any(|component| matches!(component, std::path::Component::ParentDir))
    {
        return Err(AppError::Io("目标路径不能包含 ..".to_string()));
    }

    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| AppError::Io(format!("无法获取应用数据目录：{error}")))?;
    let data_root = data_dir.canonicalize().unwrap_or(data_dir);
    let home_raw = home_dir()?;
    let home = home_raw.canonicalize().unwrap_or(home_raw);
    let allowed_root = |path: &Path| path.starts_with(&data_root) || path.starts_with(&home);

    // 已存在的目标直接规范化校验（含符号链接）；不存在则校验父目录 + 严格文件名。
    let allowed = match target.canonicalize() {
        Ok(canonical) => allowed_root(&canonical),
        Err(_) => {
            let parent = target.parent().ok_or_else(|| {
                AppError::Io("目标路径缺少父目录，请选择有效的保存位置".to_string())
            })?;
            let canonical_parent = parent.canonicalize().map_err(|_| {
                AppError::Io("目标目录不存在，请通过文件对话框重新选择".to_string())
            })?;
            allowed_root(&canonical_parent)
        }
    };
    if allowed {
        Ok(target)
    } else {
        Err(AppError::Io(
            "出于安全考虑，仅允许保存到用户主目录或应用数据目录".to_string(),
        ))
    }
}

/// 跨平台获取用户主目录（Linux/macOS 用 HOME，Windows 用 USERPROFILE）。
fn home_dir() -> AppResult<PathBuf> {
    let raw = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .ok_or_else(|| AppError::Io("无法定位用户主目录".to_string()))?;
    Ok(PathBuf::from(raw))
}
