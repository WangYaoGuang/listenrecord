//! 后端统一错误类型。所有 IPC 命令返回 `Result<T, AppError>`，
//! 错误序列化为 `{ kind, message }`，前端 `call<T>()` 统一转成中文提示。

use serde::ser::{SerializeMap, Serializer};
use serde::Serialize;

/// 桌面端四类业务错误，消息全部为中文，可直接展示给用户。
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("文件读写失败：{0}")]
    Io(String),
    // 前端 dialog 插件返回的对话框错误已在 ipc.ts 统一转中文，此变体为后端预留
    #[allow(dead_code)]
    #[error("文件对话框失败：{0}")]
    Dialog(String),
    #[error("音频设备不可用：{0}")]
    Audio(String),
    #[error("数据格式错误：{0}")]
    Serialize(String),
    #[error("本地转写失败：{0}")]
    Whisper(String),
}

impl AppError {
    /// 返回可直接展示的中文消息。
    pub fn to_message(&self) -> String {
        self.to_string()
    }

    /// 返回稳定的错误类别标识，便于前端埋点（不上传）。
    pub fn kind(&self) -> &'static str {
        match self {
            AppError::Io(_) => "io",
            AppError::Dialog(_) => "dialog",
            AppError::Audio(_) => "audio",
            AppError::Serialize(_) => "serialize",
            AppError::Whisper(_) => "whisper",
        }
    }
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let mut map = serializer.serialize_map(Some(2))?;
        map.serialize_entry("kind", self.kind())?;
        map.serialize_entry("message", &self.to_message())?;
        map.end()
    }
}

impl From<std::io::Error> for AppError {
    fn from(error: std::io::Error) -> Self {
        AppError::Io(error.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(error: serde_json::Error) -> Self {
        AppError::Serialize(error.to_string())
    }
}

impl From<whisper_rs::WhisperError> for AppError {
    fn from(error: whisper_rs::WhisperError) -> Self {
        AppError::Whisper(error.to_string())
    }
}

/// 所有命令的统一返回别名。
pub type AppResult<T> = Result<T, AppError>;
