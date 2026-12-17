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

    // BUG-2：已有完整模型时直接返回会导致前端停在初始 0/0；补发一次 100% 事件。
    // 只接受不小于期望大小的文件：旧逻辑按 95% 放行，会把截断/损坏的模型当成完整文件。
    if let Ok(metadata) = fs::metadata(&target) {
        if model_size_is_complete(metadata.len(), spec.expected_size) {
            emit_progress(app, spec.name, metadata.len(), metadata.len());
            return Ok(WhisperModelInfo {
                name: spec.name.to_string(),
                path: target.to_string_lossy().to_string(),
                size_bytes: metadata.len(),
            });
        }
    }

    // BUG-4：清掉上次中断留下的 .part，否则首次轮询会先读到旧字节造成进度回跳。
    let _ = fs::remove_file(&partial);

    let total = probe_content_length(spec.url).unwrap_or(spec.expected_size);
    emit_progress(app, spec.name, 0, total);

    let mut last_error = String::new();
    for url in [spec.url, spec.mirror_url] {
        match run_curl(app, url, &partial, spec.name, total) {
            Ok(()) => {
                let size = fs::metadata(&partial)
                    .map(|metadata| metadata.len())
                    .unwrap_or(0);
                if !model_size_is_complete(size, spec.expected_size) {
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
///
/// BUG-1/BUG-5：只解析**最后一个 HTTP 响应块**且只接受 2xx；绝不取重定向链的某个
/// 302 的 Content-Length（实测 HF 302 带 `content-length: 1135`，最终 200 才是 147951465；
/// 若最终响应是 chunked 无 Content-Length，旧实现 `.last()` 会误用 1135 → 秒到 100%）。
/// 必须加 `--fail`：curl 默认即使 HTTP 404 也返回 0，实测 404 响应 `content-length: 15`
/// 会被误当成模型大小 → 下载 15 字节即 100%。
fn probe_content_length(url: &str) -> Option<u64> {
    let output = Command::new("curl")
        .args(["-sS", "-I", "-L", "--fail", "--max-time", "20", url])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    parse_last_response_content_length(&text)
}

/// 纯函数：从 curl -I -L 输出中解析最终 2xx 响应的 Content-Length。
fn parse_last_response_content_length(headers: &str) -> Option<u64> {
    let mut final_status: Option<u16> = None;
    let mut final_length: Option<u64> = None;

    for line in headers.lines() {
        let line = line.trim_end_matches('\r');
        if line.len() >= 5 && line[..5].eq_ignore_ascii_case("HTTP/") {
            // 新的响应块开始：重置上一块的 Content-Length。
            let status = line
                .split_whitespace()
                .nth(1)
                .and_then(|code| code.parse::<u16>().ok());
            final_status = status;
            final_length = None;
            continue;
        }
        if let Some((key, value)) = line.split_once(':') {
            if key.trim().eq_ignore_ascii_case("content-length") {
                if let Ok(length) = value.trim().parse::<u64>() {
                    final_length = Some(length);
                }
            }
        }
    }

    let is_success = final_status
        .map(|status| (200..300).contains(&status))
        .unwrap_or(false);
    match (is_success, final_length) {
        (true, Some(length)) if length > 0 => Some(length),
        _ => None,
    }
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
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("轮询下载进程失败：{}", error));
            }
        }
    }
}

/// 模型文件是否完整：允许与期望大小相等或更大（上游文件更新），但拒绝被截断的文件。
fn model_size_is_complete(actual: u64, expected: u64) -> bool {
    expected > 0 && actual >= expected
}

/// 推送一次下载进度事件；前端监听失败不影响下载本身。
fn emit_progress(app: &AppHandle, name: &str, downloaded: u64, total: u64) {
    let (downloaded, percent) = progress_values(downloaded, total);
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

/// 纯函数：把 downloaded 夹到 [0,total]，percent 夹到 [0,100]，避免 UI 出现「200/141 MiB」。
fn progress_values(downloaded: u64, total: u64) -> (u64, f64) {
    if total == 0 {
        return (downloaded, 0.0);
    }
    let clamped = downloaded.min(total);
    let percent = (clamped as f64 / total as f64 * 100.0).clamp(0.0, 100.0);
    (clamped, percent)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn head_parser_uses_final_200_not_redirect() {
        let headers = "HTTP/2 302 \r\ncontent-length: 1135\r\nlocation: https://cdn\r\n\r\nHTTP/2 200 \r\ncontent-length: 147951465\r\n";
        assert_eq!(parse_last_response_content_length(headers), Some(147_951_465));
    }

    #[test]
    fn head_parser_rejects_404_and_chunked_final() {
        let not_found = "HTTP/2 302 \r\ncontent-length: 1095\r\n\r\nHTTP/2 404 \r\ncontent-length: 15\r\n";
        assert_eq!(parse_last_response_content_length(not_found), None);
        let chunked = "HTTP/2 302 \r\ncontent-length: 1135\r\n\r\nHTTP/2 200 \r\ntransfer-encoding: chunked\r\n";
        assert_eq!(parse_last_response_content_length(chunked), None);
        assert_eq!(parse_last_response_content_length(""), None);
    }

    #[test]
    fn progress_is_clamped_and_monotonic_values() {
        assert_eq!(progress_values(0, 100), (0, 0.0));
        assert_eq!(progress_values(50, 100), (50, 50.0));
        // 旧 .part 残留或 HEAD 取错时 downloaded > total，不能再显示 200/100 MiB。
        assert_eq!(progress_values(200, 100), (100, 100.0));
        assert_eq!(progress_values(42, 0), (42, 0.0));
    }

    #[test]
    fn simulates_download_event_sequence() {
        // 模拟 147,951,465 B 模型按 0/25/50/75/100% 推进度，验证每帧 percent 正确且单调。
        let total = 147_951_465u64;
        let sequence = [0u64, total / 4, total / 2, total * 3 / 4, total];
        let percents: Vec<f64> = sequence
            .iter()
            .map(|&downloaded| progress_values(downloaded, total).1)
            .collect();
        assert!((percents[0] - 0.0).abs() < 0.001);
        assert!((percents[2] - 50.0).abs() < 0.001);
        assert_eq!(percents[4], 100.0);
        for pair in percents.windows(2) {
            assert!(pair[1] >= pair[0], "进度百分比不得回退");
        }
    }

    #[test]
    fn truncated_model_is_rejected_even_above_95_percent() {
        let expected = 147_951_465u64;
        assert!(model_size_is_complete(expected, expected));
        assert!(model_size_is_complete(expected + 1, expected));
        // 旧实现 expected * 95 / 100 会误判 96% 的截断文件为完整。
        assert!(!model_size_is_complete(expected * 96 / 100, expected));
        assert!(!model_size_is_complete(0, expected));
        assert!(!model_size_is_complete(100, 0));
    }
}
