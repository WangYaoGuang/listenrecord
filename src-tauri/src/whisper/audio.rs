//! WAV 音频解码与重采样：把任意 PCM WAV 归一为 whisper 要求的 16 kHz 单声道 f32。

use std::io::Cursor;
use std::path::Path;

use hound::{SampleFormat, WavReader};

use crate::error::{AppError, AppResult};

/// whisper 固定采样率（Hz）。
pub const WHISPER_SAMPLE_RATE: u32 = 16000;

/// 读取磁盘 WAV 并归一为 16 kHz 单声道 f32 样本。
pub fn wav_file_to_mono_f32(path: &Path) -> AppResult<Vec<f32>> {
    let bytes = std::fs::read(path).map_err(|error| {
        AppError::Whisper(format!("读取 WAV 文件 {} 失败：{}", path.display(), error))
    })?;
    wav_bytes_to_mono_f32(&bytes)
}

/// 从 WAV 字节流解码 s16/float PCM，合并声道并线性重采样到 16 kHz。
///
/// 前端 PCM 旁路产出的 WAV 已是 16 kHz/mono/s16，此函数对系统声音 WAV
/// （44.1 kHz stereo）与用户选择的样例 WAV 同样适用。
pub fn wav_bytes_to_mono_f32(bytes: &[u8]) -> AppResult<Vec<f32>> {
    let mut reader = WavReader::new(Cursor::new(bytes))
        .map_err(|error| AppError::Whisper(format!("WAV 头解析失败：{}", error)))?;
    let spec = reader.spec();
    if spec.channels == 0 {
        return Err(AppError::Whisper("WAV 声道数非法：0".to_string()));
    }
    if spec.sample_rate == 0 {
        return Err(AppError::Whisper("WAV 采样率非法：0".to_string()));
    }

    // hound 不会自动把 Int 样本转成 Float，必须按文件中的样本格式分别读取。
    let decoded: Result<Vec<f32>, _> = match spec.sample_format {
        SampleFormat::Float => reader.samples::<f32>().collect(),
        // hound 已把 8-bit 无符号字节做 byte-128 转换（0x80 -> 0），不能再减 128。
        SampleFormat::Int if spec.bits_per_sample == 8 => reader
            .samples::<i8>()
            .map(|sample| sample.map(|value| value as f32 / 128.0))
            .collect(),
        SampleFormat::Int if spec.bits_per_sample == 16 => reader
            .samples::<i16>()
            .map(|sample| sample.map(|value| value as f32 / 32768.0))
            .collect(),
        // 24-bit 经 hound 符号扩展后仍是 24 位范围，归一化分母必须是 2^23。
        SampleFormat::Int if spec.bits_per_sample == 24 => reader
            .samples::<i32>()
            .map(|sample| sample.map(|value| value as f32 / 8388608.0))
            .collect(),
        SampleFormat::Int => reader
            .samples::<i32>()
            .map(|sample| sample.map(|value| value as f32 / 2147483648.0))
            .collect(),
    };
    let decoded = decoded.map_err(|error| {
        AppError::Whisper(format!("WAV 样本解码失败：{}", error))
    })?;

    let channels = spec.channels as usize;
    let mono: Vec<f32> = decoded
        .chunks(channels)
        .map(|frame| frame.iter().sum::<f32>() / channels as f32)
        .collect();

    if spec.sample_rate == WHISPER_SAMPLE_RATE {
        Ok(mono)
    } else {
        Ok(resample_linear(&mono, spec.sample_rate, WHISPER_SAMPLE_RATE))
    }
}

/// 线性插值重采样（输入/输出均为单声道 f32）。
///
/// 输出长度按 `len / ratio` 向下取整，与 whisper.cpp 的采样对齐要求一致。
pub fn resample_linear(input: &[f32], from_rate: u32, to_rate: u32) -> Vec<f32> {
    if input.is_empty() || from_rate == 0 || to_rate == 0 || from_rate == to_rate {
        return input.to_vec();
    }
    let ratio = from_rate as f64 / to_rate as f64;
    let output_len = (input.len() as f64 / ratio).floor() as usize;
    (0..output_len)
        .map(|index| {
            let position = index as f64 * ratio;
            let lower = position.floor() as usize;
            let upper = (lower + 1).min(input.len() - 1);
            let fraction = position - lower as f64;
            (input[lower] as f64 * (1.0 - fraction) + input[upper] as f64 * fraction) as f32
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use hound::{SampleFormat, WavSpec, WavWriter};

    /// 用 hound 在内存中生成指定位深的单声道 WAV 字节。
    fn encode_wav<T: hound::Sample + Copy>(samples: &[T], bits: u16, format: SampleFormat) -> Vec<u8> {
        let spec = WavSpec {
            channels: 1,
            sample_rate: WHISPER_SAMPLE_RATE,
            bits_per_sample: bits,
            sample_format: format,
        };
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = WavWriter::new(&mut cursor, spec).expect("创建 WAV writer 失败");
            for &sample in samples {
                writer.write_sample(sample).expect("写入样本失败");
            }
            writer.finalize().expect("finalize 失败");
        }
        cursor.into_inner()
    }

    #[test]
    fn wav_8bit_silence_is_zero() {
        // i8 样本 0 落盘为 0x80；hound 读回仍为 0，解码结果必须是 0.0（QA BUG-QA-01）。
        let bytes = encode_wav(&[0i8, 0, 0, 0], 8, SampleFormat::Int);
        assert_eq!(bytes[44..], [0x80, 0x80, 0x80, 0x80]);
        let samples = wav_bytes_to_mono_f32(&bytes).expect("8-bit WAV 解码失败");
        assert_eq!(samples, vec![0.0; 4]);
    }

    #[test]
    fn wav_16bit_scaling_unchanged() {
        let bytes = encode_wav(&[0i16, i16::MAX, i16::MIN], 16, SampleFormat::Int);
        let samples = wav_bytes_to_mono_f32(&bytes).expect("16-bit WAV 解码失败");
        assert_eq!(samples[0], 0.0);
        assert!((samples[1] - 0.9999695).abs() < 1e-6);
        assert_eq!(samples[2], -1.0);
    }

    #[test]
    fn wav_24bit_scaling_is_full_range() {
        let bytes = encode_wav(&[8_388_607i32, -8_388_608], 24, SampleFormat::Int);
        let samples = wav_bytes_to_mono_f32(&bytes).expect("24-bit WAV 解码失败");
        assert!((samples[0] - 1.0).abs() < 1e-6, "24-bit 满刻度应归一到 1.0");
        assert_eq!(samples[1], -1.0);
    }

    #[test]
    fn wav_with_zero_sample_rate_is_rejected() {
        let spec = WavSpec {
            channels: 1,
            sample_rate: 0,
            bits_per_sample: 16,
            sample_format: SampleFormat::Int,
        };
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = WavWriter::new(&mut cursor, spec).expect("创建 WAV writer 失败");
            writer.write_sample(0i16).expect("写入样本失败");
            let _ = writer.finalize();
        }
        let error = wav_bytes_to_mono_f32(&cursor.into_inner()).expect_err("采样率 0 应报错");
        assert!(error.to_string().contains("采样率非法"));
    }
}
