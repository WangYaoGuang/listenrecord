//! 系统音频桌面适配（P1）：Linux 通过 PulseAudio/PipeWire 的 monitor 源采集系统声音。
//!
//! 设计取舍：不引入 cpal/rodio（其 ALSA 后端无法可靠枚举 PipeWire monitor 源），
//! 沿用架构文档 §2.1 认可的 `parec` / `ffmpeg -f pulse` 子进程路径：
//! - `pactl list short sources` 探测监听源，无源时返回空列表 → 前端明确降级仅麦克风；
//! - 有源时把系统声音单独录成 WAV 到应用数据目录，前端麦克风链路保持不变；
//! - macOS/Windows 本期不虚构能力，命令返回空列表并在 UI 明示边界。

use super::AudioDevice;
use crate::error::{AppError, AppResult};
use crate::state::{AppState, AudioCaptureProcess};
use std::fs;
use std::io::{Seek, SeekFrom, Write};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

/// 命令 6：列出系统音频源。monitor/loopback 源会被标记为 `is_monitor: true`。
#[tauri::command]
pub fn list_audio_devices() -> AppResult<Vec<AudioDevice>> {
    Ok(pactl_sources())
}

/// 命令 7：开始采集系统声音到应用数据目录的 WAV 文件。
/// `device_id` 为空时自动选择第一个 monitor 源；找不到则明确报错，由前端降级仅麦克风。
#[tauri::command]
pub fn start_system_audio_capture(device_id: Option<String>, app: AppHandle) -> AppResult<()> {
    let device = match device_id {
        Some(id) if !id.trim().is_empty() => id.trim().to_string(),
        _ => pactl_sources()
            .into_iter()
            .find(|device| device.is_monitor)
            .map(|device| device.id)
            .ok_or_else(|| {
                AppError::Audio(
                    "未检测到系统声音监听源（PulseAudio/PipeWire monitor），已降级为仅麦克风模式".to_string(),
                )
            })?,
    };

    let state = app.state::<AppState>();
    let mut guard = state
        .audio_capture
        .lock()
        .map_err(|_| AppError::Audio("音频采集状态暂时不可用".to_string()))?;
    if guard.is_some() {
        return Err(AppError::Audio("系统声音采集已经在运行中".to_string()));
    }

    let audio_dir = state.data_dir.join("audio");
    fs::create_dir_all(&audio_dir)?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let output_path = audio_dir.join(format!("system-{stamp}.wav"));

    let mut needs_wav_header = false;
    let child = if tool_available("parec") {
        // R3：parec 没有 `--file-format=wav` 的输出文件语义；改为裸 s16le 写 stdout 重定向到文件，
        // 先预留 44 字节 WAV 头，停止时按实际数据长度 finalize。
        let mut file = fs::File::create(&output_path)?;
        file.write_all(&[0u8; 44])?;
        needs_wav_header = true;
        Command::new("parec")
            .args([
                "--device",
                device.as_str(),
                "--format=s16le",
                "--rate=44100",
                "--channels=2",
                "--raw",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::from(file))
            .stderr(Stdio::null())
            .spawn()?
    } else if tool_available("ffmpeg") {
        Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "pulse",
                "-i",
                device.as_str(),
                "-ac",
                "2",
                "-ar",
                "44100",
                "-c:a",
                "pcm_s16le",
            ])
            .arg(&output_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?
    } else {
        return Err(AppError::Audio(
            "本机缺少 parec（pulseaudio-utils）或 ffmpeg，无法采集系统声音；请使用仅麦克风模式".to_string(),
        ));
    };

    *guard = Some(AudioCaptureProcess {
        child,
        output_path: output_path.to_string_lossy().to_string(),
        device_id: device,
        needs_wav_header,
    });
    Ok(())
}

/// 命令 8：停止系统声音采集，返回 WAV 路径；未开启时返回空字符串。
#[tauri::command]
pub fn stop_system_audio_capture(app: AppHandle) -> AppResult<String> {
    let state = app.state::<AppState>();
    let mut guard = state
        .audio_capture
        .lock()
        .map_err(|_| AppError::Audio("音频采集状态暂时不可用".to_string()))?;
    match guard.take() {
        Some(mut capture) => {
            let _ = capture.child.kill();
            let _ = capture.child.wait();
            if capture.needs_wav_header {
                finalize_wav_header(&capture.output_path);
            }
            // R6：无效文件不返回给前端，避免后续 transcribe_file 报莫名错误。
            let valid = fs::metadata(&capture.output_path)
                .map(|meta| meta.len() > 44)
                .unwrap_or(false);
            if valid {
                Ok(capture.output_path)
            } else {
                let _ = fs::remove_file(&capture.output_path);
                Ok(String::new())
            }
        }
        None => Ok(String::new()),
    }
}

/// 为 parec 裸 PCM 文件补写 44 字节标准 WAV 头（44.1 kHz / stereo / s16le）。
fn finalize_wav_header(path: &str) {
    let Ok(mut file) = fs::OpenOptions::new().read(true).write(true).open(path) else {
        return;
    };
    let Ok(len) = file.metadata().map(|meta| meta.len()) else {
        return;
    };
    let data_len = len.saturating_sub(44) as u32;
    if data_len == 0 {
        return;
    }
    let mut header = Vec::with_capacity(44);
    header.extend_from_slice(b"RIFF");
    header.extend_from_slice(&(36u32.wrapping_add(data_len)).to_le_bytes());
    header.extend_from_slice(b"WAVE");
    header.extend_from_slice(b"fmt ");
    header.extend_from_slice(&16u32.to_le_bytes());
    header.extend_from_slice(&1u16.to_le_bytes()); // PCM
    header.extend_from_slice(&2u16.to_le_bytes()); // stereo
    header.extend_from_slice(&44_100u32.to_le_bytes());
    header.extend_from_slice(&(44_100u32 * 4).to_le_bytes()); // byte rate
    header.extend_from_slice(&4u16.to_le_bytes()); // block align
    header.extend_from_slice(&16u16.to_le_bytes());
    header.extend_from_slice(b"data");
    header.extend_from_slice(&data_len.to_le_bytes());
    if file.seek(SeekFrom::Start(0)).is_ok() {
        let _ = file.write_all(&header);
    }
}

/// 调用 `pactl list short sources` 解析音频源；pactl 不存在时返回空列表（诚实降级）。
fn pactl_sources() -> Vec<AudioDevice> {
    let output = match Command::new("pactl")
        .args(["list", "short", "sources"])
        .output()
    {
        Ok(output) if output.status.success() => output,
        _ => return Vec::new(),
    };
    let text = String::from_utf8_lossy(&output.stdout);
    let mut devices: Vec<AudioDevice> = Vec::new();
    for line in text.lines() {
        let columns: Vec<&str> = line.split('\t').collect();
        if columns.len() < 2 {
            continue;
        }
        let id = columns[1].trim().to_string();
        if id.is_empty() {
            continue;
        }
        let driver = columns.get(2).copied().unwrap_or("");
        let is_monitor = id.contains("monitor") || driver.contains("loopback");
        devices.push(AudioDevice {
            name: id.clone(),
            id,
            is_monitor,
        });
    }
    devices
}

/// 探测命令是否可用（执行 --version，成功即视为可用）。
fn tool_available(tool: &str) -> bool {
    Command::new(tool)
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}
