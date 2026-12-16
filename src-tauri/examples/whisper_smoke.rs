//! 最小 whisper 推理冒烟测试：不依赖 GUI，直接加载模型与 WAV 并打印真实转写结果。
//!
//! 用法：
//!   cargo run --release --example whisper_smoke -- <model.bin> <audio.wav> [language] [--no-simplify]
//! 示例：
//!   cargo run --release --example whisper_smoke -- models/ggml-base.bin samples/zh-test.wav zh
//!   cargo run --release --example whisper_smoke -- models/ggml-base.bin samples/zh-test.wav zh --no-simplify
//! 默认开启繁→简转换（与 App 默认一致）；`--no-simplify` 用于 A/B 对照输出原始繁体。

use std::env;
use std::path::Path;
use std::time::Instant;

use listenrecord_app_lib::whisper::audio::wav_file_to_mono_f32;
use listenrecord_app_lib::whisper::runtime::transcribe_samples;
use whisper_rs::{WhisperContext, WhisperContextParameters};

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 3 {
        eprintln!("用法：cargo run --release --example whisper_smoke -- <model.bin> <audio.wav> [language] [--no-simplify]");
        std::process::exit(2);
    }

    let model_path = Path::new(&args[1]);
    let wav_path = Path::new(&args[2]);
    let simplify = !args.iter().any(|arg| arg == "--no-simplify");
    let language = args
        .get(3)
        .map(String::as_str)
        .filter(|value| !value.starts_with("--"));

    println!("=== whisper-rs 本地离线转写冒烟测试 ===");
    println!("whisper.cpp 版本：{}", whisper_rs::WHISPER_CPP_VERSION);
    println!("模型：{}", model_path.display());
    println!("音频：{}", wav_path.display());
    println!("简体转换：{}", if simplify { "开启" } else { "关闭（原始输出）" });

    let load_started = Instant::now();
    let context = WhisperContext::new_with_params(model_path, WhisperContextParameters::default())
        .expect("加载 ggml 模型失败");
    println!("模型加载耗时：{:.2} 秒", load_started.elapsed().as_secs_f64());

    let samples = wav_file_to_mono_f32(wav_path).expect("WAV 解码失败");
    println!(
        "音频样本数：{}（{:.2} 秒 @ 16 kHz）",
        samples.len(),
        samples.len() as f64 / 16000.0
    );

    let transcribe_started = Instant::now();
    let result = transcribe_samples(&context, &samples, language, "smoke", simplify, None)
        .expect("转写失败");
    let elapsed = transcribe_started.elapsed();
    println!("转写耗时：{:.2} 秒（{:.2}x 实时）", elapsed.as_secs_f64(),
        result.duration_ms as f64 / 1000.0 / elapsed.as_secs_f64().max(0.001));
    println!("检测/指定语言：{}", result.language);
    println!(
        "分段转写：{}（{} 块）",
        if result.segmented { "是" } else { "否" },
        result.chunk_count
    );
    println!("--- 片段（{} 段）---", result.segments.len());
    for segment in &result.segments {
        println!(
            "[{:>6} ms -> {:>6} ms] {}",
            segment.start_ms, segment.end_ms, segment.text
        );
    }
    println!("--- 全文 ---");
    println!("{}", result.text);
}
