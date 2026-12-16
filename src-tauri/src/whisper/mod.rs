//! 本地离线转写内核：WAV 解码、上下文管理和 whisper.cpp CPU 推理。
//!
//! 该模块不依赖 Tauri GUI，普通二进制与 `examples/whisper_smoke.rs` 均可直接调用。

pub mod audio;
pub mod model;
pub mod runtime;
pub mod segment;
pub mod simplify;

pub use audio::{resample_linear, wav_bytes_to_mono_f32, wav_file_to_mono_f32};
pub use model::{default_model_path, infer_model_name, resolve_model, MODEL_TABLE};
pub use runtime::{transcribe_samples, DEFAULT_N_THREADS};
pub use segment::{concat_text, merge_segments, plan_chunks, ChunkPlan};
pub use simplify::to_simplified;
