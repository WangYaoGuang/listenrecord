# 听记 ListenRecord 源码审计与修复记录

> 审计对象：`listenrecord-app`（Tauri 2.9.5 + React 18 + TypeScript + whisper-rs 0.16.0）
> 参考：`听记ListenRecord-完整验证报告.md`
> 日期：2026-12-16

## 一、P0 / P1 级问题与修复

| # | 位置 | 发现的问题 | 修复 |
| --- | --- | --- | --- |
| 1 | `src/App.tsx`、`src/lib/storage.ts`、`Settings.tsx` | **长记录可能被旧缓存反向覆盖（数据丢失）**：桌面端 `hydrateFromDesktop` 已从 `records.json` 解析出新数据，但 `App` 随后又调用 `getAdapter().loadRecords()` 从 localStorage 读取。记录超过 localStorage 配额时缓存写不进，读回的是旧数据，`hydrated=true` 后首个持久化 effect 会把旧数据写回 `records.json`。 | 直接采用 `hydrateFromDesktop` 返回的已解析数据；缓存回写独立 try/catch，失败不影响文件数据。检测到已有 `records.json`/`settings.json` 时直接沿用文件存储，不再依赖可能写入失败的 localStorage 迁移标记；已迁移后禁用「重新检查数据迁移」按钮并在实现内兜底，避免旧缓存覆盖文件。 |
| 2 | `src/App.tsx` | **桌面初始化异常会导致永不水合**：初始化异步链一旦抛错，`setHydrated(true)` 永不执行，之后所有保存都被门禁跳过。 | 用 `try/catch/finally` 包装，异常时提示用户并继续使用本地缓存，`hydrated` 必定落位。 |
| 3 | `src-tauri/src/commands/storage.rs` | **非原子写入与半迁移**：`write_text_file` / `export_recording` 直接 `fs::write`，崩溃或断电可能留下半截 `records.json`；迁移先 rename records 再 rename settings，第二步失败会留下两个文件不一致，`.part` 也可能残留。 | 统一改为同目录临时文件 + `sync_all` + rename 的原子写；迁移增加互斥锁、第二步失败时回滚 records、失败清理 `.part`。 |
| 4 | `src/components/Recorder.tsx` | **真实录音中注入假转写**：有真实麦克风但 Web Speech 不支持 / 报错 / `start()` 抛错时会调用 `startDemoMode()`，把内置演示句混入真实录音；若本地 whisper 未加载，最终会被保存为 `source: 'live'` 的记录。 | 只有确认没有麦克风时才进入演示模式；有麦克风而预览不可用时只更新来源提示、不写入任何演示句，结束后由本地模型出终稿。 |
| 5 | `src/components/Recorder.tsx`、`src/lib/audio.ts` | **录音状态机竞态**：`starting` 阶段没有独立状态，快速取消/离开/结束与异步 `getUserMedia`、原生采集启动交错，可能泄漏麦克风或 `parec` 子进程；`finishing` 时点「返回」会在卸载后异步 `onFinish` 再写记录；`handleStop` 无重入保护。 | 新增 `starting` 阶段与会话代次 `sessionRef`；取消/卸载时使旧启动失效并回收局部资源；暂停/结束/返回全部做阶段校验；`finishing` 禁用返回且卸载后不再写回结果；增加应用内离开确认与 `beforeunload`。 |
| 6 | `src/components/Recorder.tsx` | **Web Speech 不可用时也会产生假记录**（与 #4 同源）：`recognition.start()` 抛错后进入演示模式并标记「演示预览」，若无本地模型则把演示句存进历史。 | 由 #4 的修复覆盖：真实麦克风只保留真实文本，演示句不再进入真实记录。 |
| 7 | `src/components/Recorder.tsx`、`src-tauri/src/commands/audio.rs`、`commands/whisper.rs` | **系统声音只落盘、不进纪要**：桌面端启用系统声音后，Rust 已采集 WAV 并返回路径，但 `Recorder` 只把路径 toast 出来，转写只用麦克风 PCM；即使本地模型就绪，纪要也完全没有系统声音。暂停时也未暂停原生采集进程，导致系统 WAV 时长与计时/麦克风错位。此外系统 WAV 永不清理。 | 停止后对系统 WAV 调用 `whisper_transcribe_file`，与麦克风片段按时间排序合并，系统声音片段标记为「系统声音」；新增 `pause_system_audio_capture` / `resume_system_audio_capture`（Linux `SIGSTOP`/`SIGCONT`）；系统 WAV 转写成功后由 `removeAfter` 自动删除，失败才保留路径；子进程实现 `Drop` 并在托盘退出前回收。 |
| 8 | `src/lib/audio.ts` | **浏览器端系统声音不进 PCM 终稿与波形**：`ScriptProcessorNode` 和 `AnalyserNode` 只连接了麦克风 `source`，`getDisplayMedia` 的 `displaySource` 只连到 MediaRecorder，导致浏览器端开启系统声音后本地终稿（及波形）只有麦克风。屏幕共享的视频轨也一直保持采集。 | 将 `displaySource` 同时接入 analyser 与 PCM 旁路；只保留音频轨并立即停止视频轨。 |
| 9 | `src/lib/audio.ts` | **MediaRecorder 成为硬前置**：`new MediaRecorder()` 在不支持的环境（如部分 WebKitGTK）抛错会令整个 `start()` 失败，只能进入演示模式，即使 getUserMedia 与 PCM 旁路可用、本地 whisper 本可正常工作。 | `MediaRecorder` 改为可选的回放能力，创建/启动失败只跳过 Blob URL，不影响麦克风、PCM 与本地转写。 |
| 10 | `src-tauri/src/whisper/model.rs`、`commands/whisper.rs` | **下载完整性判断过松**：旧逻辑按 `expected_size * 95 / 100` 接受文件，96% 的截断模型会被当成完整模型加载；并发下载会同时写同一个 `.part`；轮询 curl 出错时未 kill/wait 子进程。 | 改为要求 `actual >= expected_size`（允许上游变大、拒绝截断）；下载命令加互斥锁拒绝重复下载；轮询错误分支 kill+wait。 |
| 11 | `src-tauri/src/commands/whisper.rs` | **模型并发竞态**：`whisper_unload_model` 不获取 `whisper_load` 锁，加载中卸载后加载器又把状态写回 Ready；转写先检查 Ready 再解锁，期间被卸载会在锁内失败而不会重新懒加载。 | 统一锁序 `whisper_load -> whisper`：加载、卸载、转写、懒加载全部先持有 `whisper_load`，消除卸载/加载/转写之间的竞态窗口。 |
| 12 | `src/lib/audio.ts`、`src/components/Recorder.tsx` | **长录音内存占用与无谓重渲染**：PCM 旁路存 Float32 块并在`getWavBytes` 时再复制整段 flat 数组；每 60fps 回调 `setLevel` 重渲染整个 Recorder；停止后创建的 Blob URL 从未释放。 | 采集时就地转 Int16 存储（内存约减半），WAV 阶段按全局索引跨块降采样、不再 flat 复制，编码后清空源分块；Rust 转写成功路径不再长期保留 WAV；音量回调节流到约 20fps；停止/卸载后立即 `releaseAudioUrl()`。 |
| 13 | `src/components/Settings.tsx`、`Recorder.tsx`、`src/lib/ipc.ts` | **设置与行为不一致**：设置页写入的 `desktop.audioSource`（系统声音 + 麦克风）在听记页完全没被读取；Recorder 自己另存一份 `systemAudio` 状态，设置形同虚设。 | Recorder 直接从 `settings.desktop.audioSource` 派生系统声音开关，切换时写回设置；降级只影响运行时状态，不改用户偏好。 |
| 14 | `src/lib/ipc.ts`、`src-tauri/src/commands/storage.rs` | **Markdown 导出两端不一致**：Rust `to_markdown` 与 TS `toMarkdown` 的日期、来源等格式不同；`source: file` 被两端都标成「本机实时听记」。 | 桌面端导出时传递前端渲染好的 `markdown`；来源文案统一为 `sourceLabel()`（演示数据 / 文件导入 / 本机实时听记）。 |
| 15 | 多个用户可见文案 | **虚假能力声明**：界面宣称「说话人分离」「全程本机完成」「用简体提示词引导」「只有文字摘要在启用自定义模型时才发往服务」；但项目实际无说话人分离、Web Speech 预览可能联网、简化只用映射表、自定义模型未接入摘要。 | 修正 Dashboard / Layout / Settings / Recorder / README 文案，如实说明手动说话人标记、预览可能联网、本地模型离线边界与自定义模型仅测试连接。 |
| 16 | `src/components/Settings.tsx` | 测试转写硬编码 `zh`，英文用户选英文 WAV 也会按中文转写。 | 提取 `whisperLanguage()` 与 Recorder 共用。 |
| 17 | `src/lib/utils.ts`、`src-tauri/src/whisper/audio.rs` | `formatTime(NaN)` 会显示 `0NaN`；采样率为 0 的畸形 WAV 被静默当作 16 kHz 解码。 | 非有限秒数归零；WAV 解码拒绝 `sample_rate == 0` 并补单测。 |
| 18 | `src-tauri/tauri.conf.json` | Linux `.deb` `depends: []`，模型下载依赖的 `curl` 与系统声音依赖的 `pactl/parec` 未声明。 | 增加 `depends: ["curl", "pulseaudio-utils"]`。 |

## 二、新增自动化测试

- Rust：`whisper/model.rs` 新增 `truncated_model_is_rejected_even_above_95_percent`；
  `whisper/audio.rs` 新增 `wav_with_zero_sample_rate_is_rejected`；
  `commands/audio.rs` 新增 `finalize_wav_header_writes_pcm_stereo_fields`；
  `commands/storage.rs` 新增 `atomic_write_creates_and_replaces_without_leaving_temp_files`、`atomic_write_creates_missing_parent_directory`。
- 前端：无现成测试框架，未引入新依赖；用临时 Node 脚本对 `RecorderEngine.pcmToWav` 在 48 kHz / 44.1 kHz / 32 kHz 与 16 kHz 恒等路径做了断言（输出长度、WAV 头、采样率、峰值与逐样本一致性均通过）。

## 三、本次验证结果

| 验证 | 结果 |
| --- | --- |
| `tsc -b --force`（TypeScript 5.9.3） | ✅ 0 错误 |
| Vite 生产构建（1964 模块，含任务/日程/速记/精选新页面） | ✅ 成功；本机 WDAC 阻止原生 `rollup.win32-x64-msvc.node`，在临时副本用 `@rollup/wasm-node` 等价替代后 `vite build` 通过（403.75 kB / gzip 133.01 kB） |
| Node PCM 单测（48k/44.1k/32k/16k） | ✅ 全部通过 |
| Rust 语法 / 格式解析（rustfmt `--emit stdout`，9 个改动文件） | ✅ 全部通过 |
| `cargo check --tests`（单独抽取纯 Rust 的 `whisper/audio.rs` 与 `whisper/segment.rs` 做类型检查） | ✅ 通过 |
| 全量 `cargo test --lib` / `cargo check` / 打包 | ⚠️ 未能在本机执行：此 Windows 主机缺少 MSVC 链接器、Windows SDK 与 libclang/CMake，无法满足 whisper-rs 与 Tauri 的完整编译前提；需在已有 Rust/Tauri 依赖的 Linux/CI 环境复跑 |

## 四、仍存在的边界（未在本次改动中承诺解决）

- 无说话人分离（这是产品能力边界，已把误导文案改诚实，仍由用户手动标记）。
- Web Speech 实时预览在 Chrome 可能联网上传音频；可在设置关闭，离线终稿由本地 whisper 生成。
- 系统声音原生采集仅 Linux（PulseAudio/PipeWire monitor）；macOS/Windows 仍会明确降级为仅麦克风。
- 录音仍在内存中保留完整 PCM 后整段转写，超长会议（数小时）仍有数百 MB 级内存占用，可后续做流式分段落盘/转写。
- 模型下载仍依赖系统 `curl`；下载过程中强制退出应用仍可能留下 curl 子进程（系统声音子进程已做 Drop 与退出回收）。
- Web 版仍使用 localStorage（约 5MB）；桌面端缓存回写失败已不会丢文件数据，但超大数据在浏览器端仍需归档/清理。
- 自动更新未启用；macOS/Windows 安装包未签名。

## 五、参考应用对照与本地化功能补齐（听记 v1.5.3）

按用户补充要求，实际启动并操作了 `D:\Program Files\听记\app.exe`（窗口标题「听记 - ListenRecord」，关于页版本 v1.5.3），逐页读取其无障碍树与截图，得到其功能结构：

| 参考应用页面 | 观察到的能力 | 本项目对应实现 |
| --- | --- | --- |
| 首页 | 今日日期、精选 0/8 与管理精选、全部记录、速记、开始记录、麦克风/电脑/会议录音、更多（翻译、上传文件、录音记录） | 保留既有 Hero/统计/最近听记，新增「速记」弹窗与「精选听记」区（最多 8 条，首页展示，详情页可切换） |
| 记录 | 搜索标题/转写、最新优先排序、按全部/麦克风/系统录音/会议录音/标签筛选、上传文件、导入分享 | 现有历史页补齐「速记文本」筛选；速记弹窗支持导入 .txt / .md 文本文件；音频/视频批量上传与分享链接本次不引入 |
| 知识库 | 建议问题、AI 问答、问答历史、登录/点数 | 保留本地关键词+二元分词检索（不登录、不上传），已有示例问题入口 |
| 任务 | 全部/今天/即将到来/已完成；搜索；新建任务（标题、描述、截止日期、高/中/低优先级）；汇总录音待办 | 新增 [Tasks.tsx](../src/components/Tasks.tsx)：汇总所有记录的 todos 与 settings.tasks；筛选、搜索、新建/勾选/删除个人任务；从听记待办打开原记录；新增从文本推断截止日、优先级 |
| 日程 | 年/月/日视图、上/下月/今天、任务·录音·总结标记、5 项统计、选中日详情 | 新增 [Schedule.tsx](../src/components/Schedule.tsx)：月历、上/下月/今天、三类标记、选中日听记与到期任务列表，以及听记总数/待完成任务/本周与今日时长/纪要数量统计 |
| 我的 | 账号、会员、激活码、每日使用热力图、云同步 | 本地优先产品不引入账号/会员/云同步；数据仍只存本机（未复制该类商业/联网功能） |

补齐能力的数据全部沿用现有本地持久化：新增 `AppSettings.tasks`（手工任务）与 `AppSettings.favoriteIds`（精选记录 id，最多 8 条），旧配置自动归一化补空数组；速记/文本导入记录使用 `source: 'note'`，参与历史筛选、知识库检索、Markdown 导出与日程统计。未引入新的后端或网络依赖。

**未照搬的功能与原因**：参考应用的登录/会员/授权码/云同步依赖其商业后端，与本地优先与既有隐私承诺相冲突；在线 AI 问答需登录并按次消耗点数；翻译、分享链接导入、音频/视频批量上传需要额外的在线服务或音频解码链路，本次先保留边界说明。已用 Node 断言验证文本截止日推断（今天/明天/后天/本周五/下周三/下下周三/本周一/下周/月底）、优先级推断，以及 `createTextRecord` 生成 `source: 'note'` 记录的片段/纪要/待办/思维导图全部符合预期。
