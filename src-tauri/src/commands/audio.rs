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
                // E0509：AudioCaptureProcess 实现了 Drop，不能整体移出字段；这里克隆路径字符串。
                Ok(capture.output_path.clone())
            } else {
                let _ = fs::remove_file(&capture.output_path);
                Ok(String::new())
            }
        }
        None => Ok(String::new()),
    }
}

/// 暂停系统声音采集：Linux 上向 parec/ffmpeg 发送 SIGSTOP，避免暂停期间继续写入导致时长错位。
#[tauri::command]
pub fn pause_system_audio_capture(app: AppHandle) -> AppResult<()> {
    signal_capture(&app, 19)
}

/// 继续系统声音采集：Linux 上发送 SIGCONT。
#[tauri::command]
pub fn resume_system_audio_capture(app: AppHandle) -> AppResult<()> {
    signal_capture(&app, 18)
}

#[cfg(target_os = "linux")]
fn signal_capture(app: &AppHandle, signal: i32) -> AppResult<()> {
    use std::io;
    // SIGSTOP=19 / SIGCONT=18（Linux 各架构一致）。系统音频采集仅在 Linux 的 pactl/parec/ffmpeg 分支启用。
    extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    let state = app.state::<AppState>();
    let guard = state
        .audio_capture
        .lock()
        .map_err(|_| AppError::Audio("音频采集状态暂时不可用".to_string()))?;
    let Some(capture) = guard.as_ref() else {
        return Ok(());
    };
    let pid = capture.child.id() as i32;
    // SAFETY: pid 来自本项目持有的 Child 句柄；kill 只发送信号，不读写内存。
    let result = unsafe { kill(pid, signal) };
    if result == 0 {
        Ok(())
    } else {
        Err(AppError::Audio(format!(
            "无法暂停/继续系统声音采集进程：{}",
            io::Error::last_os_error()
        )))
    }
}

#[cfg(not(target_os = "linux"))]
fn signal_capture(_app: &AppHandle, _signal: i32) -> AppResult<()> {
    // 非 Linux 平台 start_system_audio_capture 会在没有监听源时直接失败，正常流程不会走到这里。
    Ok(())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finalize_wav_header_writes_pcm_stereo_fields() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "listenrecord-wav-{}-{stamp}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("创建临时目录失败");
        let path = dir.join("system-test.wav");
        {
            let mut file = fs::File::create(&path).expect("创建 WAV 失败");
            file.write_all(&[0u8; 44]).expect("写入占位头失败");
            file.write_all(&[1u8; 8]).expect("写入 PCM 数据失败");
        }
        finalize_wav_header(path.to_str().expect("临时路径必须是 UTF-8"));
        let bytes = fs::read(&path).expect("读取 WAV 失败");
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(bytes[4..8].try_into().unwrap()), 36 + 8);
        assert_eq!(&bytes[8..12], b"WAVE");
        assert_eq!(u16::from_le_bytes(bytes[20..22].try_into().unwrap()), 1);
        assert_eq!(u16::from_le_bytes(bytes[22..24].try_into().unwrap()), 2);
        assert_eq!(u32::from_le_bytes(bytes[24..28].try_into().unwrap()), 44_100);
        assert_eq!(u16::from_le_bytes(bytes[34..36].try_into().unwrap()), 16);
        assert_eq!(&bytes[36..40], b"data");
        assert_eq!(u32::from_le_bytes(bytes[40..44].try_into().unwrap()), 8);
        let _ = fs::remove_dir_all(&dir);
    }
}
