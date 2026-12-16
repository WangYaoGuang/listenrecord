//! 模型常量表与下载器：curl 子进程 + 300 ms 进度事件 + 原子落盘。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::commands::WhisperModelInfo;
use crate::error::{AppError, AppResult};

/// 模型描述：文件名、下载地址与期望大小（期望大小仅用于下载后校验）。
#[derive(Debug, Clone, Copy)]
pub struct ModelSpec {
    pub name: &'static str,
    pub file_name: &'static str,
    pub url: &'static str,
    pub mirror_url: &'static str,
    pub expected_size: u64,
    /// 是否允许在设置页一键下载（完整 small 体积过大，仅手动指定路径）。
    pub downloadable: bool,
}

/// 官方 ggml 模型表（大小来自实测 HEAD/下载结果）。
pub const MODEL_TABLE: &[ModelSpec] = &[
    ModelSpec {
        name: "tiny",
        file_name: "ggml-tiny.bin",
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin",
        mirror_url: "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin",
        expected_size: 77_691_713,
        downloadable: true,
    },
    ModelSpec {
        name: "base",
        file_name: "ggml-base.bin",
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin",
        mirror_url: "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-base.bin",
        expected_size: 147_951_465,
        downloadable: true,
    },
    ModelSpec {
        name: "small-q8_0",
        file_name: "ggml-small-q8_0.bin",
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q8_0.bin",
        mirror_url: "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-small-q8_0.bin",
        expected_size: 264_464_607,
        downloadable: true,
    },
    ModelSpec {
        name: "small-q5_1",
        file_name: "ggml-small-q5_1.bin",
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin",
        mirror_url: "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin",
        expected_size: 190_085_487,
        downloadable: true,
    },
    ModelSpec {
        name: "small",
        file_name: "ggml-small.bin",
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin",
        mirror_url: "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-small.bin",
        expected_size: 487_601_967,
        downloadable: false,
    },
];

/// 下载进度事件载荷（`whisper://download-progress`）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub model: String,
    pub downloaded: u64,
    pub total: u64,
    pub percent: f64,
}

/// 按名称查找模型规格；未知名称给出中文错误。
pub fn resolve_model(name: &str) -> AppResult<&'static ModelSpec> {
    MODEL_TABLE
        .iter()
        .find(|spec| spec.name == name)
        .ok_or_else(|| AppError::Whisper(format!(
            "未知模型：{}（可选 tiny / base / small-q8_0 / small-q5_1）",
            name
        )))
}

/// 默认模型落盘路径：`<data_dir>/models/ggml-base.bin`。
pub fn default_model_path(data_dir: &Path) -> PathBuf {
    data_dir.join("models").join("ggml-base.bin")
}

/// 指定模型落盘路径。
pub fn model_path(data_dir: &Path, spec: &ModelSpec) -> PathBuf {
    data_dir.join("models").join(spec.file_name)
}

/// 根据文件名推断模型简称（用于 UI 标注终稿来源）。
pub fn infer_model_name(path: &Path) -> String {
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    // 按长度降序：先匹配 small-q8_0 / small-q5_1，再匹配 small，确保来源标注精确到变体。
    for keyword in ["small-q8_0", "small-q5_1", "tiny", "base", "small", "medium", "large"] {
        if file_name.contains(keyword) {
            return keyword.to_string();
        }
    }
    "custom".to_string()
}

/// 下载模型到应用数据目录，并通过 Tauri 事件推送进度。
///
/// 本函数为**阻塞**实现，调用方必须放在 `spawn_blocking` 中。
pub fn download(app: &AppHandle, name: &str) -> AppResult<WhisperModelInfo> {
    let spec = resolve_model(name)?;
    if !spec.downloadable {
        return Err(AppError::Whisper(format!(
            "模型 {} 本期暂不开放下载（下载体积大、CPU 转写慢）",
            spec.name
        )));
    }

    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| AppError::Whisper(format!("无法定位应用数据目录：{}", error)))?;
    let models_dir = data_dir.join("models");
    fs::create_dir_all(&models_dir).map_err(|error| {
        AppError::Whisper(format!("创建模型目录失败：{}", error))
    })?;

    let target = model_path(&data_dir, spec);
    let partial = PathBuf::from(format!("{}.part", target.display()));

    // 已存在且大小合理则直接复用，避免重复下载 141 MiB。
    if let Ok(metadata) = fs::metadata(&target) {
        if metadata.len() >= spec.expected_size * 95 / 100 {
            return Ok(WhisperModelInfo {
                name: spec.name.to_string(),
                path: target.to_string_lossy().to_string(),
                size_bytes: metadata.len(),
            });
        }
    }

    let total = probe_content_length(spec.url).unwrap_or(spec.expected_size);
    emit_progress(app, spec.name, 0, total);

    let mut last_error = String::new();
    for url in [spec.url, spec.mirror_url] {
        match run_curl(app, url, &partial, spec.name, total) {
            Ok(()) => {
                let size = fs::metadata(&partial)
                    .map(|metadata| metadata.len())
                    .unwrap_or(0);
                if size < spec.expected_size * 95 / 100 {
                    last_error = format!("下载文件只有 {} 字节，疑似不完整", size);
                    let _ = fs::remove_file(&partial);
                    continue;
                }
                if target.exists() {
                    let _ = fs::remove_file(&target);
                }
                fs::rename(&partial, &target).map_err(|error| {
                    AppError::Whisper(format!("模型文件落盘失败：{}", error))
                })?;
                emit_progress(app, spec.name, size, size);
                return Ok(WhisperModelInfo {
                    name: spec.name.to_string(),
                    path: target.to_string_lossy().to_string(),
                    size_bytes: size,
                });
            }
            Err(error) => {
                last_error = error;
                let _ = fs::remove_file(&partial);
            }
        }
    }
    Err(AppError::Whisper(format!(
        "模型 {} 下载失败：{}。可手动下载 ggml-{}.bin 到 {} 后在设置页选择本地模型",
        spec.name,
        last_error,
        spec.name,
        models_dir.display()
    )))
}

/// HEAD 请求读取 `Content-Length`，失败时回退硬编码表。
fn probe_content_length(url: &str) -> Option<u64> {
    let output = Command::new("curl")
        .args(["-sS", "-I", "-L", "--max-time", "20", url])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    text.lines()
        .filter_map(|line| {
            let (key, value) = line.split_once(':')?;
            if key.trim().eq_ignore_ascii_case("content-length") {
                value.trim().parse::<u64>().ok()
            } else {
                None
            }
        })
        .last()
}

/// 启动 curl 子进程并轮询文件大小，推送进度事件。
fn run_curl(app: &AppHandle, url: &str, partial: &Path, name: &str, total: u64) -> Result<(), String> {
    let partial_str = partial.to_string_lossy().to_string();
    let mut child = Command::new("curl")
        .args([
            "-L",
            "--fail",
            "--retry",
            "3",
            "--silent",
            "--show-error",
            // R9：防止连接建立后长期无数据导致 spawn_blocking 线程永久占用。
            "--max-time",
            "1800",
            "--speed-time",
            "30",
            "--speed-limit",
            "1024",
            "-o",
            &partial_str,
            url,
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("无法启动 curl：{}", error))?;

    let deadline = Instant::now() + Duration::from_secs(1900);
    loop {
        if Instant::now() > deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err("下载超过 1900 秒总时限，已中止（可重试或手动下载模型文件）".to_string());
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                if status.success() {
                    return Ok(());
                }
                let mut stderr = String::new();
                if let Some(mut pipe) = child.stderr.take() {
                    use std::io::Read;
                    let _ = pipe.read_to_string(&mut stderr);
                }
                return Err(format!("curl 退出码 {}：{}", status, stderr.trim()));
            }
            Ok(None) => {
                let downloaded = fs::metadata(partial).map(|meta| meta.len()).unwrap_or(0);
                emit_progress(app, name, downloaded, total);
                thread::sleep(Duration::from_millis(300));
            }
            Err(error) => return Err(format!("轮询下载进程失败：{}", error)),
        }
    }
}

/// 推送一次下载进度事件；前端监听失败不影响下载本身。
fn emit_progress(app: &AppHandle, name: &str, downloaded: u64, total: u64) {
    let percent = if total > 0 {
        (downloaded as f64 / total as f64 * 100.0).min(100.0)
    } else {
        0.0
    };
    let _ = app.emit(
        "whisper://download-progress",
        DownloadProgress {
            model: name.to_string(),
            downloaded,
            total,
            percent,
        },
    );
}
