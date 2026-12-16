# 听记 ListenRecord

> 边听，边记。让每一段声音，都留下可以行动的答案。

本地优先的听记工具：实时转写、说话人标记、AI 分段小结、会议纪要、待办清单、任务中心、日程月历、精选听记、速记/文本导入、知识库问答、思维导图，默认无需后端。现同时提供 **Web 版** 与 **Tauri 2 桌面版**；桌面版已接入 **whisper-rs 本地离线转写**，录音结束后自动输出纯本机终稿。

## 一、快速开始

### Web 版（浏览器）

```bash
cd /workspace/listenrecord-app
npm install
npm run dev
```

浏览器打开 http://localhost:5173 。Web 版行为与桌面化之前完全一致，所有原生能力会自动静默降级。

生产构建：`npm run build` → `npm run preview`。

### 桌面版开发模式（tauri dev）

前提：已安装 [Tauri 2 Linux 系统依赖](#42-linux-系统依赖)。

```bash
npm install
npm run tauri dev        # 等价于 npx tauri dev
```

`tauri dev` 会先执行 `npm run dev` 启动 Vite，再打开原生窗口；Rust 编译日志与前端热更新同时可见。

## 二、桌面端安装

### 2.1 Linux（本机已验证）

构建产物位于：

- `src-tauri/target/release/bundle/deb/ListenRecord_1.0.0_amd64.deb`
- `src-tauri/target/release/bundle/appimage/ListenRecord_1.0.0_amd64.AppImage`

安装 `.deb`（Debian / Ubuntu）：

```bash
sudo apt install ./src-tauri/target/release/bundle/deb/ListenRecord_1.0.0_amd64.deb
# 卸载：sudo apt remove listen-record
```

运行 `.AppImage`（无需安装，跨发行版）：

```bash
chmod +x src-tauri/target/release/bundle/appimage/ListenRecord_1.0.0_amd64.AppImage
src-tauri/target/release/bundle/appimage/ListenRecord_1.0.0_amd64.AppImage --no-sandbox
```

> AppImage 在部分无 FUSE 的容器中需要 `--appimage-extract-and-run` 或 `--no-sandbox`；桌面环境直接双击即可。

### 2.2 各平台构建方法

| 平台 | 前置条件 | 构建命令 | 产物 |
| --- | --- | --- | --- |
| Linux | `libwebkit2gtk-4.1-dev` 等（见下） | `npm run tauri:build:linux` | `.deb` + `.AppImage` |
| macOS | Xcode Command Line Tools、`.icns`（已随仓库生成） | `npm run tauri build -- --bundles dmg` | `.dmg` / `.app` |
| Windows | MSVC Build Tools、WebView2、`.ico`（已生成） | `npm run tauri build -- --bundles nsis` | `.msi` / NSIS 安装包 |

> 本机仅实际构建并验证了 Linux 产物；macOS / Windows 配置与图标已一次性写全，需在对应操作系统执行构建。CI 可用 `tauri-action` 三平台并行产出。

### 2.3 Linux 系统依赖

```bash
sudo apt update
sudo apt install -y \
  libwebkit2gtk-4.1-dev \
  build-essential \
  pkg-config \
  curl wget file \
  libxdo-dev \
  libssl-dev \
  libayatana-appindicator3-dev \
  librsvg2-dev \
  patchelf \
  libgtk-3-dev
```

注意：Tauri 2 使用 **webkit2gtk-4.1**（Tauri 1 才用 4.0），不要安装 `libwebkit2gtk-4.0-dev`。

可选（系统声音采集）：

```bash
sudo apt install -y pulseaudio-utils   # 提供 pactl / parec
# 或使用 ffmpeg：sudo apt install -y ffmpeg
```

## 三、桌面能力清单

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 单实例 | ✅ | 重复启动只聚焦已有窗口 |
| 系统托盘 | ✅ | 左键显示/隐藏；菜单含显示/隐藏、打开听记、退出 |
| 关闭最小化到托盘 | ✅ | 关闭按钮隐藏窗口，托盘菜单「退出听记」真正退出 |
| 开机自启 | ✅ | 设置页开关，`tauri-plugin-autostart` |
| 应用图标 / 标题栏 | ✅ | 多平台图标已生成；原生标题栏，最小窗口 960×640 |
| 文件导出 | ✅ | 系统保存对话框 + Rust 写文件，Markdown / JSON |
| 数据迁移 | ✅ | 首次启动弹窗确认 + 先备份 JSON，确认后写入 `records.json` / `settings.json`；可退回兼容模式 |
| 本地文件双写 | ✅ | 迁移后 localStorage 作即时缓存，文件为主存储 |
| 系统声音采集 | ⚠️ 条件可用 | Linux 检测到 PulseAudio/PipeWire `*.monitor` 源才启用（parec/ffmpeg 录 WAV）；结束后与麦克风转写结果按时间合并，暂停时同步暂停采集进程；无源时明确降级仅麦克风 |
| Web Speech 转写 | ⚠️ 平台受限 | Chrome 支持最好但可能上云；预览不可用时不会伪造文字，有真实麦克风时保留录音并走本地转写；无麦克风才进入演示模式 |
| 离线 whisper-rs 本地模型 | ✅ 已接入 | 设置页一键下载/手动指定 `.bin`；录音结束整段转写覆盖终稿（麦克风 + 系统声音），不依赖 MediaRecorder；仅 Linux 验证 |
| 自动更新 | 🚧 未启用 | 依赖已预留、设置页有入口；不启用、不联网检查（需签名密钥与更新服务器） |

## 四、IPC 命令（既有 9 个 + 系统声音暂停/继续 2 个 + whisper 7 个）

所有命令统一 `Result<T, AppError>`，前端 `src/lib/ipc.ts` 的 `call<T>()` 统一转中文提示；浏览器环境静默降级。

| # | 命令 | 参数 | 返回 | 用途 |
| --- | --- | --- | --- | --- |
| 1 | `app_version` | — | `String` | 设置页版本展示 |
| 2 | `get_app_data_dir` | — | `String` | 数据目录展示 / 文件适配器 |
| 3 | `write_text_file` | `path`, `content` | `void` | 备份 / 双写 / 导出 |
| 4 | `read_text_file` | `path` | `String` | 从文件恢复记录与设置 |
| 5 | `export_recording` | `record`, `targetPath`, `format`, `markdown?` | `String` | 导出单条纪要（Markdown/JSON）；Markdown 可传前端预渲染文本保证格式一致 |
| 6 | `list_audio_devices` | — | `AudioDevice[]` | 探测 monitor/loopback 源 |
| 7 | `start_system_audio_capture` | `deviceId` | `void` | 开始原生系统声音采集 |
| 8 | `stop_system_audio_capture` | — | `String` | 停止并返回 WAV 路径 |
| 8a | `pause_system_audio_capture` | — | `void` | 暂停原生系统声音采集（Linux SIGSTOP） |
| 8b | `resume_system_audio_capture` | — | `void` | 继续原生系统声音采集（Linux SIGCONT） |
| 9 | `migrate_from_localstorage` | `payload` | `void` | 一次性数据迁移（UTF-8 + 2 空格缩进） |

路径安全：用户可写路径经 Rust 前缀校验，仅允许应用数据目录或用户主目录；文件路径来自系统对话框。

### 4.1 whisper 本地转写命令（桌面端新增）

| 命令 | 参数 | 返回 | 说明 |
| --- | --- | --- | --- |
| `whisper_get_status` | — | `WhisperModelStatus` | `unloaded/loading/ready/busy/error`，`try_lock` 零等待 |
| `whisper_load_model` | `path: string \| null` | `WhisperModelInfo` | `null` = `<data_dir>/models/ggml-base.bin`；同路径复用上下文；`spawn_blocking` |
| `whisper_unload_model` | — | `void` | 释放约 200–400 MB 内存 |
| `whisper_download_model` | `model: "tiny" \| "base" \| "small-q8_0" \| "small-q5_1"` | `WhisperModelInfo` | curl 子进程下载 + `whisper://download-progress` 事件；失败提示 hf-mirror/手动路径 |
| `whisper_transcribe_wav` | `wav: string`(base64), `language`, `persist` | `WhisperTranscription` | 接收前端 PCM 旁路编码的 16 kHz/mono/s16 WAV |
| `whisper_transcribe_file` | `path`, `language`, `outputSimplified?`, `removeAfter?` | `WhisperTranscription` | 转写磁盘 WAV（样例/系统声音）；系统声音转写成功后自动清理临时 WAV |
| `whisper_transcribe_pcm16` | `pcm: string`(base64), `sampleRate`, `language` | `WhisperTranscription` | 内存 PCM16 直传（little-endian s16，P1 能力已实现） |

> 注：项目锁定的 Tauri 2.9.5 尚未提供 `tauri::ipc::ByteArray`，WAV / PCM 入参改走 **base64 字符串**：`ipc.ts::bytesToBase64()` 按 0x8000 分块用 `btoa` 编码，Rust 侧 `base64::STANDARD` 解码。实测 10 s WAV 序列化字符数从 1,142,501（number 数组，13 ms）降到 426,668（base64，1 ms），**2.68× 更小、约 13× 更快**；这是长音频分段能真正可用的前提。

### 4.2 模型下载、切换与实测速度

- **默认模型**：`base`（`ggml-base.bin`，147,951,465 B ≈ 141 MiB）。设置页 →「本地离线转写」→ 选 `base` →「下载并加载」。下载源 `huggingface.co/ggerganov/whisper.cpp`，失败自动尝试 `hf-mirror.com`。
- **下载进度行为**：`whisper://download-progress` 事件每 300 ms 推送一次。总大小只取 HEAD 重定向链**最终 2xx 响应**的 `Content-Length`（HF 的 302 响应附带约 1 KB 的 `Content-Length`，绝不能用作模型大小）；最终响应为 chunked 或请求失败时回退内置期望大小。已下载字节与百分比分别夹在 `[0,total]` / `[0,100]`，不会回跳或瞬间到 100%。模型文件已存在时补发一次 100% 事件；成功（含快速复用）后进度条保留 1.5 秒再消失，失败立即清除；旧模型的迟到事件不会串台。
- **手动指定**：已自行下载 `.bin` 时，用「选择本地 .bin」直接加载任意路径（这也永远是网络失败时的兜底方案）。模型不随安装包分发。
- **切换模型**：重复上述下载/选择步骤即可；同路径重复加载复用上下文；「卸载模型」即时释放内存。
- **tiny**：74 MiB，仅用于冒烟测试，中文效果很差。
- **small 已开放两个量化变体**（均可一键下载，URL 在 `MODEL_TABLE`）：
  - `small-q8_0`：`ggml-small-q8_0.bin`，264,464,607 B ≈ 252 MiB，**推荐**，中文质量与完整 small 一致；
  - `small-q5_1`：`ggml-small-q5_1.bin`，190,085,487 B ≈ 181 MiB，最小体积，实测更慢且有质量退化（如「寄药」）；
  - 完整 `ggml-small.bin`（465 MiB）不提供一键下载，可用「选择本地 .bin」手动加载。
  - **量化不必然加速**：本机实测 q8_0 2.88 s ≈ 完整 small 2.62–2.91 s，q5_1 3.29 s 反而更慢；收益是**体积 -46% / -61% 与内存更低**。线程数 4 已最优（2/3/4/5 → 4.43/3.51/2.75/2.81 s），不做虚假提速宣传。`ggml-small-q5_0.bin` 官方仓库 404、不存在。
- **中文输出默认转简体**：base 模型在 `zh` 下原始输出常为繁体（如「今天下午三點開會」）。转写内核使用内置 OpenCC `TSCharacters.txt`（4148 条单字映射，Apache-2.0，`include_str!` 内嵌，零新增依赖）做确定性转换。三个转写入口（WAV / 文件 / PCM16）全部覆盖，Web Speech 实时预览不受影响。设置页「本地终稿输出简体」开关默认开启；关闭后保留模型原始输出用于对照。
- **为何不用 `initial_prompt` 引导简体**：架构方案原建议 prompt + 映射组合，但本轮长音频实测发现 prompt 会让 whisper 回显提示并抑制真实音频——同一段 30 s 分片，带 prompt 只出 1 段（0–4 s），不带 prompt 出 8 段且覆盖整片；5 分钟样例带 prompt 只识别 14/30 句并出现 26 s 空洞，去掉后 105 段、零 >2 s 空洞。故生产路径仅保留确定性的映射表，简体效果不变而内容完整性显著更好（这是对架构方案的实测修正）。
- **诚实边界**：映射表只做**字形**转换，不改语义。ASR 同音错字（如「会议记要」应为「会议纪要」）不会被修正；专名、数字、方言仍可能出错，需人工校对。映射表保证常见字形覆盖，但不承诺覆盖所有生僻字；一字多义字（如 乾/幹）取首选映射。
- **CPU 转写速度实测**（本机 5 核 / 4 线程 / whisper.cpp 1.8.3 / 无 GPU）：

  | 模型 | 测试音频 | 耗时 | 实时倍率 |
  | --- | --- | --- | --- |
  | tiny | jfk.wav 11.00 s 英文 | 0.36 s | 约 30.8× |
  | base | jfk.wav 11.00 s 英文 | 0.74 s | 约 14.9× |
  | base | TTS 中文 10.82 s | 1.06 s | 约 10.2×（本轮复测 0.81 s / 13.4×） |
  | small-q8_0 | TTS 中文 10.82 s | 2.88 s（架构师实测）/ 本轮 3.62 s | 约 3.0–3.8× |
  | small-q5_1 | TTS 中文 10.82 s | 3.29 s | 约 3.3× |

  这只是本机测量值；合成重复音频解码偏快，真实会议会更慢，不同 CPU / 音频长度差异大。UI 采用保守文案「约 5–30 秒（取决于模型与音频）」。

- **长音频分段**（≥60 s 自动启用）：固定 30 s 窗 + 2 s overlap，逐块调用 whisper 并把块内时间戳映射到全局时间轴；重叠区左半丢弃、同形片段（字符 Jaccard ≥0.8）去重、时间强制单调，不做语义去重（避免误删真实重复语句）。VAD 未采用：whisper-rs 0.16 的 silero 官方模型 URL 实测 404，降为 P2。进度通过 `whisper://transcribe-progress` 事件回报，录音页显示「第 n/N 段」。`transcribe_wav / transcribe_file / transcribe_pcm16` 三个入口全覆盖，繁简映射在每块仍生效（不使用 initial_prompt，理由见上文）。
  复现脚本：`bash scripts/gen-long-audio.sh 6` 生成 64.944 s 中文长音频；`cargo run --release --example whisper_smoke -- models/ggml-base.bin /tmp/listenrecord-long-6.wav zh` 可看到 `分段转写：是（3 块）`。实测 64.94 s → 3 块、20 段、零空洞；324.72 s → 12 块、105 段、零 >2 s 空洞，转写 26.34 s（12.3× 实时），时间戳单调递增。繁简映射在每块仍生效。
- **冒烟测试**（不依赖 GUI，直接验证真实转写输出）：

  ```bash
  cd src-tauri
  # 模型与样例可用 curl 下载到 models/ 与 samples/
  cargo run --release --example whisper_smoke -- models/ggml-base.bin samples/jfk.wav en
  ```

  实测输出：`And so my fellow Americans ask not what your country can do for you, ask what you can do for your country.`

## 五、隐私与离线边界

- 录音/转写原文本地处理，没有统计 SDK、没有埋点、没有后台上传。
- 桌面端迁移后的记录保存在 `~/.local/share/com.listenrecord.desktop/`（Linux）等应用数据目录；Web 版保存在浏览器 `localStorage`（前缀 `listenrecord.`）。
- **Web Speech 边界**：Chrome 下实时预览可能把音频上传至其服务；Linux WebKitGTK 支持不稳定。设置页可关闭实时预览；关闭后录音中只保留波形，终稿仍由本地模型生成。
- **本地 whisper 边界**：终稿由 whisper.cpp 在本机 CPU 上整段转写，模型加载后完全离线，音频不上传。模型文件需用户主动下载或手动指定，应用不随包内置、不在后台自动下载。
- **演示模式**：无麦克风时仅播放内置示例语句，不调用 whisper，不会伪装成离线转写结果。
- **预览失败不伪造**：有真实麦克风但 Web Speech 不可用/报错时，不写入演示句，界面明示等待本地终稿；仅无麦克风才进入演示模式。
- **非流式 / 无说话人分离**：本地模型只在录音结束后整段输出；whisper 片段不等于说话人分离，全部标记为当前说话人，UI 明示需手动修正；真实麦克风录音不再随机切换说话人。
- **自定义模型配置**：当前仅用于「测试连接」探测，尚未接入纪要生成；纪要、待办与思维导图始终由本机规则引擎生成，不发送文字到外部。
- 系统声音采集仅在本机调用 `pactl`/`parec`（或 `ffmpeg`），音频写到本机 WAV，不经过网络；开启本地模型时系统声音 WAV 与麦克风一起转写，带「系统声音」说话人标签。
- 自定义模型当前仅用于「测试连接」探测，不发送会议内容；密钥以明文保存在本机，请勿在公共设备填写。
- 自动更新本期不启用，应用不会联网检查更新。

## 六、功能说明（视图）

| 模块 | 说明 |
| --- | --- |
| 工作台 Dashboard | Hero 区、速记入口、核心功能卡片、数据概览、精选听记（最多 8 条）、最近听记 |
| 听记工作台 | 开始/暂停/继续/结束录音，计时，实时波形，逐句转写（时间戳 + 说话人），AI 分段小结实时追加，待办预览 |
| 速记 / 文本导入 | 参考听记 v1.5 的速记与上传文件入口：粘贴文本或导入 .txt/.md，本机生成片段、纪要、待办与思维导图（source=note） |
| 精选听记 | 纪要详情「设为精选」，首页固定展示，最多 8 条（保存在 settings.favoriteIds） |
| 任务 | 汇总所有听记待办 + 个人任务；全部/今天/即将到来/已完成筛选、搜索、新建（标题/描述/截止时间/优先级）、从听记待办直达详情；从文本推断「今天/明天/下周X/月底」等截止日 |
| 日程 | 月历聚合听记、任务与总结，支持上/下月与回到今天，展示当日听记与到期任务；统计本周/今日听记时长、待完成任务、纪要数量 |
| 纪要详情 | AI 会议纪要、可勾选待办、完整转写搜索、可折叠思维导图、一键复制 / 导出 Markdown、设为精选、删除 |
| 知识库问答 | 输入问题，从历史转写中按关键词与二元分词加权检索，返回相关原话与时间戳；本地规则检索，不登录不上传 |
| 历史记录 | 搜索、实时/演示/速记筛选、删除、查看详情 |
| 设置 | 主题、自定义模型、桌面能力（存储/自启/音频源/备份/迁移）、隐私说明、数据重置 |

内置 4 场完整演示会议，无麦克风权限也能完整体验所有页面。

技术栈：Vite 5 + React 18 + TypeScript + Tailwind CSS 3 + lucide-react + framer-motion + Tauri 2.9.5。

## 七、目录结构

```
src/
├── App.tsx                  # 应用入口、迁移初始化、托盘事件
├── types.ts                 # 数据类型（含 DesktopSettings / AudioDevice）
├── components/              # 6 个视图 + Layout + MindMap
└── lib/
    ├── ipc.ts               # DesktopBridge：isDesktop/call/pickSavePath/导出封装
    ├── storage.ts           # StorageAdapter / LocalStorageAdapter / FileStorageAdapter / 迁移
    ├── audio.ts             # MediaRecorder + Web Speech + PCM 旁路/WAV 编码 + 系统音频降级
    ├── nlp.ts               # 本地规则引擎与 Markdown 导出
    ├── seed.ts              # 内置演示数据
    └── utils.ts             # 通用工具函数
src-tauri/
├── Cargo.toml / build.rs / tauri.conf.json
├── capabilities/default.json
├── icons/                   # 全平台图标 + tray.png
└── src/
    ├── main.rs / lib.rs     # 入口、插件/托盘/单实例/窗口事件
    ├── error.rs / state.rs
    ├── whisper/             # audio(WAV 解码/重采样) / model(curl 下载) / runtime(推理)
    ├── examples/whisper_smoke.rs  # 不依赖 GUI 的真实转写冒烟测试
    └── commands/            # 9 个既有命令 + 7 个 whisper 命令与数据契约
docs/                        # 架构设计、类图、时序图
scripts/gen-long-audio.sh    # 生成 >60 s 中文长音频用于分段验收
.github/workflows/            # 三平台 CI / Release 工作流
```

## 八、CI 接入（三平台自动打包）

工作流已落盘：`.github/workflows/ci.yml`（任意分支 push / PR / 手动，4 个矩阵 job：macOS arm64+intel / Windows x64 / Linux x64，只产出 Actions artifacts）与 `.github/workflows/release.yml`（tag `app-v*` 或手动触发，产出**草稿** Release）。`tauri-apps/tauri-action@v1`，Linux 安装 webkit2gtk-4.1 与 whisper-rs 所需的 cmake/libclang，`.gitignore` 已排除 190–488 MB 的模型二进制（构建期不需要模型，用户运行时才下载）。

接入步骤：

```bash
cd /workspace/listenrecord-app
git init
git branch -M main
git add .                       # 确认 git status 中无 *.bin / target/ / node_modules/
git commit -m "chore: enable three-platform CI for ListenRecord"
git remote add origin <你的 GitHub 仓库 URL>
git push -u origin main         # Actions → 「CI · 三平台构建（不发布）」应出现 4 项
git tag app-v1.0.0 && git push origin app-v1.0.0   # 触发草稿 Release
```

**签名边界（诚实）**：本期 macOS 为 ad-hoc 签名（`APPLE_SIGNING_IDENTITY: '-'`，首次打开可能需右键 → 打开）、Windows 未做代码签名（SmartScreen 会提示）、Linux 无签名；Release 默认为草稿，人工核对后再发布。若组织把 Workflow permissions 设为只读，需在 Settings → Actions → Workflow permissions 勾选 "Read and write permissions"（`release.yml` 已声明 `contents: write`）。跨平台产物需 push 后由 GitHub runner 产出，本环境只完成配置与 YAML 静态校验，未实跑 runner。
