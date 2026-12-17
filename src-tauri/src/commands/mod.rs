//! IPC 命令模块汇总与前后端共享的数据契约。
//!
//! 数据契约与 `src/types.ts` 一一对齐：
//! - Rust 字段用 snake_case，通过 serde 的 `rename_all = "camelCase"` 映射为前端字段；
//! - `Recording` 结构三端（Web / 桌面 / 文件）完全一致。

pub mod audio;
pub mod storage;
pub mod system;
pub mod whisper;

pub use audio::{
    list_audio_devices, pause_system_audio_capture, resume_system_audio_capture,
    start_system_audio_capture, stop_system_audio_capture,
};
pub use storage::{export_recording, migrate_from_localstorage, read_text_file, write_text_file};
pub use system::{app_version, get_app_data_dir};
pub use whisper::{
    whisper_download_model, whisper_get_status, whisper_load_model, whisper_transcribe_file,
    whisper_transcribe_pcm16, whisper_transcribe_wav, whisper_unload_model,
};

use serde::{Deserialize, Serialize};

/// 转写片段（对应前端 `TranscriptSegment`）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptSegmentPayload {
    pub id: String,
    pub speaker: String,
    pub text: String,
    pub offset: f64,
    pub time: String,
}

/// 待办事项（对应前端 `TodoItem`）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoItemPayload {
    pub id: String,
    pub text: String,
    pub done: bool,
    pub assignee: String,
}

/// 思维导图节点（对应前端 `MindMapNode`，递归结构）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MindMapNodePayload {
    pub id: String,
    pub label: String,
    pub children: Vec<MindMapNodePayload>,
}

/// 完整听记记录（对应前端 `Recording`）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingPayload {
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub duration: f64,
    pub source: String,
    pub segments: Vec<TranscriptSegmentPayload>,
    pub summary: Vec<String>,
    pub todos: Vec<TodoItemPayload>,
    pub mindmap: MindMapNodePayload,
    pub tags: Vec<String>,
}

/// 音频设备（对应前端 `AudioDevice`）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDevice {
    pub id: String,
    pub name: String,
    pub is_monitor: bool,
}

// ── whisper 本地离线转写 IPC 数据契约（对应前端 src/types.ts） ──────────────

/// 模型状态（`whisper_get_status` 返回）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperModelStatus {
    /// unloaded / loading / ready / busy / error
    pub state: String,
    pub model_path: Option<String>,
    /// tiny / base / small / custom
    pub model_name: Option<String>,
    pub whisper_cpp_version: String,
    pub message: String,
}

/// 模型信息（`whisper_load_model` / `whisper_download_model` 返回）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperModelInfo {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
}

/// 转写片段：时间戳以毫秒暴露（whisper 原生百分秒 × 10）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperSegmentPayload {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

/// 完整转写结果。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperTranscription {
    pub text: String,
    pub segments: Vec<WhisperSegmentPayload>,
    pub language: String,
    pub duration_ms: u64,
    /// 使用的模型名，便于前端标注终稿来源。
    pub model: String,
    /// 本次输出是否经过繁→简转换，供前端标注。
    pub simplified: bool,
    /// 长音频分段数（短音频为 1）。
    pub chunk_count: u32,
    /// 是否走了分段转写路径。
    pub segmented: bool,
}
