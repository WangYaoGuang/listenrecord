//! 长音频确定性切片与片段合并：固定 30 s 窗口 + 2 s 重叠，不做 VAD（官方 silero 模型 URL 404）。
//!
//! 分段只做「重叠区同形去重 + 时间单调化」，不做跨块语义去重，避免误删真实重复语句。

use std::collections::HashSet;

use crate::commands::WhisperSegmentPayload;

/// 每块窗口长度（秒），对齐 whisper 上下文窗口。
pub const WINDOW_S: f32 = 30.0;
/// 相邻块重叠（秒），覆盖边界语句。
pub const OVERLAP_S: f32 = 2.0;
/// 短于此时长不切片，保护既有 10.82 s / 3 段 QA 基线。
pub const MIN_SPLIT_S: f32 = 60.0;
/// 重叠去重时进入新窗多久之后才开始接收片段（毫秒）。
pub const OVERLAP_CUTOFF_MS: u64 = 1000;

/// 一个转写分片的样本区间 `[start_sample, end_sample)`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChunkPlan {
    pub start_sample: usize,
    pub end_sample: usize,
}

/// 生成切片计划；短音频（<60 s）只返回一整块。
pub fn plan_chunks(total_samples: usize, sample_rate: u32) -> Vec<ChunkPlan> {
    if sample_rate == 0 || total_samples == 0 {
        return Vec::new();
    }
    if (total_samples as f32 / sample_rate as f32) < MIN_SPLIT_S {
        return vec![ChunkPlan { start_sample: 0, end_sample: total_samples }];
    }
    let window = (WINDOW_S * sample_rate as f32) as usize;
    let step = ((WINDOW_S - OVERLAP_S) * sample_rate as f32) as usize;
    let mut plans = Vec::new();
    let mut start = 0usize;
    while start < total_samples {
        let end = (start + window).min(total_samples);
        plans.push(ChunkPlan { start_sample: start, end_sample: end });
        if end >= total_samples {
            break;
        }
        start += step;
    }
    plans
}

/// 去除标点与空白并转小写，供重叠区同形比较。
pub fn normalize(text: &str) -> String {
    text.chars()
        .filter(|ch| !matches!(ch, '，' | '。' | '！' | '？' | '、' | ',' | '.' | '!' | '?' | ';' | '；' | ':' | '：' | ' ' | '\t' | '\n'))
        .flat_map(char::to_lowercase)
        .collect()
}

/// 两段文本字符集 Jaccard ≥ 0.8 视为同形（容忍量化后个别字差异）。
pub fn is_near_duplicate(current: &str, previous: &str) -> bool {
    if current.is_empty() || previous.is_empty() {
        return false;
    }
    let a: HashSet<char> = current.chars().collect();
    let b: HashSet<char> = previous.chars().collect();
    let intersection = a.intersection(&b).count();
    let union = a.union(&b).count();
    union > 0 && intersection as f64 / union as f64 >= 0.8
}

/// 把各块的「块内相对毫秒片段」映射为全局时间轴并合并。
///
/// `chunks` 每项为 `(块起始毫秒, 块内片段)`，按块顺序传入。
pub fn merge_segments(
    chunks: Vec<(u64, Vec<WhisperSegmentPayload>)>,
    duration_ms: u64,
) -> Vec<WhisperSegmentPayload> {
    let mut merged: Vec<WhisperSegmentPayload> = Vec::new();
    let mut prev_end = 0u64;
    let mut prev_text = String::new();

    for (chunk_index, (offset_ms, segments)) in chunks.into_iter().enumerate() {
        let cutoff = offset_ms + OVERLAP_CUTOFF_MS;
        for segment in segments {
            let global_start = offset_ms.saturating_add(segment.start_ms).min(duration_ms);
            let global_end = offset_ms.saturating_add(segment.end_ms).min(duration_ms);
            if global_end <= global_start || global_end <= prev_end {
                continue; // 已被上一块完全覆盖，避免零长度/时间回退片段
            }
            if chunk_index > 0 && global_end <= cutoff {
                continue; // 重叠区左半：上一块已覆盖
            }
            let normalized = normalize(&segment.text);
            if chunk_index > 0
                && global_start < prev_end
                && is_near_duplicate(&normalized, &prev_text)
            {
                continue; // 重叠区同形重复
            }
            let start = global_start.max(prev_end).min(global_end);
            merged.push(WhisperSegmentPayload {
                start_ms: start,
                end_ms: global_end,
                text: segment.text,
            });
            prev_end = global_end;
            prev_text = normalized;
        }
    }
    merged
}

/// 拼接全文：相邻片段都无句末标点时补一个空格，避免粘连（R11）。
pub fn concat_text(segments: &[WhisperSegmentPayload]) -> String {
    let mut text = String::new();
    for segment in segments {
        if !text.is_empty() {
            let previous = text.chars().last().unwrap_or(' ');
            if !matches!(previous, '。' | '！' | '？' | '；' | '.' | '!' | '?' | ';') {
                text.push(' ');
            }
        }
        text.push_str(&segment.text);
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plan_chunks_short_audio_is_single() {
        // 10.82 s 样例：不分片，保护 QA 基线。
        assert_eq!(
            plan_chunks(173_184, 16_000),
            vec![ChunkPlan { start_sample: 0, end_sample: 173_184 }]
        );
    }

    #[test]
    fn plan_chunks_long_audio_boundaries() {
        let plans = plan_chunks(1_039_104, 16_000);
        assert_eq!(plans.len(), 3);
        assert_eq!(plans[0], ChunkPlan { start_sample: 0, end_sample: 480_000 });
        assert_eq!(plans[1], ChunkPlan { start_sample: 448_000, end_sample: 928_000 });
        assert_eq!(plans[2], ChunkPlan { start_sample: 896_000, end_sample: 1_039_104 });
    }

    #[test]
    fn plan_chunks_five_minutes() {
        assert_eq!(plan_chunks(5_195_520, 16_000).len(), 12);
    }

    #[test]
    fn merge_drops_overlap_duplicate_and_keeps_monotonic_time() {
        let chunks = vec![
            (0u64, vec![
                WhisperSegmentPayload { start_ms: 0, end_ms: 2000, text: "你好".into() },
                WhisperSegmentPayload { start_ms: 2000, end_ms: 4000, text: "第一句".into() },
                WhisperSegmentPayload { start_ms: 28_000, end_ms: 30_000, text: "重叠句".into() },
            ]),
            (28_000u64, vec![
                WhisperSegmentPayload { start_ms: 0, end_ms: 2000, text: "重叠句".into() },
                WhisperSegmentPayload { start_ms: 2000, end_ms: 4000, text: "新的一句".into() },
            ]),
        ];
        let merged = merge_segments(chunks, 32_000);
        let texts: Vec<&str> = merged.iter().map(|s| s.text.as_str()).collect();
        assert_eq!(texts, vec!["你好", "第一句", "重叠句", "新的一句"]);
        for pair in merged.windows(2) {
            assert!(pair[1].start_ms >= pair[0].start_ms);
            assert!(pair[1].start_ms >= pair[0].end_ms.saturating_sub(1));
        }
        assert_eq!(merged[3].start_ms, 30_000);
    }

    #[test]
    fn near_duplicate_tolerates_punctuation_and_case() {
        assert!(is_near_duplicate(&normalize("你好，世界！"), &normalize("你好世界。")));
        assert!(!is_near_duplicate(&normalize("完全无关的内容"), &normalize("你好世界")));
    }

    #[test]
    fn concat_text_avoids_gluing() {
        let segments = vec![
            WhisperSegmentPayload { start_ms: 0, end_ms: 1000, text: "没有标点".into() },
            WhisperSegmentPayload { start_ms: 1000, end_ms: 2000, text: "下一句".into() },
        ];
        assert_eq!(concat_text(&segments), "没有标点 下一句");
    }
}
