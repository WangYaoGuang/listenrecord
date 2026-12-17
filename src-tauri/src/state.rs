//! 应用全局状态：数据目录、系统音频采集子进程与 whisper 运行时状态机。

use std::path::PathBuf;
use std::process::Child;
use std::sync::Mutex;

use whisper_rs::WhisperContext;

/// 正在运行的系统音频采集进程及其产物路径。
#[derive(Debug)]
pub struct AudioCaptureProcess {
    /// parec / ffmpeg 子进程句柄，停止时终止并回收。
    pub child: Child,
    /// 采集输出的 WAV 绝对路径。
    pub output_path: String,
    /// 实际使用的 PulseAudio/PipeWire 监听源 ID（诊断用，停止时随进程回收）。
    #[allow(dead_code)]
    pub device_id: String,
    /// parec 分支输出裸 PCM，停止时需补 44 字节 WAV 头；ffmpeg 分支自身写出完整 WAV。
    pub needs_wav_header: bool,
}

impl Drop for AudioCaptureProcess {
    fn drop(&mut self) {
        // 托盘退出、命令报错或应用状态被回收时，确保 parec/ffmpeg 子进程不会变成孤儿继续写盘。
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// 已加载的本地 whisper 模型上下文。
///
/// `WhisperContext` 是 `Send` 但非 `Sync`，必须包进 `Mutex` 才能放进全局状态；
/// 推理天然串行，避免多个任务抢 CPU。
#[derive(Debug)]
pub struct WhisperRuntime {
    /// whisper.cpp 上下文（内含 ggml 模型权重，约 200–400 MB）。
    pub context: WhisperContext,
    /// 模型文件绝对路径，便于去重加载与状态展示。
    pub model_path: String,
    /// 模型简称：tiny / base / small / custom。
    pub model_name: String,
}

/// whisper 子系统的**唯一状态真源**（修复审查 R1/R2）。
///
/// `Loading` 在真正构造上下文前写入、构造完成后立即被 `Ready` / `Error` 覆盖；
/// 构造过程不持有 `whisper` 锁，以便 `get_status` 能观察到 `loading` 状态。
#[derive(Debug)]
pub enum WhisperState {
    /// 尚未加载模型。
    Unloaded,
    /// 正在构造 WhisperContext（约 200–400 MB）。
    Loading,
    /// 模型就绪；推理期间该状态仍为 Ready，但 `whisper` 锁被持有 → 对外表现为 busy。
    Ready(WhisperRuntime),
    /// 最近一次加载失败，保存中文错误原因。
    Error(String),
}

impl WhisperState {
    /// 供 `whisper_get_status` 使用的稳定状态标识。
    pub fn label(&self) -> &'static str {
        match self {
            WhisperState::Unloaded => "unloaded",
            WhisperState::Loading => "loading",
            WhisperState::Ready(_) => "ready",
            WhisperState::Error(_) => "error",
        }
    }
}

/// 通过 `app.manage()` 注入的全局状态。
#[derive(Debug)]
pub struct AppState {
    /// 应用私有数据目录（`app_data_dir()` 解析得到）。
    pub data_dir: PathBuf,
    /// 同一时刻只允许一路系统音频采集。
    pub audio_capture: Mutex<Option<AudioCaptureProcess>>,
    /// whisper 唯一状态真源：既是模型槽位，也是加载/就绪/错误状态。
    pub whisper: Mutex<WhisperState>,
    /// 仅用于串行化模型加载，**不是状态源**；避免两个并发 load 各自构造大上下文。
    pub whisper_load: Mutex<()>,
    /// 串行化模型下载，避免两个下载任务同时写同一个 .part 文件。
    pub whisper_download: Mutex<()>,
    /// 串行化桌面数据迁移，避免并发迁移把 records/settings 写成不同批次。
    pub storage_migration: Mutex<()>,
}

impl AppState {
    /// 以应用数据目录构造初始状态。
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            audio_capture: Mutex::new(None),
            whisper: Mutex::new(WhisperState::Unloaded),
            whisper_load: Mutex::new(()),
            whisper_download: Mutex::new(()),
            storage_migration: Mutex::new(()),
        }
    }
}
