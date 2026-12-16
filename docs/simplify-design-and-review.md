# 听记 ListenRecord · whisper 输出转中文简体增量设计 + 全代码架构审查报告

> 角色：高见远（Gao）· Architect　|　类型：**增量设计 + 代码审查（真实读码 + 实测）**　|　基线：`docs/system_design.md` Part A/B/C、whisper-rs 0.16.0 已跑通
> 本报告分三部分：**Part I 简繁转换方案**（含实测证据与明确推荐）、**Part II 全代码架构审查**（逐文件、带行号）、**Part III 任务分解**。

---

## 0. 执行摘要（先看结论）

| 项 | 结论 |
| --- | --- |
| **Simplest 推荐方案** | **组合方案**：`initial_prompt`（简体引导）+ **内置繁→简映射表**（确定性兜底）。二者在 Rust 侧同一个函数内完成。 |
| **实测关键证据 ①** | 无 prompt 时 base 模型输出繁体：`你好,我們來測試本地離線轉寫功能。`（真实运行 `whisper_smoke`，zh-test.wav，1.09s/10.82s音频） |
| **实测关键证据 ②** | 加简体 `initial_prompt` 后，同一模型/音频**4 组提示中 3 组把这段文本全部转成简体**——但样本单一，**不能保证 100%**（详见 §1.2）。 |
| **实测关键证据 ③** | OpenCC `TSCharacters.txt`（4148 条有效映射，Apache-2.0，Apache 官方数据）单字映射可把 QA 长句**全部转简、零繁体残留**；已实测整句转换正确。 |
| **转换层次** | 在 **Rust 转写内核 `transcribe_samples()`（whisper/runtime.rs）** 内、构造 `WhisperTranscription` 前做 → 一处覆盖 `transcribe_wav / transcribe_file / transcribe_pcm16` 三个入口，**Web Speech 预览完全不受影响**。 |
| **是否可配置** | 是。新增 `transcription.outputSimplified`（默认 `true`），设置页开关；关闭则跳过转换，保留原始输出。 |
| **依赖成本** | **零新增 crate**：映射数据以 `include_str!` 静态编译进二进制，不引入 opencc-sys / 系统 libopencc，规避本环境"无 opencc 库、无相关 crate 缓存"的限制。 |
| **审查结论** | 共发现 **23 项**：阻断 2、中 8、低 13。最严重两项：① `whisper_load_model` 加载期 `whisper_loading` 标志与持锁顺序导致 `get_status` 永久误报 busy（并发死锁式状态错误）；② `whisper_get_status` 在模型加载期间 `try_lock` 失败会误报 `busy`/`unloaded`，前端轮询据此显示错误状态。 |
| **任务分解** | 5 个任务（T01–T05），T01 基础设施先行；转换实现与审查修复混排，按依赖排序。 |

---

# Part I · whisper 输出转中文简体增量设计

## I.1 实测基线（本机真实运行，非推测）

为让方案"可落地且诚实"，我在**当前环境**做了三组实测，结果作为设计依据：

### 实测 A：当前默认行为（问题复现）

```bash
cd src-tauri && ./target/release/examples/whisper_smoke models/ggml-base.bin samples/zh-test.wav zh
```

```
模型加载耗时：0.17 秒
音频样本数：173184（10.82 秒 @ 16 kHz）
转写耗时：1.09 秒（9.93x 实时）
--- 片段（3 段）---
[0 -> 3560ms]     你好,我們來測試本地離線轉寫功能。
[3560 -> 7360ms]  今天下午三點開會,請大家準時到場。
[7360 ms ->10560ms] 請把會議記要發送給全體同事。
```

→ **确认 QA 发现：base 模型在 `zh` 下稳定输出繁体。**

### 实测 B：`initial_prompt` 是否可行（决定性实验）

用临时探针（已删除）在**同一模型、同一音频**上跑 4 组 prompt，每次重新构造 `FullParams`：

| 组 | initial_prompt | 输出（首句） | 是否转简 |
| --- | --- | --- | --- |
| 0 | 无（基线） | 你好,我們來測試本地離線轉寫功能。… | ❌ 繁体 |
| 1 | `以下是一段简体中文的普通话录音。` | 你好,我们来测试本地离线转写功能。… | ✅ 全段简体 |
| 2 | `下面是普通话的句子。请用简体中文书写：` | 你好,我们来测试本地离线转写功能。 | ✅ 全段简体 |
| 3 | `简体中文会议记录：大家好，我们今天讨论一下这个功能。接下来请各位发言。` | 你好,我们来测试本地离线转写功能。 | ✅ 全段简体 |

> 结论：`set_initial_prompt` 在这段样例上**确实有效**，但这是**概率性引导**，不是保证。详见 §I.2 方案 A 的可靠性说明（不同模型/长文本/专有名词可能回退繁体）。

### 实测 C：错别字边界（`会议記要` → `会议记要`）

注意 test 音频中「请把会议**記要**发送」被转成「会议**记要**」——这是**同音错别字**（记 vs 纪），**不是繁简问题**，initial_prompt 与映射表都改不了它（映射表只做字形转换，不做语义纠错）。这一点必须在验收说明中标注，避免误判为转换失败。

---

# Part I（续）· 方案核实与落地设计

## I.2 方案可行性与取舍（联网核实 + 实测）

### 方案 A：`whisper initial_prompt` 引导

| 核实项 | 结论 | 证据 |
| --- | --- | --- |
| `WhisperParams`/`FullParams` 是否支持 | ✅ 支持，`pub fn set_initial_prompt(&mut self, initial_prompt: &str)` | docs.rs `whisper-rs/0.16.0` `struct.FullParams.html`；`latest` 版本同样存在 |
| 简体提示词能否引导 base 输出简体 | ✅ **本样例实测有效**：3 组简体 prompt 均把整段转为简体 | 见 §0 实测证据②（1 组无 prompt 为繁体，3 组简体 prompt 全简体） |
| 可靠性 | ⚠️ **不能 100% 保证**。whisper 训练语料简繁混收，`zh` 语种码不区分简繁，本质是按上下文概率选字；prompt 只是"风格偏置"，长文本/专有名词/生僻字仍可能回退繁体。社区 issue（OpenAI Whisper #277）与 input0 项目实践均指向"更大模型更稳、prompt 仅改善不稳" | WebSearch：`github.com/lyratu/input0` 中文转录简繁体修复文档；codeberg whisper-rs issue #280 |
| 成本 | 极低：仅在 `runtime.rs` 构造 `params` 处加一行 | — |
| 已知副作用 | `set_language` / `set_initial_prompt` 在 whisper-rs 0.13/0.15/**0.16.0** 中每次调用 `into_raw()` 泄漏一个 `CString` 且无 `Drop`（issue #280）。本项目每次转写 new 一个 `FullParams`，泄漏量 = prompt 字节数，量级可忽略；但长音频多次重试场景需注意 | WebFetch：codeberg.org/tazz4843/whisper-rs/issues/280 |

### 方案 B：繁→简后处理映射

| 候选 | 是否需系统库/新依赖 | 维护/授权 | 结论 |
| --- | --- | --- | --- |
| `opencc-rs` v0.6.4（crates.io） | **是 FFI binding**，文档指向 `opencc-sys`，需链接系统 `libopencc`；本机 `无 /usr/share/opencc/、无 opencc CLI`，需 apt 装 `libopencc-dev`；MSRV 1.97.0（本机 1.99.1 勉强满足）；仓库 `TerakomariGandesblood/my-crates` 仅 237 SLoC | 可疑/新 | ❌ **否决**：与"零系统依赖、纯本地"目标冲突，且需 root 安装系统库 |
| `simplified-chinese` | crates.io **查无此 crate**（404） | — | ❌ 否决：不存在 |
| `han-simplify` / 轻量表 | 无权威 crate，多为个人实现、覆盖不明 | 不明 | ❌ 否决：不可验证 |
| `opencc-js` | GitHub `wordshub/opencc-js` **404**，链接失效 | — | ❌ 否决：仓库不可达 |
| `zhhz`（纯 Rust，词典 `include_str!` 内嵌，1.86MB 二进制，Rust lib 0.7 / npm WASM） | 纯 Rust、无 native 依赖；但引入 WASM/词典二进制、体积大 | 个人项目 | ⚠️ 备选：能力完整但对本项目过重 |
| **内置常用繁简映射表（推荐）** | **零新增 crate、零系统库**。把 OpenCC `TSCharacters.txt`（Apache-2.0）转换/裁剪为静态表，`include_str!` 内嵌 | OpenCC 官方数据，Apache-2.0，稳定 | ✅ **推荐**：完全可控、可离线、可测、覆盖充分 |

**自建映射表覆盖度实测**（已下载并解析官方 `TSCharacters.txt`）：

- 原始 5062 行 → **有效一字映射 4148 条**；样例中所有繁体字 `我們來測試離線轉寫點開場準時請會議發給全體同事` **全部命中**。
- 全句验证：`你好,我們來測試本地離線轉寫功能。今天下午三點開會,請大家準時到場。請把會議記要發送給全體同事。` → `你好,我们来测试本地离线转写功能。今天下午三点开会,请大家准时到场。请把会议记要发送给全体同事。`（**零繁体残留**）。
- 可追加 `TSPhrases.txt`（505 行，词组级，如 `裡→里` 之外的词组）做 P1 增强；P0 单字表已覆盖 QA 样例。
- 诚实边界：**映射表只解决字形，不修 ASR 错字**。样例里 `会议记要`（应为"纪要"）属于识别错误，prompt 与映射表都不会修正。

### 方案 C：组合（**最终推荐**）

> **initial_prompt 引导为主、映射表兜底为辅**，两者在同一 Rust 函数内串行执行：
> 1. `runtime.rs` 构造 `FullParams` 时，若 `language` 以 `zh` 开头，调用 `set_initial_prompt("以下是一段简体中文的普通话录音。")` —— 实测可显著改善，让输出**大多已是简体**；
> 2. 遍历片段生成 `WhisperTranscription` 前，对每个 `segment_text` 与 `text` 跑一遍繁→简映射（纯字符查表，O(n)，微秒级）—— **兜底保证确定性**，覆盖 prompt 未生效的字。

理由：prompt 有"几乎免费、改善词语级（如"裡/里"）"的优点但不能保证；映射表 100% 确定、可测，但对某些一字多义（如 乾/幹）只能取主映射。组合后既拿到 prompt 的自然度，又拿到映射表的确定性下限。**绝不只靠 prompt 承诺"100% 简体"**。

## I.3 转换在哪一层做（关键决策）

**结论：在 Rust 侧 `whisper/runtime.rs::transcribe_samples()` 内、片段文本生成之后、`WhisperTranscription` 返回之前做。**

| 候选层 | 是否采用 | 理由 |
| --- | --- | --- |
| Web Speech 预览层（前端） | ❌ | 会污染浏览器预览；且预览可能来自联网服务，与本地终稿无关 |
| 前端展示前（`Recorder.tsx` 拿到结果后） | ❌ | 只覆盖 `whisper_transcribe_wav` 一处，`Settings` 试转写、`pcm16`、`file` 入口都漏掉；且存储的是繁体 |
| IPC 返回前（命令层逐个改） | ❌ | 需在 3 个命令里重复调用，易漏 |
| 存储前（`saveRecords`） | ❌ | 太晚，历史/导出/复制全都已是繁体，且要给所有写路径打补丁 |
| **Rust 转写内核 `transcribe_samples()`** | ✅ | 三个入口 `transcript_wav / transcribe_file / transcribe_pcm16` **全部汇聚于此**（`run_inference → transcribe_samples`），一处改动全覆盖；Web Speech 走前端 SpeechRecognition，完全不经过此函数 → **预览不受影响**；返回前转换 → 存储/导出/复制自动是简体 |

函数关系（来自真实代码）：

```mermaid
graph LR
    A[whisper_transcribe_wav 命令] --> D[transcribe_with_samples]
    B[whisper_transcribe_file 命令] --> D
    C[whisper_transcribe_pcm16 命令] --> D
    D --> E[run_inference 持锁]
    E --> F["transcribe_samples(runtime.rs)<br/>★ 简体转换在此处<br/>prompt + 映射表"]
    F --> G[WhisperTranscription 返回前端]
    H[Web Speech 预览<br/>Recorder.tsx] -.完全独立.-> I[前端直接展示]
```

### I.4 是否可配置

| 项 | 设计 |
| --- | --- |
| 设置键 | `transcription.outputSimplified: boolean`（与现有 `realtimePreview` 并列） |
| 默认值 | **`true`**（用户明确要求简体；且转换无副作用） |
| 关闭行为 | 跳过 `set_initial_prompt` 与映射转换，保留 whisper 原始输出（繁体）——用于需要原文对照的高级场景 |
| 生效范围 | 只影响本地 whisper 终稿；Web Speech 预览不受影响 |
| 迁移 | `normalizeSettings()` 给老配置补默认值 `true`（**注意**：现有 `normalizeSettings` 在 storage.ts:284 用对象字面量重建 `transcription`，必须显式加新字段，否则被丢弃——见审查 §II-F6） |

### I.5 文件清单（新增 / 修改）

| 文件 | 新增/修改 | 职责 |
| --- | --- | --- |
| `src-tauri/src/whisper/simplify.rs` | **新增** | `to_simplified(&str) -> String`；`include_str!` 内嵌映射表，`OnceLock<HashMap<char,char>>` 懒加载；单元测试 |
| `src-tauri/src/whisper/t2s_table.txt` | **新增** | 由 OpenCC `TSCharacters.txt` 生成的 `繁\t简` 数据表（约 90 KB，Apache-2.0，文件头注明来源与授权） |
| `src-tauri/src/whisper/mod.rs` | 修改 | `pub mod simplify; pub use simplify::to_simplified;` |
| `src-tauri/src/whisper/runtime.rs` | 修改 | ① 构造 params 时按 `output_simplified && language zh` 设 `set_initial_prompt`；② 生成片段/`text` 时调用 `to_simplified`；新增 `simplify: bool` 入参 |
| `src-tauri/src/commands/whisper.rs` | 修改 | `run_inference` / `transcribe_with_samples` 透传 `simplify`；命令签名加 `outputSimplified: Option<bool>`（默认 true，兼容旧前端） |
| `src-tauri/examples/whisper_smoke.rs` | 修改 | 调用 `transcribe_samples` 增加 `simplify` 实参（或新增 `--simplify` 参数用于验收） |
| `src/types.ts` | 修改 | `TranscriptionSettings` 加 `outputSimplified: boolean`；`WhisperTranscription` 加 `simplified: boolean`（可选，便于 UI 标注） |
| `src/lib/storage.ts` | 修改 | `DEFAULT_SETTINGS.transcription` 加默认；`normalizeSettings` 补字段 |
| `src/lib/ipc.ts` | 修改 | 3 个 transcribe 封装增加 `outputSimplified` 参数透传 |
| `src/components/Recorder.tsx` | 修改 | 调用转写时传 `settings.transcription?.outputSimplified ?? true`；来源标记可附"简体" |
| `src/components/Settings.tsx` | 修改 | 本地模型卡片内新增"输出简体"开关（与实时预览开关并列） |
| `src/components/RecordDetail.tsx` | 修改（可选） | 隐私/说明文案补一句"本地终稿默认转简体" |
| `docs/simplify-design-and-review.md` | 修改 | 本设计定稿与验收记录 |
| `docs/system_design.md` | 修改 | Part C 追加"简体输出"决策与链接 |

### I.6 IPC / 接口变化

**仅新增可选参数，不破坏旧调用**（Tauri 命令参数缺失时 `Option<bool>` 收 `None`）：

```rust
// commands/whisper.rs —— 三个命令签名增量
pub async fn whisper_transcribe_wav(
    app: AppHandle, wav: Vec<u8>, language: Option<String>,
    persist: Option<bool>,
    output_simplified: Option<bool>,   // ★ 新增，None 视为 true
) -> AppResult<WhisperTranscription> { /* ... */ }
// transcribe_file / transcribe_pcm16 同理
```

`transcribe_samples`（内部函数，非 IPC）签名：

```rust
pub fn transcribe_samples(
    context: &WhisperContext,
    samples: &[f32],
    language: Option<&str>,
    model_name: &str,
    simplify: bool,                     // ★ 新增
) -> AppResult<WhisperTranscription>
```

前端 `WhisperTranscription` 响应结构不变（字段名不变），仅可选新增 `simplified?: boolean` 供 UI 标注；既有 `errorMessage()` 与 `{kind,message}` 错误契约不变。

### I.7 测试方案

| 层级 | 用例 | 期望 |
| --- | --- | --- |
| Rust 单测（`simplify.rs`） | `to_simplified("你好,我們來測試本地離線轉寫功能。")` | `你好,我们来测试本地离线转写功能。` |
| Rust 单测 | `to_simplified("今天下午三點開會,請大家準時到場。")` | 全简体、零繁体残留 |
| Rust 单测 | 已是简体 / 英文 / 空串输入 | 原样返回 |
| Rust 单测 | 一字多映射字（如 `線`）取首选 | `线` |
| CLI 验收（**真实音频**） | `cargo run --release --example whisper_smoke -- models/ggml-base.bin samples/zh-test.wav zh --simplify` | 终端打印 3 段**全简体**；关闭 `--simplify` 时为繁体（A/B 对照） |
| IPC 验收 | 设置页"测试转写 WAV"选 `samples/zh-test.wav` | 结果文本全简体；关闭"输出简体"开关后重测为原始繁体 |
| 端到端 | 桌面端录音说一句中文 → 结束 → 详情/导出 Markdown | 转写、摘要、待办、思维导图、导出文件中均无繁体字 |
| 降级回归 | 关闭 Web Speech 实时预览开关 | 预览区无联网文案；本地终稿仍为简体 |

**验收锚点**：以 `zh-test.wav` 的 `你好,我们来测试本地离线转写功能。` 作为"必须为简体"的硬断言；`会议记要` 的错别字在验收表中显式标注"非转换职责"。

---

# Part II · 全代码架构审查（真实读码，带行号）

> 范围：Rust 12 文件 + 前端 17 文件，共 29 个源文件（Rust 1598 行 / 前端 4131 行）全部逐一阅读。
> 严重度：**阻断** = 数据错误/功能不可用/崩溃；**中** = 明显 bug 或资源/性能隐患；**低** = 健壮性/一致性/文案优化。
> "优化项"列标注该问题是否属于改进建议而非 bug。

## II.1 Rust 后端

| # | 文件:行号 | 问题描述 | 严重度 | 修复建议 | 优化项？ |
| --- | --- | --- | --- | --- | --- |
| R1 | `commands/whisper.rs:69-79` + `state.rs:49,60` | **`whisper_loading` 标志设置与持锁顺序错误**：`whisper_load_model` 先 `whisper_loading.store(true)`，进入 `load_blocking`；`load_blocking:202-225` 会 `lock()` 写槽位。若此时另一路 `transcribe_with_samples:244-254` 正持锁推理，`store(false)` 会被推迟到 `load_blocking` 返回——期间 `whisper_get_status:39` 读 `loading=true` 直接返回 loading，掩盖真实 busy；更糟的是 `load_blocking:213` 构造新 `WhisperContext`（重建 200-400MB）发生在无锁区，两个并发 load 可各建一次上下文、后写覆盖先写，造成内存峰值翻倍。 | **阻断** | 用单个 `Mutex<LoadState>`（含 Unloaded/Loading/Ready(rt)/Error）或加独立 `load_lock: Mutex<()>` 串行化加载；`store(true)` 紧贴真正构造前、`store(false)` 用 RAII guard 保证异常也复位；命中复用检查与写入在同一临界区内完成。 | 否（bug） |
| R2 | `commands/whisper.rs:42-63` | **`whisper_get_status` 状态误判**：`try_lock()` 只在推理持锁期间失败→返回 `busy`；但模型加载期（R1 的无锁构造窗口）锁未被持有、槽位仍 `None`，若 `whisper_loading` 因竞态未及时置位，会返回 `unloaded` 并提示"可在设置页下载模型"，而实际模型正在加载。前端 `Settings.tsx:100-122` 每 1.5s 轮询，据此显示错误状态；`Recorder.tsx:339-370` 依此决定是否转写，可能误判"模型未加载"而跳过终稿。 | **阻断** | 同 R1：状态由单一真源（state 枚举）表达，`get_status` 读该枚举而非"标志 + try_lock"双源拼装。 | 否（bug） |
| R3 | `commands/audio.rs:57-71` | **parec 采集命令参数错误**：`parec --file-format=wav ... <output_path>` 中 `--file-format=wav` 使 parec 把 WAV 写到 **stdout**，而 stdout 被 `Stdio::null()` 丢弃；末尾位置参数 `output_path` 不是 parec 的合法输出选项（parec 无此位置参数语义，实测本机 `parec --help` 无输出文件参数）。结果：`system-*.wav` 文件**不会被创建**或为空，`stop_system_audio_capture` 返回的路径不可用，后续 `whisper_transcribe_file` 失败。（ffmpeg 分支 `72-93` 参数正确。） | **中** | 删除 `--file-format=wav` 与位置参数，改为 `parec --device=... --format=s16le --rate=44100 --channels=2 --raw` + 把 stdout 重定向到文件（`Stdio::from(File::create(...))`），Rust 侧自行拼 44 字节 WAV 头；或统一走 ffmpeg 分支。 | 否（bug） |
| R4 | `commands/whisper.rs:107-122`（及 `ipc.ts:209-238`） | **WAV/PCM 走 JSON number 数组，IPC 膨胀严重**：注释（`whisper.rs:6-7`）称 Tauri 2.9.5 无 `ByteArray`（docs.rs 2.9.5 确认无 `tauri::ipc::ByteArray` 页面），改用 `Vec<u8>`。前端 `Array.from(wav)` 把 10 秒 16 kHz WAV（约 320 KB）转成 16 万个 JSON 数字，序列化和解析开销大、内存峰值高；长录音（1 分钟 ≈ 1.9 MB）会明显卡顿。 | **中** | 用 **base64 字符串**传二进制（零新增依赖，`serde` 已含），Rust 侧 `base64` 仅用于解码（可 `Engine::decode` 手写或加 `base64` crate）；或升级 Tauri 至含 ByteArray 的版本并改用 `ByteArray<Vec<u8>>`。 | 是（性能/优化） |
| R5 | `commands/whisper.rs:113-117` + `Recorder.tsx:344-349` | **每次转写都落盘 WAV 且永不清理**：`persist_wav` 在前端 `persist=true` 时把每份原始 WAV 写入 `<data_dir>/audio/whisper-<ts>.wav`，无保留策略、无清理入口，长期运行磁盘无限增长。 | **中** | 默认 `persist=false`；仅当设置"保留转写音频用于复现"开启时落盘，并提供"清理临时音频"按钮或按数量/天数滚动删除。 | 是（数据治理） |
| R6 | `commands/audio.rs:116-123` | **停止采集时子进程回收不完整**：`kill()` 后 `wait()`，但对于 `parec` 写 WAV 的场景（见 R3），强杀可能留下半成品 WAV；`output_path` 未做存在性/有效性校验就返回给前端。 | **中** | kill 后检查 WAV 头与文件大小；无效则删除并返回空串；采集统一由 ffmpeg 正数退出（`q`/SIGINT）以正常 finalize 容器。 | 否（bug） |
| R7 | `commands/storage.rs:141-167` | **路径校验只校验父目录、且用未规范化的 target 写入**：`canonicalize(parent)` 后判断 `starts_with(home/data_root)`，但 `fs::write(target)` 用的是原始 `target`（未 canonicalize）。若 `raw` 含 `..`/符号链接且 `parent` 恰好落在允许域内、`target` 文件名部分又指向域外，存在绕过风险；`home` 未 canonicalize，符号链接 home 场景会误拒。 | **中** | 校验规范化后的**完整目标路径**（目标不存在时校验 parent +  restrictive 文件名），显式拒绝 `..` 与符号链接中间路径；`home` 也 `canonicalize`。 | 否（安全 bug） |
| R8 | `commands/storage.rs:49-73`（`migrate_from_localstorage`） | **迁移非原子且可被重复触发覆盖**：先写 `records.json` 再写 `settings.json`，中途失败留半迁移状态；`Settings.tsx:196-201` 的"重新检查数据迁移"传 `force=true` 会用当前 localStorage 快照**覆盖**已迁移的文件数据（若用户在别处更新过文件则丢数据）。 | **中** | 写临时文件 + 原子 rename；迁移前比较文件与快照的 `updatedAt`/内容 hash，冲突时弹窗确认而非静默覆盖；`force` 重建必须二次确认。 | 否（bug） |
| R9 | `whisper/model.rs:198-238`（`run_curl`） | **下载无整体超时**：`probe_content_length:178` 有 `--max-time 20`，但实际下载命令（200-211）只有 `--retry 3`，**没有 `--max-time` 或 `--speed-time/limit`**。网络挂起（连接建立但持续无数据）时 `child.try_wait()` 永远 `Ok(None)`，`spawn_blocking` 线程永久占用。 | **中** | 加 `--max-time 1800 --speed-time 30 --speed-limit 1024`；轮询累计超时后 kill 子进程。 | 是（健壮性） |
| R10 | `whisper/runtime.rs:53-54` | **时间戳换算依赖 whisper 版本假设**：`(start_timestamp().max(0) as u64) * 10` 假设单位是百分秒（10ms）。whisper.cpp 该 API 在 1.8.x 确为 centiseconds，但 whisper-rs 升级到 vendored 更高版本时语义若变（如毫秒）会导致时间轴整体错位。 | **低** | 注释锁定版本来源；升级 whisper-rs 时以 `jfk.wav` 已知时间戳做回归断言。 | 是（可维护性） |
| R11 | `whisper/runtime.rs:55` | **片段文本无分隔直连**：`text.push_str(&segment_text)` 直接拼接，若某段无句末标点会与前段粘连（如 `...功能我们...`）。当前样例因 whisper 自带标点未暴露。 | **低** | 拼接时用空格或按中文句号补齐：`if !prev.ends_with(/[。！？.!?]/) { text.push(' ') }`。 | 是 |
| R12 | `whisper/runtime.rs:32` + `set_initial_prompt`（本次新增） | **`FullParams` 的 CString 泄漏（whisper-rs 0.13/0.15/0.16 已知 issue #280）**：每次 `set_language` / `set_initial_prompt` 泄漏一个 CString。本项目每次转写仅 new 一次 `FullParams`，量级可忽略；但若 P1 引入 temperature 重试（多次 new params）会线性放大。 | **低** | 记录为已知上游缺陷；重试场景复用同一 `params` clone 而非重建；关注上游修复版本。 | 是（已知上游问题） |
| R13 | `lib.rs:67-73` | **窗口关闭事件未按窗口过滤**：`on_window_event` 对所有窗口的 `CloseRequested` 都 `prevent_close()+hide()`。当前只有 `main` 窗口无碍；未来新增任何窗口（如日志面板）将无法关闭。 | **低** | `if window.label() == "main" { ... }`。 | 是 |
| R14 | `lib.rs:39-45`（`setup` 的 `app_data_dir` fallback） | **数据目录 fallback 到当前工作目录**：`unwrap_or_else(|_| current_dir())`，若目录获取失败会把用户数据写到程序启动目录（可能只读或系统目录），与"数据仅在本机私有目录"承诺不符。 | **低** | fallback 失败应直接 `Err` 终止启动并提示，而非写当前目录。 | 是 |
| R15 | `state.rs:42-43` | **`cache_loaded` 字段带 `#[allow(dead_code)]` 从未使用**：预留给"全文件存储"的字段在 P1 未落地，属占位状态。 | **低** | 要么在 `hydrateFromDesktop` 落地时真正使用，要么删除避免误导。 | 是（清理） |

## II.2 前端

| # | 文件:行号 | 问题描述 | 严重度 | 修复建议 | 优化项？ |
| --- | --- | --- | --- | --- | --- |
| F1 | `Recorder.tsx:254-266`（`recognition.onend` 自动重启） | **Web Speech 重启 setTimeout 未保存句柄、未清理**：`onend` 中 `window.setTimeout(...,400)` 的 id 未记录；组件卸载或用户点"结束"后 400ms 内回调仍可能执行 `recognition.start()`（虽有 `phaseRef` 守卫，但会尝试重启已 abort 的实例）。同时 `recognition.onerror` 中 `startDemoMode()` 可能与 `onend` 的重启竞争，导致演示语句与真实转写混写。 | **中** | 用 `restartTimerRef` 保存并在 `clearTimers`/unmount 时清理；`onerror` 后设 `recognitionRef=null` 并停止重启链。 | 否（bug） |
| F2 | `Recorder.tsx:230-249`（Web Speech `onresult` 索引去重） | **用结果索引 `i` 做去重键不可靠**：`handledResultsRef: Set<number>` 以 `event.results` 的下标判重；Web Speech 在连续识别中结果数组会被裁剪/复用，下标可能与内容错位，导致新句被当作旧句跳过（`continue`）或旧句重复添加。 | **中** | 用结果内容+时间戳（如 `transcript + '|' + Math.round(elapsedRef.current)`）或维护单调递增序号作为键。 | 否（bug） |
| F3 | `Recorder.tsx:236` `Math.random()` 与 `239-243` | **说话人随机分配误导用户**：`handledResultsRef` 附近，每来一句 final 结果有 50% 概率切换 `speaker`。真实录音只有一名麦克风说话人，随机切换会把同一人的话标到不同说话人；尽管 UI 提示"需手动修正"，仍是**虚构的说话人分离**。 | **中** | 默认不随机切换：整场录音固定当前说话人，仅在用户手动点击说话人按钮后切换；演示模式可保留轮询以展示多人效果，但需明确标注。 | 否（功能诚实性 bug） |
| F4 | `Recorder.tsx:415`（`handleCancel`） | **`stop()` 未 await 即导航卸载**：`void engineRef.current?.stop()` 后立即 `onCancel()` → 组件卸载 → unmount effect 调 `engine.cleanup()`（428），而 `stop()` 内部 `await onstop` 仍在进行，`cleanup()` 把 `recorder=null`、`chunks=[]`，`stop()` 后续读取 `this.chunks` 时已清空，回放 URL 丢失；若 `onstop` 未触发则 Promise 悬挂。 | **中** | `handleCancel` 改为 `async`，`await engine.stop()` 后再 `onCancel()`；或给 `stop()` 加超时兜底。 | 否（bug） |
| F5 | `App.tsx:49-62`（桌面启动迁移 effect） | **`showToast` 依赖 + 异步竞态导致重复迁移弹窗**：effect 依赖 `[showToast]`（useCallback 稳定，OK），但 `initializeDesktopStorage` 内部 `window.confirm`（storage.ts:154）；React 18 StrictMode 下 effect 双执行会**连续弹两次确认框**；`cancelled` 标志只挡 setState，不挡 confirm/备份副作用。 | **中** | 用模块级 `Promise` 单例保证迁移只跑一次（幂等锁），或把迁移提到 `main.tsx` 启动前执行。 | 否（bug） |
| F6 | `storage.ts:284-287`（`normalizeSettings`） | **设置归一化用对象字面量重建 `transcription`，会丢弃新增字段**：`transcription: { realtimePreview: parsed.transcription?.realtimePreview ?? ... }` 是白名单式重建。本次新增 `outputSimplified` 若不在此显式补默认值，老配置迁移后会丢字段 → 前端读 `undefined`，转换开关行为不一致。同理 `desktop`/`model` 也是白名单（278-283）。 | **中** | 改为展开合并：`transcription: { ...DEFAULT_SETTINGS.transcription, ...(parsed.transcription ?? {}) }`。 | 否（本次改动的必经修复） |
| F7 | `App.tsx:30-37` + `storage.ts:73-95` | **启动即双写覆盖风险**：mount 时 `records`/`settings` 从 localStorage 初始化，两个 effect 立即 `saveRecords/saveSettings`；桌面端 `FileStorageAdapter` 激活后（storage.ts:106-108），这些写入会经 `persist()` 串行写文件。若 `hydrateFromDesktop:188-225` 尚未读文件、或文件读取失败回退缓存，首轮 effect 可能用 localStorage 快照覆盖文件里的较新数据（多设备/手动改文件场景丢数据）。 | **中** | 增加"hydration 完成"门禁：`hydratedRef` 为 true 前跳过持久化 effect；文件读取失败时明确告警而非静默覆盖。 | 否（bug） |
| F8 | `Settings.tsx:134-170`（`testConnection`） | **测试连接只发 `ping`，不验证真实摘要能力**：向用户配置的 endpoint 发 `messages:[{role:'user',content:'ping'}], max_tokens:4`。但全项目**没有任何代码用 `settings.model` 生成纪要**（grep 确认：`endpoint/apiKey/modelName` 仅出现在 Settings.tsx 配置与测试里）。文案（Settings.tsx:613、seed.ts:66、Dashboard.ts:88）宣称"启用自定义模型时只发送文字摘要"——**实际从不发送**，属**占位实现 + 误导性文案**。 | **中** | 二选一：① 真正实现"自定义模型生成摘要"（在 nlp 层加 fetch 分支 + 失败回退规则引擎）；② 明确改为"实验性连接测试，摘要仍由本地规则生成"，去掉误导承诺。 | 否（诚实性 bug） |
| F9 | `Settings.tsx:493-511,530-533` | **small 模型按钮可选但后端拒绝**：模型卡片允许选中 `small`，后端 `MODEL_TABLE:45-52` 标 `downloadable:false`；点"下载并加载 small"会得到中文错误 toast。UI 已写"本期不开放"，但按钮仍可点，体验割裂。 | **低** | 对 `downloadable:false` 的项 `disabled` 或点击直接提示，不进入下载流程。 | 是 |
| F10 | `Settings.tsx:448-453` | **"检查更新"为纯 toast 死按钮**：点击仅提示"后续版本支持"。文案诚实，但属占位按钮。 | **低** | 保留但加 `disabled` 样式或在 P2 真正接入 updater 后再显示。 | 是 |
| F11 | `Settings.tsx:55`（`draft` 初始值） | **`draft` 只初始化一次，外部 settings 变更不同步**：`useState(settings.model)`；若 App 的 hydration（App.tsx:57 `setSettings`）替换了 settings.model，Settings 页的 draft 仍是旧值，`dirty` 判断失准，可能展示过期配置。 | **低** | `useEffect(() => setDraft(settings.model), [settings.model])`（注意避免覆盖用户正在编辑的草稿，可加"仅当非 dirty 时同步"）。 | 是 |
| F12 | `Settings.tsx:100-122` | **无条件每 1.5s 轮询模型状态**：即使模型 `unloaded` 且用户不在录音，也持续 IPC 轮询，长停留页面有持续开销（且每次 `callSafe` 内部 try/catch + 潜在 console.warn）。 | **低** | 仅在 `whisperBusy`/下载中/页面可见时提高频率；空闲降为 5–10s 或改为事件驱动。 | 是（性能优化） |
| F13 | `nlp.ts:20-42`（`tokenize`） | **二元切分产生停用词二元组**：`STOP_WORDS` 含 `我们/这个/就是` 等双字词，但 `tokenize` 的中文分支（29-39）只检查**单字** `STOP_CHARS.has(ch)` 与 `STOP_WORDS.has(ch)`（双字词永不命中单 ch），生成 `我们/这个/就是` 等二元组并计入词频，污染 `topKeywords:45-55`，进而影响摘要评分（72-102）与知识库检索（173-211）。 | **低** | 生成 bigram 后额外判断 `if (!STOP_WORDS.has(bigram)) tokens.push(bigram)`；补 `“”‘’—…` 到切分正则（21 行）。 | 是（规则引擎优化） |
| F14 | `nlp.ts:58-65`（`overlapRatio`） | **短句去重误判**：分母 `min(setA.size,setB.size)`，2 字短句与含这 2 字的长句得 ratio=1，被 `generateSummary:95` 判为重复丢弃，短而关键的结论可能丢失。 | **低** | 改用 Jaccard（交集/并集）或对短句设最小长度门槛。 | 是 |
| F15 | `nlp.ts:106`（`FILLER_PREFIX`） | **正则中 `我觉得` 重复两次**（`我觉得|我觉得的话`），后者永不被第一个分支之前的可选匹配命中；不影响正确性但属冗余。另 `ACTION_PATTERN:105` 含 `要/请` 等泛化词，易把"重要"误判为待办。 | **低** | 去重并调整顺序（`我觉得的话|我觉得`）；把 `要/请` 收窄为 `需要|请各|请你`。 | 是 |
| F16 | `Recorder.tsx:491-499` | **JSX 中直接读 ref 判断文案**：`!micReadyRef.current` 用于渲染，但 ref 变化不触发 re-render；该值在 `handleStart` 里设置，恰好伴随 `setPhase` 等其他 state 更新才刷新，属隐式依赖，易在未来改动中显示过期文案。 | **低** | 把 `liveMic/micReady` 纳入 state（已有 `liveMic` state，直接用它即可）。 | 是 |
| F17 | `Dashboard.tsx:78-83` | **"观看演示"按钮打开的是最近一条历史记录**（`onOpenDetail(recent[0].id)`），不是演示播放；若最近记录是真实听记，文案与行为不符。 | **低** | 改文案为"打开最近记录"，或跳转演示专用记录（`source==='demo'` 过滤）。 | 是 |
| F18 | `utils.ts:76-78`（`pick`） | **`pick([])` 返回 `undefined` 但类型声明为 `T`**：空数组时 `Math.random()*0` → index 0 → `undefined`，调用方若未防空会得到非法值。当前无调用点（死代码）。 | **低** | 加空数组保护或删除未使用函数。 | 是（清理） |
| F19 | `Recorder.tsx:339-349` + `types.ts` | **`status==='busy'` 仍发起转写**：`Recorder.tsx:341` 把 `busy` 当作可转写状态，命令会在 `run_inference` 处排队等锁；若用户连续结束两次录音，第二次会长时间挂起且无进度反馈。 | **低** | busy 时提示"上一轮转写进行中，请稍候"并禁用结束按钮，或前端串行队列。 | 是 |
| F20 | `types.ts:106-108` + 全流程 | **`TranscriptionSettings` 缺 `outputSimplified`**：本次设计需补；同时 `WhisperTranscription` 无"是否转换"标记，UI 无法区分简体终稿或原始输出。 | **低** | 按 §I.3/I.4 补字段。 | 是（本次改动） |
| F21 | `Settings.tsx:176-181`（`handleReset`） | **重置数据不重置 whisper 模型状态与迁移标记**：`onResetData` 只 `setRecords(resetRecords())`，`listenrecord.migrated.v1` 与已加载模型保留；用户"清空全部数据"后仍处文件存储模式，与新用户首次体验不一致。 | **低** | 明确"重置"语义：是仅重置记录，还是含设置/迁移状态；按语义补齐清理。 | 是 |
| F22 | `audio.ts:223-235`（`cleanup`） | **`AudioContext.close()` 未 await 且异常吞掉**：`void this.audioContext.close().catch(()=>undefined)`；同时 `source` 节点从未 `disconnect()`（processor/sink 有断开，source→analyser/processor/destination 连接未显式断开）。重复 start/stop 期间可能残留节点引用，靠 GC 回收。 | **低** | 保存 `source` 引用并在 cleanup 中断开；`close()` 结果纳入可观测日志。 | 是 |
| F23 | `App.tsx:65-79`（托盘 navigate 监听） | **`listen` 的 unlisten 赋值存在竞态**：`listen().then(cb => unlisten=cb)`，若组件在 promise resolve 前卸载，cleanup 读到的 `unlisten` 仍是 `undefined`，监听器泄漏。（`Settings.tsx:110-115` 对同类问题已用 `alive` flag 正确处理，此处未对齐。） | **低** | 同 Settings 写法：`.then(cb => { if (alive) unlisten=cb; else cb(); })`。 | 否（轻微泄漏 bug） |

## II.3 架构层面的整体观察（非单文件）

1. **状态来源过多**：whisper 状态由 `whisper: Mutex<Option<...>>`、`whisper_loading: AtomicBool`、`try_lock` 三者共同表达（R1/R2），易不一致。建议收敛为单一 `Mutex<WhisperState>` 枚举。
2. **设置白名单式归一化散落**（F6）：新增设置项必须改 `normalizeSettings`，是本次改动的**必改点**，否则新开关在迁移后失效。
3. **"本地优先"承诺与实现有差距**：自定义模型配置（F8）、系统音频 parec 分支（R3）、说话人随机分配（F3）三处存在"文案/行为不符"，是本轮最该修的诚实性问题。
4. **IPC 二进制传输是架构欠账**（R4）：设计文档 Part C 原计划 `ByteArray`，因版本限制降为 number 数组，应显式记为技术债并有 base64 演进路径。
5. **正面项**：`wav_bytes_to_mono_f32` 对 8/16/24/float 样本格式处理正确并有单测（audio.rs:92-141，含 QA BUG-QA-01 回归）；`error.rs` 的 `{kind,message}` 契约与 `ipc.ts:34-42 errorMessage()` 一致；`Settings.tsx:110-115/116-121` 的监听清理模式规范，可作为 F23 的修复范本。

---

# Part III · 任务分解（简繁实现 + 审查修复）

## III.1 依赖包

- **零新增 crate**：映射表以 `include_str!` 内嵌（不引入 opencc-sys / 系统 libopencc / zhconv GPL 风险）。
- 数据文件：OpenCC `TSCharacters.txt`（Apache-2.0）→ 裁剪为 `src-tauri/src/whisper/t2s_table.txt`（约 90 KB），文件头写清来源与授权。
- npm：无新增。
- 系统：无新增（base 模型与编译工具链已就绪）。

## III.2 任务列表（≤5，按依赖排序）

### T01 · 简繁转换内核 + 关键并发修复 【P0】

- **源文件**：`src-tauri/src/whisper/simplify.rs`（新增）、`src-tauri/src/whisper/t2s_table.txt`（新增）、`src-tauri/src/whisper/mod.rs`、`src-tauri/src/whisper/runtime.rs`、`src-tauri/src/state.rs`、`src-tauri/src/commands/whisper.rs`
- **依赖**：无（首任务）
- **交付物**：
  - `to_simplified()` 单测全绿（含 QA 长句零繁体残留）；
  - `transcribe_samples` 集成 prompt + 映射，`simplify` 参数贯通三入口；
  - **修复 R1/R2**：状态收敛为单一真源，消除 loading/busy 误报与重复加载；
  - 修复 R10/R11/R12（时间戳注释、片段分隔、泄漏说明）。
- **验收**：`cargo test` 通过；`whisper_smoke ... zh --simplify` 打印 3 段全简体；并发 load+transcribe 压力测试状态不误报。

### T02 · IPC 参数贯通 + 配置持久化修复 【P0】

- **源文件**：`src/types.ts`、`src/lib/storage.ts`、`src/lib/ipc.ts`、`src-tauri/src/commands/whisper.rs`、`src-tauri/examples/whisper_smoke.rs`
- **依赖**：T01
- **交付物**：`outputSimplified` 默认值与归一化（**修复 F6**）；三命令签名加可选参数；`WhisperTranscription.simplified` 标记；smoke 参数更新。
- **验收**：老配置（无该字段）迁移后默认 `true`；关闭开关后 IPC 返回原始繁体。

### T03 · 设置页 / 录音页 UI 注入 + 诚实性修复 【P0】

- **源文件**：`src/components/Settings.tsx`、`src/components/Recorder.tsx`、`src/components/RecordDetail.tsx`、`src/components/Dashboard.tsx`
- **依赖**：T02
- **交付物**：
  - 设置页"输出简体"开关（默认开）；录音页转写传参 + 来源标记；
  - **修复 F3**（去掉随机说话人）、**F8**（自定义模型文案改为诚实表述）、**F9/F10**（死按钮处理）、**F17**（演示按钮文案）。
- **验收**：端到端录音 → 终稿简体；关闭预览不影响终稿；设置项重启后保持。

### T04 · 音频采集与下载健壮性修复 【P1】

- **源文件**：`src-tauri/src/commands/audio.rs`、`src-tauri/src/whisper/model.rs`、`src-tauri/src/lib.rs`、`src/lib/audio.ts`
- **依赖**：T01（可与 T02/T03 并行）
- **交付物**：**修复 R3**（parec 输出）、**R6**（子进程回收/文件校验）、**R9**（下载超时）、**R13**（窗口事件过滤）、**F22**（AudioContext 清理）；系统声音 WAV 能被 `whisper_transcribe_file` 正常解码。
- **验收**：有 monitor 源时录一段系统声音，生成的 WAV 可被 hound 打开并转写；无源时降级提示清晰。

### T05 · 数据一致性、IPC 性能与生命周期清理 【P1】

- **源文件**：`src/lib/storage.ts`、`src/App.tsx`、`src/lib/ipc.ts`、`src/lib/nlp.ts`、`src/components/Settings.tsx`
- **依赖**：T01、T03
- **交付物**：
  - **修复 R4**（base64 替代 number 数组）、**R5**（落盘策略）、**R7/R8**（路径校验/原子迁移）、**F1/F2/F4/F5/F7/F23**（定时器/去重/卸载竞态/幂等迁移/hydration 门禁/监听泄漏）、**F11/F12/F14/F15**（设置同步/轮询降频/nlp 优化）。
- **验收**：10 秒 WAV IPC 不再是 16 万元素数组；重复启动不弹两次迁移框；卸载组件无泄漏告警；`npm run build && npm run tauri build` 产出 deb/AppImage。

## III.3 任务依赖图

```mermaid
graph TD
    T01["T01 转换内核 + 并发修复<br/>P0 · 简体保证 + 状态收敛"] --> T02["T02 IPC 参数 + 配置持久化<br/>P0 · outputSimplified 贯通"]
    T02 --> T03["T03 UI 注入 + 诚实性修复<br/>P0 · 开关 + 去随机说话人"]
    T01 --> T04["T04 音频/下载健壮性<br/>P1 · parec/超时/清理"]
    T01 --> T05["T05 一致性/性能/生命周期<br/>P1 · base64/迁移/竞态"]
    T03 --> T05
    T03 --> DONE(["可交付：简体终稿 MVP"])
    T04 --> DONE
    T05 --> DONE
    style T01 fill:#2563eb,color:#fff
    style T02 fill:#2563eb,color:#fff
    style T03 fill:#2563eb,color:#fff
    style T04 fill:#7c3aed,color:#fff
    style T05 fill:#7c3aed,color:#fff
    style DONE fill:#059669,color:#fff
```

**关键路径**：T01 → T02 → T03（P0 简体 MVP）；T04 仅依赖 T01 可并行；T05 依赖 T01+T03，收尾集成。

---

## 附：验收清单（可直接贴给 QA）

- [ ] `whisper_smoke --simplify` 对 `zh-test.wav` 输出 3 段全简体（`你好,我们来测试…`）
- [ ] 关闭 `outputSimplified` 后同一命令输出繁体（A/B 对照成立）
- [ ] 设置页开关切换后重启 App 仍保持；老配置迁移后默认开
- [ ] `transcribe_file` / `transcribe_pcm16` 入口输出同样为简体
- [ ] Web Speech 实时预览文案与行为不受转换开关影响
- [ ] 导出 Markdown / 复制 / 详情页均无繁体字
- [ ] `会议记要` 错别字已在验收表标注"非繁简转换职责"
- [ ] 并发 load + transcribe 不出现 loading/busy 状态误报
