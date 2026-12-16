//! whisper 中文输出的繁体→简体字形转换。
//!
//! 数据来自 OpenCC `TSCharacters.txt`（Apache-2.0），取每个繁体字的第一候选简体字，
//! 以 `include_str!` 静态内嵌，零新增 crate、零系统依赖。
//! 注意：本模块只做**字形**转换，不做语义纠错；ASR 同音错字（如「会议记要」应为「纪要」）不在职责范围内。

use std::collections::HashMap;
use std::sync::OnceLock;

/// 4148 条单字映射，首次调用时懒加载一次。
static T2S_MAP: OnceLock<HashMap<char, char>> = OnceLock::new();

/// 返回全局繁→简映射表。
fn table() -> &'static HashMap<char, char> {
    T2S_MAP.get_or_init(|| {
        let mut map = HashMap::with_capacity(4148);
        for line in include_str!("t2s_table.txt").lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let mut columns = line.split('\t');
            let (Some(key), Some(value)) = (columns.next(), columns.next()) else {
                continue;
            };
            let (key, value) = (key.trim(), value.trim());
            if let (Some(key_char), Some(value_char)) =
                (key.chars().next(), value.chars().next())
            {
                if key.chars().count() == 1 && value.chars().count() == 1 {
                    map.insert(key_char, value_char);
                }
            }
        }
        map
    })
}

/// 把输入文本中的繁体字按映射表转为简体；未命中的字符（含英文、标点、简体字）原样保留。
pub fn to_simplified(input: &str) -> String {
    let map = table();
    input.chars().map(|ch| *map.get(&ch).unwrap_or(&ch)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_qa_sentence_without_traditional_leftover() {
        let input = "你好,我們來測試本地離線轉寫功能。今天下午三點開會,請大家準時到場。請把會議記要發送給全體同事。";
        let expected = "你好,我们来测试本地离线转写功能。今天下午三点开会,请大家准时到场。请把会议记要发送给全体同事。";
        assert_eq!(to_simplified(input), expected);
    }

    #[test]
    fn converts_single_sentence() {
        assert_eq!(
            to_simplified("你好,我們來測試本地離線轉寫功能。"),
            "你好,我们来测试本地离线转写功能。"
        );
    }

    #[test]
    fn leaves_simplified_english_and_empty_unchanged() {
        assert_eq!(to_simplified("你好，我们来测试。"), "你好，我们来测试。");
        assert_eq!(to_simplified("hello world 123!"), "hello world 123!");
        assert_eq!(to_simplified(""), "");
    }

    #[test]
    fn uses_first_candidate_for_ambiguous_character() {
        // 「線」在映射表中首选「线」。
        assert_eq!(to_simplified("線"), "线");
    }

    #[test]
    fn asr_typo_is_not_corrected() {
        // 字形转换不修同音错别字，「记要」保持原样（应为「纪要」）。
        assert_eq!(to_simplified("請把會議記要發送"), "请把会议记要发送");
    }
}
