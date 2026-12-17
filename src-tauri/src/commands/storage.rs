//! 文件与迁移类命令：文本读写、纪要导出、localStorage 一次性迁移。
//!
//! 安全约定：所有用户可写路径先经过 `validate_user_path` 前缀校验，
//! 只允许落在「应用私有数据目录」或「用户主目录」内，拒绝 /etc、/usr 等越权路径。

use super::RecordingPayload;
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// 命令 3：把文本写入用户指定路径（路径应来自 dialog.save() 返回值）。
#[tauri::command]
pub fn write_text_file(path: String, content: String, app: AppHandle) -> AppResult<()> {
    let target = validate_user_path(&app, &path)?;
    atomic_write(&target, content.as_bytes())?;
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
    markdown: Option<String>,
    app: AppHandle,
) -> AppResult<String> {
    let target = validate_user_path(&app, &target_path)?;
    ensure_parent(&target)?;
    let content = if format.eq_ignore_ascii_case("json") {
        serde_json::to_string_pretty(&record)?
    } else if let Some(preformatted) = markdown.filter(|value| !value.trim().is_empty()) {
        // 前端已有唯一的 Markdown 渲染实现（本地化时间等）；走桌面导出时沿用同一份文本，
        // 避免 Rust 与 TypeScript 两份格式逐渐漂移。
        preformatted
    } else {
        to_markdown(&record)
    };
    atomic_write(&target, content.as_bytes())?;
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

    let state = app.state::<AppState>();
    let _guard = state
        .storage_migration
        .lock()
        .map_err(|_| AppError::Serialize("数据迁移状态暂时不可用".to_string()))?;
    let data_dir = state.data_dir.clone();
    fs::create_dir_all(&data_dir)?;
    // R8：先写临时文件再原子 rename，避免中途失败留下半文件；第二个 rename 失败时回滚第一个文件。
    let records_target = data_dir.join("records.json");
    let settings_target = data_dir.join("settings.json");
    let records_tmp = data_dir.join("records.json.part");
    let settings_tmp = data_dir.join("settings.json.part");
    let records_bytes = serde_json::to_vec_pretty(records)?;
    let settings_bytes = serde_json::to_vec_pretty(settings)?;
    let previous_records = fs::read(&records_target).ok();

    if let Err(error) = write_file_sync(&records_tmp, &records_bytes) {
        let _ = fs::remove_file(&records_tmp);
        return Err(error);
    }
    if let Err(error) = write_file_sync(&settings_tmp, &settings_bytes) {
        let _ = fs::remove_file(&records_tmp);
        let _ = fs::remove_file(&settings_tmp);
        return Err(error);
    }
    if let Err(error) = fs::rename(&records_tmp, &records_target) {
        let _ = fs::remove_file(&records_tmp);
        let _ = fs::remove_file(&settings_tmp);
        return Err(error.into());
    }
    if let Err(error) = fs::rename(&settings_tmp, &settings_target) {
        let _ = fs::remove_file(&settings_tmp);
        let rollback = match previous_records {
            Some(bytes) => atomic_write(&records_target, &bytes),
            None => fs::remove_file(&records_target).map_err(AppError::from),
        };
        return match rollback {
            Ok(()) => Err(AppError::Io(format!(
                "写入 settings.json 失败，已回滚 records.json：{error}"
            ))),
            Err(rollback_error) => Err(AppError::Io(format!(
                "写入 settings.json 失败且回滚 records.json 失败：{error}；{rollback_error}"
            ))),
        };
    }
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
    let source = match record.source.as_str() {
        "demo" => "演示数据",
        "file" => "文件导入",
        "note" => "速记文本",
        _ => "本机实时听记",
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

/// 同目录唯一临时文件名；同目录保证 rename 不跨文件系统。
fn unique_temp_path(target: &Path, suffix: &str) -> AppResult<PathBuf> {
    let parent = target
        .parent()
        .ok_or_else(|| AppError::Io("目标路径缺少父目录".to_string()))?;
    let file_name = target
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("listenrecord");
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    Ok(parent.join(format!(
        ".{file_name}.{}.{stamp}.{seq}.{suffix}",
        std::process::id(),
    )))
}

/// 写入并落盘到指定文件（不负责原子替换）。
fn write_file_sync(path: &Path, bytes: &[u8]) -> AppResult<()> {
    let mut file = fs::File::create(path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(())
}

/// 原子写：先写同目录临时文件，fsync 后 rename 覆盖目标。中途失败不会留下半截目标文件。
fn atomic_write(target: &Path, bytes: &[u8]) -> AppResult<()> {
    ensure_parent(target)?;
    let temp = unique_temp_path(target, "tmp")?;
    let result = write_file_sync(&temp, bytes).and_then(|()| {
        fs::rename(&temp, target).map_err(AppError::from)
    });
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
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

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "listenrecord-{label}-{}-{stamp}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("创建临时目录失败");
        dir
    }

    #[test]
    fn atomic_write_creates_and_replaces_without_leaving_temp_files() {
        let dir = temp_dir("atomic-write");
        let target = dir.join("records.json");
        atomic_write(&target, b"first").expect("首次原子写入失败");
        assert_eq!(fs::read(&target).expect("读取目标失败"), b"first");
        atomic_write(&target, b"second-longer-content").expect("覆盖原子写入失败");
        assert_eq!(
            fs::read(&target).expect("读取覆盖后的目标失败"),
            b"second-longer-content"
        );
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .expect("读取临时目录失败")
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(leftovers, vec!["records.json".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn atomic_write_creates_missing_parent_directory() {
        let dir = temp_dir("atomic-parent");
        let target = dir.join("nested").join("settings.json");
        atomic_write(&target, b"{}").expect("创建父目录并原子写入失败");
        assert_eq!(fs::read(&target).expect("读取目标失败"), b"{}");
        let _ = fs::remove_dir_all(&dir);
    }
}
