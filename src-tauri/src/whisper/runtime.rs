//! whisper 上下文的推理封装：分段调度、参数构造、整段转写与繁→简输出转换。
//!
//! 简体转换只用确定性映射表：实测 `initial_prompt` 会让 whisper 在重复音频/长分片上
//! 回显提示并抑制真实音频（30 s 分片仅出 1 段 vs 无 prompt 的 8 段），故生产路径不设 prompt。

use whisper_rs::{FullParams, SamplingStrategy, WhisperContext};

use crate::commands::{WhisperSegmentPayload, WhisperTranscription};
use crate::error::{AppError, AppResult};
use crate::whisper::audio::WHISPER_SAMPLE_RATE;
use crate::whisper::segment::{concat_text, merge_segments, plan_chunks};
use crate::whisper::simplify::to_simplified;

/// CPU 推理线程数：5 核机器留 1 核给 UI / WebView（实测 4 线程最优）。
pub const DEFAULT_N_THREADS: i32 = 4;

/// 使用已加载的上下文转写 16 kHz/mono f32 样本。
///
/// 音频 ≥60 s 时按 30 s 窗 + 2 s overlap 分段推理并合并全局时间轴；短音频走原单段路径，
/// 保证既有 QA 基线不变。`on_progress` 仅在分段时回调 `(已完成块数, 总块数)`。
pub fn transcribe_samples(
    context: &WhisperContext,
    samples: &[f32],
    language: Option<&str>,
    model_name: &str,
    simplify: bool,
    on_progress: Option<&dyn Fn(usize, usize)>,
) -> AppResult<WhisperTranscription> {
    if samples.is_empty() {
        return Err(AppError::Whisper("音频为空，没有可转写的样本".to_string()));
    }

    let duration_ms = (samples.len() as u64 * 1000) / WHISPER_SAMPLE_RATE as u64;
    let is_chinese = language
        .map(|tag| tag.to_ascii_lowercase().starts_with("zh"))
        .unwrap_or(false);
    let plans = plan_chunks(samples.len(), WHISPER_SAMPLE_RATE);
    if plans.is_empty() {
        return Err(AppError::Whisper("音频样本数非法，无法生成分片".to_string()));
    }

    let total_chunks = plans.len();
    let mut collected: Vec<(u64, Vec<WhisperSegmentPayload>)> = Vec::with_capacity(total_chunks);

    for (index, plan) in plans.iter().enumerate() {
        let chunk_samples = &samples[plan.start_sample..plan.end_sample];
        let segments = transcribe_chunk(context, chunk_samples, language, simplify)?;
        let offset_ms = (plan.start_sample as u64 * 1000) / WHISPER_SAMPLE_RATE as u64;
        collected.push((offset_ms, segments));
        if let Some(callback) = on_progress {
            callback(index + 1, total_chunks);
        }
    }

    let segmented = total_chunks > 1;
    let merged = if segmented {
        merge_segments(collected, duration_ms)
    } else {
        collected.pop().map(|(_, segments)| segments).unwrap_or_default()
    };
    let text = concat_text(&merged);

    Ok(WhisperTranscription {
        text,
        segments: merged,
        language: language.unwrap_or("auto").to_string(),
        duration_ms,
        model: model_name.to_string(),
        simplified: simplify && is_chinese,
        chunk_count: total_chunks as u32,
        segmented,
    })
}

/// 单块推理：构造 params → `state.full()` → 片段时间戳 ×10 → 可选繁→简。
fn transcribe_chunk(
    context: &WhisperContext,
    samples: &[f32],
    language: Option<&str>,
    simplify: bool,
) -> AppResult<Vec<WhisperSegmentPayload>> {
    if samples.is_empty() {
        return Ok(Vec::new());
    }
    let mut state = context
        .create_state()
        .map_err(|error| AppError::Whisper(format!("创建转写状态失败：{}", error)))?;

    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_n_threads(DEFAULT_N_THREADS);
    params.set_language(language);
    params.set_translate(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    // 不设 initial_prompt：实测会抑制真实音频（见模块注释）；同时规避 whisper-rs issue #280 的 CString 泄漏。

    state
        .full(params, samples)
        .map_err(|error| AppError::Whisper(format!("whisper.cpp 推理失败：{}", error)))?;

    let mut segments = Vec::new();
    for segment in state.as_iter() {
        let segment_text = segment
            .to_str_lossy()
            .map_err(|error| AppError::Whisper(format!("片段文本解码失败：{}", error)))?
            .trim()
            .to_string();
        if segment_text.is_empty() {
            continue;
        }
        let segment_text = if simplify {
            to_simplified(&segment_text)
        } else {
            segment_text
        };
        // whisper-rs 0.16 / whisper.cpp 1.8.3 的时间戳单位为百分秒（10 ms）；升级时回归 jfk.wav。
        let start_ms = (segment.start_timestamp().max(0) as u64) * 10;
        let end_ms = (segment.end_timestamp().max(0) as u64) * 10;
        segments.push(WhisperSegmentPayload {
            start_ms,
            end_ms,
            text: segment_text,
        });
    }
    Ok(segments)
}
