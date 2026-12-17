//! whisper 本地离线转写的 7 个 IPC 命令。
//!
//! 所有 CPU 密集操作（模型加载 / WAV 解码 / 推理）都在 `spawn_blocking` 中执行；
//! 状态由 `AppState.whisper: Mutex<WhisperState>` 单一真源表达，推理期间持锁 → 对外状态为 busy。
//!
//! 注：项目锁定的 Tauri 2.9.5 尚未提供 `tauri::ipc::ByteArray`，
//! 二进制入参使用 base64 字符串（前端 btoa 分块编码，Rust base64::STANDARD 解码），
//! 比 JSON number 数组小 2.68×、编码快约 13×。

use std::fs;
use std::path::PathBuf;

use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use whisper_rs::{WhisperContext, WhisperContextParameters};

use super::{WhisperModelInfo, WhisperModelStatus, WhisperTranscription};
use crate::error::{AppError, AppResult};
use crate::state::{AppState, WhisperRuntime, WhisperState};
use crate::whisper::audio::{resample_linear, wav_bytes_to_mono_f32};
use crate::whisper::model::{default_model_path, download as download_model, infer_model_name};
use crate::whisper::runtime::transcribe_samples;

/// 分段转写进度事件载荷（`whisper://transcribe-progress`）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TranscribeProgress {
    chunk: usize,
    total: usize,
    percent: f64,
}

/// base64 解码 WAV 字节；非法输入给出中文错误。
fn decode_base64(input: &str, label: &str) -> AppResult<Vec<u8>> {
    base64::engine::general_purpose::STANDARD
        .decode(input)
        .map_err(|error| AppError::Whisper(format!("{} base64 解码失败：{}", label, error)))
}

/// 查询本地模型状态；拿不到锁说明推理中，返回 busy，绝不阻塞 UI。
#[tauri::command]
pub async fn whisper_get_status(app: AppHandle) -> AppResult<WhisperModelStatus> {
    let state = app.state::<AppState>();
    let version = whisper_rs::WHISPER_CPP_VERSION.to_string();
    let result = match state.whisper.try_lock() {
        Ok(guard) => {
            let (path, name) = match &*guard {
                WhisperState::Ready(runtime) => (
                    Some(runtime.model_path.clone()),
                    Some(runtime.model_name.clone()),
                ),
                _ => (None, None),
            };
            let message = match &*guard {
                WhisperState::Unloaded => {
                    "尚未加载本地模型；可在设置页下载或选择本地 .bin 文件".to_string()
                }
                WhisperState::Loading => "本地模型正在加载，请稍候".to_string(),
                WhisperState::Ready(_) => {
                    "本地模型已就绪，录音结束后将自动转写终稿".to_string()
                }
                WhisperState::Error(reason) => format!("本地模型加载失败：{}", reason),
            };
            Ok(WhisperModelStatus {
                state: guard.label().to_string(),
                model_path: path,
                model_name: name,
                whisper_cpp_version: version,
                message,
            })
        }
        Err(_) => Ok(WhisperModelStatus {
            state: "busy".to_string(),
            model_path: None,
            model_name: None,
            whisper_cpp_version: version,
            message: "本地模型正在转写中，请稍候".to_string(),
        }),
    };
    result
}

/// 加载模型：`path = null` 使用 `<data_dir>/models/ggml-base.bin`。
#[tauri::command]
pub async fn whisper_load_model(app: AppHandle, path: Option<String>) -> AppResult<WhisperModelInfo> {
    tauri::async_runtime::spawn_blocking(move || load_blocking(&app, path))
        .await
        .map_err(|error| AppError::Whisper(format!("模型加载任务失败：{}", error)))?
}

/// 卸载模型，释放约 200–400 MB 内存。
#[tauri::command]
pub async fn whisper_unload_model(app: AppHandle) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        // 与加载/转写共用同一把串行锁：加载进行中时等待其结束再卸载，避免「卸载后加载器又把模型写回 Ready」。
        let _load_guard = state
            .whisper_load
            .lock()
            .map_err(|_| AppError::Whisper("模型加载锁已被占用".to_string()))?;
        let mut guard = state
            .whisper
            .lock()
            .map_err(|_| AppError::Whisper("whisper 状态锁已被占用".to_string()))?;
        *guard = WhisperState::Unloaded;
        Ok(())
    })
    .await
    .map_err(|error| AppError::Whisper(format!("模型卸载任务失败：{}", error)))?
}

/// 下载模型（curl 子进程 + 进度事件）；加载由设置页显式调用。
#[tauri::command]
pub async fn whisper_download_model(app: AppHandle, model: String) -> AppResult<WhisperModelInfo> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _download_guard = state.whisper_download.try_lock().map_err(|_| {
            AppError::Whisper("已有模型下载任务正在进行中，请等待完成".to_string())
        })?;
        download_model(&app, &model)
    })
    .await
    .map_err(|error| AppError::Whisper(format!("模型下载任务失败：{}", error)))?
}

/// 转写内存中的 WAV（前端 PCM 旁路生成的 16 kHz/mono/s16 WAV，base64 编码传入）。
#[tauri::command]
pub async fn whisper_transcribe_wav(
    app: AppHandle,
    wav: String,
    language: Option<String>,
    persist: Option<bool>,
    output_simplified: Option<bool>,
) -> AppResult<WhisperTranscription> {
    tauri::async_runtime::spawn_blocking(move || {
        let wav_bytes = decode_base64(&wav, "WAV")?;
        let samples = wav_bytes_to_mono_f32(&wav_bytes)?;
        if persist.unwrap_or(false) {
            persist_wav(&app, &wav_bytes);
        }
        transcribe_with_samples(&app, samples, language, output_simplified.unwrap_or(true))
    })
    .await
    .map_err(|error| AppError::Whisper(format!("转写任务失败：{}", error)))?
}

/// 转写磁盘 WAV（系统声音录制结果 / 用户选择的样例）。
#[tauri::command]
pub async fn whisper_transcribe_file(
    app: AppHandle,
    path: String,
    language: Option<String>,
    output_simplified: Option<bool>,
    remove_after: Option<bool>,
) -> AppResult<WhisperTranscription> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = fs::read(&path).map_err(|error| {
            AppError::Whisper(format!("读取音频文件 {} 失败：{}", path, error))
        })?;
        let samples = wav_bytes_to_mono_f32(&bytes)?;
        let result = transcribe_with_samples(&app, samples, language, output_simplified.unwrap_or(true))?;
        if remove_after.unwrap_or(false) {
            // 系统声音临时 WAV 在成功转写后默认删除，避免长期运行磁盘无限增长；失败时保留便于排查。
            let _ = fs::remove_file(&path);
        }
        Ok(result)
    })
    .await
    .map_err(|error| AppError::Whisper(format!("转写任务失败：{}", error)))?
}

/// 内存 PCM16 直传（base64 编码的 little-endian s16 字节流）。
#[tauri::command]
pub async fn whisper_transcribe_pcm16(
    app: AppHandle,
    pcm: String,
    sample_rate: u32,
    language: Option<String>,
    output_simplified: Option<bool>,
) -> AppResult<WhisperTranscription> {
    tauri::async_runtime::spawn_blocking(move || {
        if sample_rate == 0 {
            return Err(AppError::Whisper("采样率不能为 0".to_string()));
        }
        let pcm_bytes = decode_base64(&pcm, "PCM16")?;
        if pcm_bytes.len() % 2 != 0 {
            return Err(AppError::Whisper("PCM16 字节数必须为偶数".to_string()));
        }
        let pcm: Vec<i16> = pcm_bytes
            .chunks_exact(2)
            .map(|pair| i16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        let f32_samples: Vec<f32> = pcm.iter().map(|sample| *sample as f32 / 32768.0).collect();
        let samples = if sample_rate == 16_000 {
            f32_samples
        } else {
            resample_linear(&f32_samples, sample_rate, 16_000)
        };
        transcribe_with_samples(&app, samples, language, output_simplified.unwrap_or(true))
    })
    .await
    .map_err(|error| AppError::Whisper(format!("转写任务失败：{}", error)))?
}

/// 加载入口：用 `whisper_load` 串行化，避免并发加载重复构造大上下文（R1）。
fn load_blocking(app: &AppHandle, path: Option<String>) -> AppResult<WhisperModelInfo> {
    let state = app.state::<AppState>();
    let _load_guard = state
        .whisper_load
        .lock()
        .map_err(|_| AppError::Whisper("模型加载锁已被占用".to_string()))?;
    load_serialized(app, path)
}

/// 已持有 `whisper_load` 时的实际加载逻辑；`whisper` 锁只在状态切换时短暂持有。
fn load_serialized(app: &AppHandle, path: Option<String>) -> AppResult<WhisperModelInfo> {
    let state = app.state::<AppState>();
    let target: PathBuf = match path {
        Some(raw) => {
            let candidate = PathBuf::from(raw.trim());
            if !candidate.is_file() {
                return Err(AppError::Whisper(format!(
                    "模型文件不存在：{}",
                    candidate.display()
                )));
            }
            let extension_ok = candidate
                .extension()
                .and_then(|extension| extension.to_str())
                .map(|extension| extension.eq_ignore_ascii_case("bin"))
                .unwrap_or(false);
            if !extension_ok {
                return Err(AppError::Whisper("模型文件扩展名必须是 .bin".to_string()));
            }
            fs::canonicalize(&candidate).unwrap_or(candidate)
        }
        None => {
            let candidate = default_model_path(&state.data_dir);
            if !candidate.is_file() {
                return Err(AppError::Whisper(
                    "默认模型尚未下载：请在设置页一键下载，或选择本地 ggml-base.bin".to_string(),
                ));
            }
            candidate
        }
    };

    let target_string = target.to_string_lossy().to_string();
    // 命中复用检查与写入分开：构造 WhisperContext 时不持锁，get_status 可见 Loading。
    {
        let guard = state
            .whisper
            .lock()
            .map_err(|_| AppError::Whisper("whisper 状态锁已被占用".to_string()))?;
        if let WhisperState::Ready(runtime) = &*guard {
            if runtime.model_path == target_string {
                return Ok(model_info(&target, &runtime.model_name));
            }
        }
    }

    {
        let mut guard = state
            .whisper
            .lock()
            .map_err(|_| AppError::Whisper("whisper 状态锁已被占用".to_string()))?;
        *guard = WhisperState::Loading;
    }

    let constructed = WhisperContext::new_with_params(&target, WhisperContextParameters::default())
        .map_err(|error| {
            AppError::Whisper(format!("加载模型 {} 失败：{}", target.display(), error))
        })
        .map(|context| (context, infer_model_name(&target)));

    match constructed {
        Ok((context, model_name)) => {
            let mut guard = state
                .whisper
                .lock()
                .map_err(|_| AppError::Whisper("whisper 状态锁已被占用".to_string()))?;
            let info = model_info(&target, &model_name);
            *guard = WhisperState::Ready(WhisperRuntime {
                context,
                model_path: target_string,
                model_name,
            });
            Ok(info)
        }
        Err(error) => {
            let mut guard = state
                .whisper
                .lock()
                .map_err(|_| AppError::Whisper("whisper 状态锁已被占用".to_string()))?;
            *guard = WhisperState::Error(error.to_message());
            Err(error)
        }
    }
}

/// 未加载时懒加载默认 base 模型，然后串行执行推理。
fn transcribe_with_samples(
    app: &AppHandle,
    samples: Vec<f32>,
    language: Option<String>,
    simplify: bool,
) -> AppResult<WhisperTranscription> {
    if samples.is_empty() {
        return Err(AppError::Whisper("音频为空，没有可转写的内容".to_string()));
    }
    let state = app.state::<AppState>();
    // 统一锁序：whisper_load -> whisper。加载、卸载、转写和懒加载都先拿 whisper_load，
    // 既保证推理串行，也消除「检查 Ready 后模型被并发卸载」导致转写失败的竞态窗口。
    let _load_guard = state
        .whisper_load
        .lock()
        .map_err(|_| AppError::Whisper("模型加载锁已被占用".to_string()))?;
    let already_ready = {
        let guard = state
            .whisper
            .lock()
            .map_err(|_| AppError::Whisper("whisper 状态锁已被占用".to_string()))?;
        matches!(*guard, WhisperState::Ready(_))
    };
    if !already_ready {
        load_serialized(app, None)?;
    }
    run_inference(app, &state, &samples, language, simplify)
}

/// 持锁执行整段推理（锁覆盖全过程，保证 CPU 推理串行，`get_status` 期间返回 busy）。
/// 分段时通过闭包把每块完成进度 emit 给前端（`app.emit` 为非 await 的入队操作）。
fn run_inference(
    app: &AppHandle,
    state: &AppState,
    samples: &[f32],
    language: Option<String>,
    simplify: bool,
) -> AppResult<WhisperTranscription> {
    let guard = state
        .whisper
        .lock()
        .map_err(|_| AppError::Whisper("whisper 状态锁已被占用".to_string()))?;
    let WhisperState::Ready(runtime) = &*guard else {
        return Err(AppError::Whisper("本地模型未加载或正在加载".to_string()));
    };
    let progress = |chunk: usize, total: usize| {
        let percent = if total > 0 {
            chunk as f64 / total as f64 * 100.0
        } else {
            0.0
        };
        let _ = app.emit(
            "whisper://transcribe-progress",
            TranscribeProgress { chunk, total, percent },
        );
    };
    transcribe_samples(
        &runtime.context,
        samples,
        language.as_deref(),
        &runtime.model_name,
        simplify,
        Some(&progress),
    )
}

/// 构造模型信息（大小读取失败按 0 计，不影响转写）。
fn model_info(path: &PathBuf, name: &str) -> WhisperModelInfo {
    let size_bytes = fs::metadata(path).map(|metadata| metadata.len()).unwrap_or(0);
    WhisperModelInfo {
        name: name.to_string(),
        path: path.to_string_lossy().to_string(),
        size_bytes,
    }
}

/// 可选地把原始 WAV 落盘，便于复现与验收（失败不影响转写）。
fn persist_wav(app: &AppHandle, bytes: &[u8]) {
    let Some(data_dir) = app.path().app_data_dir().ok() else {
        return;
    };
    let audio_dir = data_dir.join("audio");
    if fs::create_dir_all(&audio_dir).is_err() {
        return;
    }
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let _ = fs::write(audio_dir.join(format!("whisper-{timestamp}.wav")), bytes);
}
