# 听记 ListenRecord · 桌面产品化架构设计与任务分解

> 角色：高见远（Gao）· Architect　|　类型：**增量开发**（加壳 + 原生能力桥接，不重写 UI）　|　目标：把现有 Web 应用升级为可安装、可离线、具备桌面原生能力的桌面 App。

---

## 0. 现状基线（设计前提）

| 维度 | 现状 | 对桌面化的影响 |
| --- | --- | --- |
| 技术栈 | Vite 5 + React 18 + TS + Tailwind 3 + framer-motion + lucide-react | 前端完全保留，`tauri.conf.json` 复用 `npm run build` 的 `dist/` |
| 视图 | Dashboard / Recorder / RecordDetail / Knowledge / History / Settings | 不改 UI 结构，仅在 Recorder / Settings / RecordDetail 注入原生能力 |
| 数据 | 全部 `localStorage`（前缀 `listenrecord.`），录音仅在内存 Blob URL | 需设计存储抽象以兼容并可选迁移到文件 |
| 转写 | Web Speech API（`SpeechRecognition`），不支持则演示模式 | **关键诚实点**：Chrome 的 Web Speech 需联网且音频上云；Linux WebKitGTK 支持差 → 需明确降级与离线增强路线 |
| 智能生成 | `src/lib/nlp.ts` 本地规则引擎（停用词/词频/意图正则/二元分词） | 完全离线，可直接复用，是"本地优先"的可靠底座 |
| 系统音频 | `getDisplayMedia({audio:true})` 混流，失败降级仅麦克风 | Linux 桌面 WebView 支持不稳定，需原生方案 + 诚实降级 |
| 环境 | Ubuntu 24.04.5 x86_64 / Node 22.22.3 / Rust 1.99.1 / 磁盘 118G / root | 可装系统依赖；**只能实际构建 Linux 产物** |

---

# Part A · 系统设计

## 1. 技术选型决策：Tauri 2.x（结论：选 Tauri，不选 Electron）

### 1.1 明确结论

**选用 Tauri 2.x**（Rust 后端 + 系统 WebView），锁定 `tauri = "2.9.5"`、`@tauri-apps/cli = "^2.9.5"`、`@tauri-apps/api = "^2.9.0"`。

> 版本说明：Tauri 2 稳定线已迭代至 2.10.x（crates.io 显示 2.10.3，2026-03）。本项目**优先锁定 2.9.5**——该版本依赖链已验证为 `webkit2gtk-4.1`，资料与插件生态成熟；2.10.x 可按"原地升 version 号"方式在 T03 之后平滑升级，不构成架构变更。Rust 1.99.1 远高于 2.9.5 的 MSRV（≈1.77.2），无需降级。

### 1.2 决策对比

| 维度 | Tauri 2.x ✅ | Electron ❌ | 对本项目的影响 |
| --- | --- | --- | --- |
| 安装包体积 | ~3–10 MB（复用系统 WebView） | ~80–150 MB（捆绑 Chromium + Node） | 贴合官网"轻、本地优先"理念 |
| 内存占用 | 低 | 高（每实例一个 Chromium） | 长会议录音更稳 |
| 隐私/离线 | 无内置遥测；无 Node 运行时暴露面 | 需自行裁剪遥测 | 符合"无埋点、无后台上传"承诺 |
| 复用现有 React | 直接复用 `dist/`，零改写 | 同样可复用 | 打平 |
| 系统原生能力 | Rust 命令 + 官方插件（dialog/fs/tray/autostart/single-instance/updater） | Node/electron API | 两者都可，Tauri 权限模型更细 |
| 本机构建可行性 | Rust 1.99.1 已装，**仅缺 apt 系统库**（可补齐） | 可构建但体积大 | **Tauri 在本机可落地** |
| 系统音频采集 | 需 Rust 侧平台适配（cpal/PulseAudio loopback） | 同样需原生模块 | 两者均非开箱即用，见 §2.1 |
| Web Speech 支持 | Linux WebKitGTK 支持差 | Chromium 支持好（但需联网上云） | **Tauri 在 Linux 的短板**，见 §2.5 与 §9 |

**关键判断**：项目定位是"本地优先、隐私安全"，Tauri 的体积/隐私/内存优势与该定位一致；Electron 的体积与 Chromium 捆绑反而削弱"隐私轻量"叙事。Tauri 的唯一硬伤是 Linux WebView（WebKitGTK）对 Web Speech / 屏幕共享音频支持弱——但现有代码**本就有演示模式降级**，架构上已具备韧性，且可规划本地 STT 增强，不构成选型否决。

### 1.3 本机补齐 Linux 系统依赖（关键：4.1 而非 4.0）

> **重要事实**：用户探测到 `libwebkit2gtk-4.0-dev` 缺失——这是**正常且无需处理**的。Tauri **2.x 使用 `webkit2gtk-4.1`**（Tauri 1.x 才用 4.0）。Ubuntu 24.04（Noble）官方源自带 4.1，直接安装 `libwebkit2gtk-4.1-dev` 即可。若误装 4.0 反而会引入无关依赖。

```bash
sudo apt update
sudo apt install -y \
  libwebkit2gtk-4.1-dev \        # 核心渲染引擎（4.1！不是 4.0）
  build-essential \              # gcc/g++/make，含 pkg-config 依赖链
  pkg-config \                   # 探测显示缺失 → 必须补，否则 crate 构建失败
  curl wget file \
  libxdo-dev \                   # 窗口/快捷键模拟
  libssl-dev \
  libayatana-appindicator3-dev \ # 系统托盘
  librsvg2-dev \                 # 探测显示已有，列出仅为完整（可跳过）
  patchelf \                     # 探测显示缺失 → AppImage/deb 打包必需
  libgtk-3-dev                   # 4.1 会作为依赖拉入，显式确保开发头齐全
```

构建与验证：

```bash
npm install                       # 安装 npm 侧 Tauri CLI/API/插件
npm run tauri dev                 # 冒烟：窗口弹出、6 视图可用
npm run tauri build -- --bundles deb,appimage
# 产物：src-tauri/target/release/bundle/deb/*.deb
#       src-tauri/target/release/bundle/appimage/*.AppImage
```

> **跨平台限制（诚实说明）**：本机只能产出 Linux 包。macOS（Xcode + `.icns`）与 Windows（MSVC Build Tools + WebView2 + `.ico`/MSI/NSIS）需分别在对应系统上执行 `npm run tauri build`。配置文件（图标、bundle targets、插件、capabilities）一次性写全，CI 可用 `tauri-action` 三平台并行产出。

---

## 2. 桌面原生能力设计（逐项实现方式）

### 2.1 系统等声音录制（麦克风 + 系统音频混录）

| 层级 | 方案 | 可行性 | 降级策略 |
| --- | --- | --- | --- |
| Web 层（保留） | `getDisplayMedia({video:true,audio:true})` + `AudioContext` 混流（现有 `audio.ts`） | Windows/macOS Chrome 系可用；Linux WebKitGTK 不稳定 | 用户取消或无音频轨 → 仅麦克风（现状已实现） |
| Tauri 原生（新增 P1） | **Windows**：WASAPI loopback（`cpal`/`wasapi` crate）<br>**macOS**：ScreenCaptureKit（macOS 13+）或 CoreAudio 虚拟设备<br>**Linux**：PulseAudio/PipeWire 的 `*.monitor` 源（`cpal` 打开 monitor 设备，或 `parec`/`ffmpeg -f pulse`） | 平台相关、工作量较大；Linux 需用户桌面为 PipeWire/PulseAudio | 探测不到 monitor 源 → 命令返回 `Err(Audio(...))`，界面提示"系统声音不可用，请用仅麦克风模式" |
| 混录 | Rust 侧 `cpal` 采集系统音频 + 前端麦克风流；若两侧采集需统一混音，推荐**统一放 Rust 侧**（cpal 同时开麦克风 + monitor，用 `rodio` 或手写环形缓冲混音后编码 WAV/Opus 落盘） | 推荐用于"录制即存文件"场景，见 §2.2 | P1 阶段先做"系统音频单独落盘 + 前端麦克风转写"，避免一次性重构音频链路 |

**诚实结论**：不存在跨三平台开箱即用的系统音频捕获 API。P0 保持现有 Web `getDisplayMedia` 路径 + 仅麦克风降级；P1 增量提供 Rust 侧 `list_audio_devices` / `start_system_audio_capture`，Linux 在检测到 PulseAudio/PipeWire monitor 源时启用，否则明确提示——**不虚构全平台能力**。

### 2.2 本地文件系统（录音文件、导出纪要保存到用户指定目录）

- **文件对话框**：`@tauri-apps/plugin-dialog` 的 `save()` / `open()` / `ask()`，设置 `filters: [{name:'Markdown', extensions:['md']}, {name:'JSON', extensions:['json']}]`。
- **写文件**：
  - 导出 Markdown / JSON：自定义 Rust 命令 `write_text_file(path, content)`（Rust 使用 `std::fs::write`，**路径必须来自 dialog 返回值**，见 §8 安全约定）。
  - 录音文件：Rust 侧音频采集直接写 `%APPDATA%/listenrecord/audio/<record-id>.wav`（P1）；前端现有内存 Blob URL 继续用于回放，关闭即释放。
- **路径约定**：所有用户目录由 dialog 返回；应用私有目录由 `app_data_dir()` 解析，前端通过 `get_app_data_dir` 命令获取并展示在设置页。

### 2.3 数据持久化：迁移 / 兼容策略

**决策：保留 localStorage 为主存储（P0 零迁移），新增文件存储适配器（P1），一次性迁移。**

| 阶段 | 实现 | 说明 |
| --- | --- | --- |
| P0 兼容 | 现有 `storage.ts` 原样运行 | 桌面端 localStorage 随 WebView 持久化，行为一致，UI 零改动 |
| P1 双写/迁移 | 新增 `StorageAdapter` 接口 + `FileStorageAdapter`（`%APPDATA%/listenrecord/records.json`、`settings.json`） | 通过 `DesktopBridge` IPC 读写；首次检测到文件存在则从 localStorage 一次性迁移并标记 `listenrecord.migrated.v1` |
| P1 备份 | 设置页"导出全部数据为 JSON" → dialog 保存 | 解决"清除浏览器数据即丢失"的现状痛点 |
| 兼容保障 | 文件读取失败/格式不符 → 回退 localStorage；`Recording` 结构不变 | 平滑升级，Web 版与桌面版数据互通 |

> 迁移不是重写：`App.tsx` 仅把 `loadRecords/saveRecords` 从直接 import 改为从 `storage.ts` 导出的 `getAdapter()` 获取，业务组件无感。

### 2.4 窗口能力

| 能力 | 实现方式 | 配置位置 |
| --- | --- | --- |
| 单实例 | Rust：`tauri-plugin-single-instance` 在 `setup` 中 `init`，第二实例触发时 `set_focus()` 主窗口 | `src-tauri/src/lib.rs` |
| 系统托盘 | `tauri::tray::TrayIconBuilder`（Tauri 2 内置）或 `tauri-plugin-tray`；菜单项：显示/隐藏、开始听记、退出 | `src-tauri/src/lib.rs` + `icons/tray.png` |
| 开机自启 | `tauri-plugin-autostart`（Rust + JS 两侧），设置页开关，命令 `enable/disable/is_enabled` | `src-tauri/tauri.conf.json` + `Settings.tsx` |
| 应用图标 | `npx tauri icon ./app-icon.png` 生成 32/128/128@2x/ico/icns + tray 图标 | `src-tauri/icons/` |
| 标题栏定制 | `tauri.conf.json` → `app.windows[0]`：`decorations:true`（保留原生，避免与现有 Layout 顶栏重复）；macOS 可加 `"titleBarStyle":"Overlay"`；配置 `minWidth/minHeight/center/dragDropEnabled` | `src-tauri/tauri.conf.json` |
| 窗口事件 | 关闭按钮默认最小化到托盘（`on_close_requested` → `window.hide()`），设置页可关闭 | `src-tauri/src/lib.rs` |

### 2.5 离线可用与自动更新

| 项 | 设计 |
| --- | --- |
| 静态资源 | Tauri 将 `dist/` 打包进二进制，通过自定义协议加载，**断网可启动、6 视图全部可用** |
| 智能生成/检索 | `nlp.ts` 本地规则引擎，纯 CPU、零网络请求 → 断网可用（现状即满足） |
| 转写（诚实点） | Web Speech API 在 Chrome 下会联网上传音频；Linux WebKitGTK 支持差。**本期已升级为 `whisper-rs` 本地离线转写**：`whisper-rs 0.16.0` + 自研 IPC（非 Tauri 插件），模型一键下载/手动指定路径，录音结束后整段转写覆盖为终稿；Web Speech 保留为可关闭的实时预览。**完整增量设计见 Part C** |
| 自动更新 | `tauri-plugin-updater`（P2 后续增强）：需签名密钥（`tauri signer generate`）、更新清单 URL、CI 发布。**取舍**：本期不启用，避免引入签名/服务器运维复杂度；架构预留 `plugin-updater` 依赖位与设置页入口占位 |

---

## 3. 文件列表与相对路径（新增 / 修改）

### 3.1 Rust 后端（全部新增）

| 路径 | 类型 | 职责 |
| --- | --- | --- |
| `src-tauri/Cargo.toml` | 新增 | crate 依赖：tauri 2.9.5、插件、serde、cpal（P1） |
| `src-tauri/build.rs` | 新增 | `tauri_build::build()` |
| `src-tauri/tauri.conf.json` | 新增 | 应用/窗口/bundle/插件总配置 |
| `src-tauri/capabilities/default.json` | 新增 | 权限集（dialog/fs/autostart/core） |
| `src-tauri/src/main.rs` | 新增 | `fn main()` 调用 `lib::run()` |
| `src-tauri/src/lib.rs` | 新增 | 插件注册、命令注册、托盘/单实例/窗口事件、setup |
| `src-tauri/src/commands/mod.rs` | 新增 | 命令模块汇总与 `pub use` |
| `src-tauri/src/commands/system.rs` | 新增 | `app_version`、`get_app_data_dir` |
| `src-tauri/src/commands/storage.rs` | 新增 | `write_text_file`、`read_text_file`、`export_recording`、`migrate_from_localstorage` |
| `src-tauri/src/commands/audio.rs` | 新增 | `list_audio_devices`、`start_system_audio_capture`、`stop_system_audio_capture`（P1） |
| `src-tauri/src/state.rs` | 新增 | `AppState`（data_dir、缓存） |
| `src-tauri/src/error.rs` | 新增 | `AppError` 枚举 + 转为前端可读中文消息 |
| `src-tauri/.gitignore` | 新增 | 忽略 `target/`、`gen/` |
| `src-tauri/icons/*` | 新增 | 32x32.png、128x128.png、128x128@2x.png、icon.ico、icon.icns、tray.png（由 `tauri icon` 生成） |

### 3.2 前端与配置（修改为主）

| 路径 | 类型 | 改动要点 |
| --- | --- | --- |
| `package.json` | 修改 | 加 scripts `tauri*`；加 `@tauri-apps/cli`(dev)、`@tauri-apps/api`、`plugin-dialog`、`plugin-fs`、`plugin-autostart`、`plugin-updater`、`tauri-plugin-single-instance` |
| `vite.config.ts` | 修改 | `base:'./'`、`clearScreen:false`、`envPrefix:['VITE_','TAURI_']`、HMR 适配（详见 §7 代码） |
| `index.html` | 修改 | 可选：调整 CSP meta 以允许 Tauri 自定义协议 |
| `src/types.ts` | 修改 | 新增 `DesktopSettings`、`AudioDevice`、`AppInfo` 类型；`AppSettings` 增 `desktop?` 字段 |
| `src/lib/ipc.ts` | 新增 | `isDesktop()`、`call<T>()`、`pickSavePath()`、`writeTextFile()`、`exportRecordingMarkdown()`；Web 环境自动回退 |
| `src/lib/storage.ts` | 修改 | 引入 `StorageAdapter`，`getAdapter()` 按环境选择；`migrateFromLocalStorage()` |
| `src/lib/audio.ts` | 修改 | 录音源抽象：桌面模式可选原生系统音频（`includeSystemAudio` 语义扩展），保留现有降级 |
| `src/App.tsx` | 修改 | 启动时初始化单实例/迁移；`getAdapter()` 替换直接 import；toast 兼容原生事件 |
| `src/components/Recorder.tsx` | 修改 | 系统声音开关接入原生探测；增加"系统声音不可用"提示；导出回调改走桥接 |
| `src/components/Settings.tsx` | 修改 | 新增桌面区块：存储位置/导出全部数据/开机自启/系统音频源/隐私边界说明（条件渲染） |
| `src/components/RecordDetail.tsx` | 修改 | 导出 Markdown 走 `DesktopBridge.exportRecordingMarkdown()` |

> **UI 零重写**：以上改动均为"注入/替换数据来源"，组件 JSX 结构与 Tailwind 样式保持不变。

---

## 4. 数据结构与接口（前端 ↔ Rust IPC）

### 4.1 类图

> 完整源码见 `docs/class-diagram.mermaid`，此处内嵌核心关系。

```mermaid
classDiagram
    direction LR
    class Recording {
        +string id
        +string title
        +string createdAt
        +number duration
        +string source
        +List~TranscriptSegment~ segments
        +List~TodoItem~ todos
        +MindMapNode mindmap
    }
    class StorageAdapter {
        <<interface>>
        +loadRecords() Recording[]
        +saveRecords(records Recording[]) void
    }
    class LocalStorageAdapter {
        +loadRecords() Recording[]
        +saveRecords(records Recording[]) void
    }
    class FileStorageAdapter {
        -string dataDir
        +loadRecords() Recording[]
        +saveRecords(records Recording[]) void
        +migrateFromLocalStorage() void
    }
    class DesktopBridge {
        <<src/lib/ipc.ts>>
        +isDesktop() boolean
        +call~T~(cmd string, args object) Promise~T~
        +pickSavePath(name string) Promise~string~
        +writeTextFile(path string, content string) Promise~void~
    }
    class Commands {
        <<tauri::command>>
        +app_version() string
        +get_app_data_dir() string
        +write_text_file(path string, content string) void
        +export_recording(record Recording, targetPath string) string
        +list_audio_devices() List~AudioDevice~
        +start_system_audio_capture(deviceId string) void
        +stop_system_audio_capture() string
        +migrate_from_localstorage(payload string) void
    }
    class StorageService {
        +PathBuf root
        +read_records() List~Recording~
        +write_records(records List~Recording~) void
    }
    class AudioCaptureService {
        +list_devices() List~AudioDevice~
        +start_system_capture(id string) void
    }
    class AppError {
        <<enum>>
        +Io
        +Dialog
        +Audio
        +Serialize
    }
    StorageAdapter <|.. LocalStorageAdapter
    StorageAdapter <|.. FileStorageAdapter
    FileStorageAdapter ..> DesktopBridge
    DesktopBridge ..> Commands : invoke
    Commands --> StorageService
    Commands --> AudioCaptureService
    Commands ..> AppError
```

### 4.2 IPC Command 表（命令名 / 参数 / 返回）

| # | 命令名（Rust `#[command]`） | 参数 | 返回（`Result<T, AppError>`） | 调用方 | 优先级 |
| --- | --- | --- | --- | --- | --- |
| 1 | `app_version` | — | `String` | Settings | P0 |
| 2 | `get_app_data_dir` | — | `String`（绝对路径） | Settings / FileStorageAdapter | P1 |
| 3 | `write_text_file` | `path: String`, `content: String` | `()` | DesktopBridge | P0 |
| 4 | `read_text_file` | `path: String` | `String` | FileStorageAdapter | P1 |
| 5 | `export_recording` | `record: Recording`, `targetPath: String`, `format: String` | `String`（实际写入路径） | RecordDetail | P0 |
| 6 | `list_audio_devices` | — | `Vec<AudioDevice>` | Recorder | P1 |
| 7 | `start_system_audio_capture` | `deviceId: Option<String>` | `()` | Recorder | P1 |
| 8 | `stop_system_audio_capture` | — | `String`（wav 路径） | Recorder | P1 |
| 9 | `migrate_from_localstorage` | `payload: String`（JSON） | `()` | App 启动 | P1 |

**辅助类型**：

```ts
// src/types.ts（新增）
export interface AudioDevice { id: string; name: string; isMonitor: boolean; }
export interface DesktopSettings {
  dataDir: string;
  autostart: boolean;
  audioSource: 'microphone' | 'system+mic';
  minimizeToTray: boolean;
}
```

```rust
// src-tauri/src/error.rs
#[derive(Debug, thiserror::Error, serde::Serialize)]
pub enum AppError {
    #[error("文件读写失败：{0}")] Io(String),
    #[error("文件对话框失败：{0}")] Dialog(String),
    #[error("音频设备不可用：{0}")] Audio(String),
    #[error("数据格式错误：{0}")] Serialize(String),
}
```

> **统一约定**：所有 IPC 走 `Result<T, AppError>`；前端 `DesktopBridge.call<T>()` 统一 `catch` 并转成中文 toast，**组件内不散落 try/catch**。

---

## 5. 调用流程（录音 → 转写 → 保存 → 导出 时序图）

> 完整源码见 `docs/sequence-diagram.mermaid`，此处内嵌核心流程。

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant UI as Recorder 组件
    participant RE as RecorderEngine
    participant SR as SpeechRecognition
    participant DB as DesktopBridge
    participant CMD as Rust Commands
    participant SS as StorageService
    participant FS as 文件系统
    participant DLG as plugin-dialog

    Note over UI,CMD: ① 开始录音（桌面端优先原生系统音频，失败降级仅麦克风）
    U->>UI: 点击「开始听记」
    UI->>DB: isDesktop() / list_audio_devices()
    DB->>CMD: invoke("list_audio_devices")
    CMD-->>DB: AudioDevice[]
    alt 存在 monitor / loopback 设备
        UI->>DB: invoke("start_system_audio_capture")
        DB->>CMD: start_system_audio_capture
    else 无设备或被拒绝
        Note over UI: 仅麦克风 + 明确提示（现有 getDisplayMedia 兜底）
    end
    UI->>RE: start(onLevel, includeSystemAudio)
    UI->>SR: start()

    Note over UI,CMD: ② 实时转写 + 本地规则（离线可用部分）
    loop 每句 / 每 6~9 秒
        SR-->>UI: onresult(final) → addSegment()
        UI->>UI: generateSummary() / generateTodos()（nlp.ts）
        RE-->>UI: onLevel → 波形
    end
    Note over SR: Linux WebKitGTK 不支持 Web Speech → 演示模式降级（明确提示）

    Note over UI,CMD: ③ 结束并保存（沿用现有 onFinish 数据流）
    U->>UI: 点击「结束并生成纪要」
    UI->>SR: stop()
    UI->>RE: stop() → audioUrl（内存 Blob）
    UI->>UI: 组装 Recording → onFinish() → App.setRecords()
    App->>SS: getAdapter().saveRecords()
    alt 桌面 FileStorageAdapter
        SS->>DB: invoke 写 records.json
        DB->>CMD: write_text_file
        CMD->>FS: 写 %APPDATA%/listenrecord/records.json
    else Web / 兼容
        SS->>FS: localStorage.setItem
    end
    CMD-->>App: 保存完成 → toast

    Note over UI,CMD: ④ 导出纪要到用户指定目录
    U->>UI: 点击「导出 Markdown」
    UI->>DB: exportRecordingMarkdown(record)
    DB->>DLG: save({defaultPath, filters})
    DLG-->>U: 系统保存对话框
    U-->>DLG: 选定路径
    DLG-->>DB: path
    DB->>CMD: invoke("write_text_file", {path, content})
    CMD->>CMD: 校验路径来自 dialog scope
    CMD->>FS: 写用户指定路径
    CMD-->>UI: ok → toast「已导出到 …/xxx.md」

    Note over U,CMD: ⑤ 窗口生命周期
    U->>CMD: 再次双击图标（第二实例）
    CMD->>CMD: single-instance → focus 主窗口
    U->>CMD: 点击托盘
    CMD->>CMD: TrayManager → 显示/隐藏
```

---

## 6. Anything UNCLEAR（待明确事项 → 见 §9）

1. 系统音频录制在 Linux 是否要求"必须可用"，还是接受"仅麦克风 + 提示"的降级？
2. ~~是否本期就投入本地 STT（whisper-rs）以实现真正离线转写，还是作为 P2 增强？~~ **已定：本期实施，先跑通体验（见 Part C）**
3. 数据迁移是否要求"无感自动迁移"，还是提供用户确认弹窗？
4. 自动更新是否需要本期启用（涉及签名密钥与更新服务器运维）？

---

# Part B · 任务分解

## 7. 依赖包列表

### 7.1 系统 apt 包（本机补齐，见 §1.3）

`libwebkit2gtk-4.1-dev`、`build-essential`、`pkg-config`、`curl`、`wget`、`file`、`libxdo-dev`、`libssl-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`（已有）、`patchelf`、`libgtk-3-dev`；可选（系统音频）：`pulseaudio`、`pulseaudio-utils`、`pipewire-pulse`。

### 7.2 npm 包（`package.json`）

| 包 | 版本 | 用途 | 位置 |
| --- | --- | --- | --- |
| `@tauri-apps/cli` | `^2.9.5` | `tauri dev/build/icon` 命令 | devDependencies |
| `@tauri-apps/api` | `^2.9.0` | `invoke`/`window`/事件总线 | dependencies |
| `@tauri-apps/plugin-dialog` | `^2.x` | 保存/打开文件对话框 | dependencies |
| `@tauri-apps/plugin-fs` | `^2.x` | 文件读写（可选，自定义命令可替代） | dependencies |
| `@tauri-apps/plugin-autostart` | `^2.x` | 开机自启 | dependencies |
| `@tauri-apps/plugin-updater` | `^2.x` | 自动更新（P2，先占位） | dependencies |
| `tauri-plugin-single-instance` | `^2.x` | JS 侧单实例事件（可选） | dependencies |

> 现有依赖 `react@^18.3.1`、`vite@^5.4.11`、`tailwindcss@^3.4.17` 等**保持不变**。

### 7.3 Rust crates（`src-tauri/Cargo.toml`）

| crate | 版本 | 用途 | 阶段 |
| --- | --- | --- | --- |
| `tauri` | `2.9.5` | 核心 | P0 |
| `tauri-plugin-dialog` | `2` | 对话框 | P0 |
| `tauri-plugin-fs` | `2` | 文件插件 | P1 |
| `tauri-plugin-autostart` | `2` | 自启 | P1 |
| `tauri-plugin-single-instance` | `2` | 单实例 | P1 |
| `tauri-plugin-updater` | `2` | 更新（P2 占位） | P2 |
| `serde` | `1`（derive） | 序列化 | P0 |
| `serde_json` | `1` | JSON | P0 |
| `thiserror` | `2` | `AppError` | P0 |
| `cpal` | `0.15` | 音频设备采集 | P1 |
| `rodio` | `0.20` | 混音/编码（可选） | P1 |

### 7.4 关键配置片段（供 T01 直接落地）

```ts
// vite.config.ts（修改后）
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  base: './',                         // Tauri 自定义协议加载必需
  clearScreen: false,                 // 保留 tauri dev 的 Rust 日志
  envPrefix: ['VITE_', 'TAURI_'],
  server: { host: '0.0.0.0', port: 5173, strictPort: true, hmr: { host: '127.0.0.1' } },
  build: { target: 'es2021', outDir: 'dist' },
});
```

```json
// src-tauri/tauri.conf.json（核心节选）
{
  "$schema": "https://schema.tauri.app/config/2",
  "productName": "听记 ListenRecord",
  "version": "1.0.0",
  "identifier": "com.listenrecord.desktop",
  "build": {
    "beforeDevCommand": "npm run dev",
    "devUrl": "http://localhost:5173",
    "beforeBuildCommand": "npm run build",
    "frontendDist": "../dist"
  },
  "app": {
    "windows": [{
      "title": "听记 ListenRecord", "width": 1280, "height": 800,
      "minWidth": 960, "minHeight": 640, "center": true,
      "decorations": true, "dragDropEnabled": true
    }],
    "security": { "csp": null }
  },
  "bundle": {
    "active": true, "targets": ["deb", "appimage"],
    "icon": ["icons/32x32.png", "icons/128x128.png", "icons/128x128@2x.png", "icons/icon.ico", "icons/icon.icns"],
    "category": "Productivity", "shortDescription": "本地优先的听记工具"
  }
}
```

```json
// src-tauri/capabilities/default.json（核心节选）
{
  "identifier": "default", "windows": ["main"],
  "permissions": [
    "core:default", "core:app:allow-version",
    "dialog:allow-save", "dialog:allow-open", "dialog:allow-ask",
    "fs:allow-read-text-file", "fs:allow-write-text-file", "fs:allow-exists",
    "autostart:allow-enable", "autostart:allow-disable", "autostart:allow-is-enabled"
  ]
}
```

---

## 8. 任务列表（按依赖顺序，共 5 个任务，符合 ≤5 硬上限）

### T01 · 项目基础设施与构建打通 【P0】

- **源文件**：`package.json`(修改)、`vite.config.ts`(修改)、`index.html`(修改)、`src-tauri/Cargo.toml`(新增)、`src-tauri/build.rs`(新增)、`src-tauri/tauri.conf.json`(新增)、`src-tauri/capabilities/default.json`(新增)、`src-tauri/src/main.rs`(新增)、`src-tauri/src/lib.rs`(新增)、`src-tauri/.gitignore`(新增)
- **依赖**：无（首任务）
- **前置动作**：执行 §1.3 apt 安装；`npx tauri icon` 生成图标
- **可交付物**：`npm run tauri dev` 弹出窗口且 6 视图可用；`npm run tauri build -- --bundles deb,appimage` 成功产出 `.deb` 与 `.AppImage`
- **验收**：Linux 包可安装、可离线启动、无控制台报错

### T02 · IPC 桥接与后端命令骨架 【P0】

- **源文件**：`src/lib/ipc.ts`(新增)、`src/types.ts`(修改)、`src-tauri/src/commands/mod.rs`(新增)、`src-tauri/src/commands/system.rs`(新增)、`src-tauri/src/commands/storage.rs`(新增)、`src-tauri/src/state.rs`(新增)、`src-tauri/src/error.rs`(新增)、`src-tauri/src/lib.rs`(修改，注册命令)
- **依赖**：T01
- **可交付物**：`isDesktop()/call<T>()/pickSavePath()/writeTextFile()` 可用；命令 1/3/5（app_version、write_text_file、export_recording）端到端跑通；Web 环境自动回退不报错
- **验收**：前端调用 `app_version` 返回版本号；导出 Markdown 到指定目录成功

### T03 · 持久化兼容、文件导出与数据迁移 【P0】

- **源文件**：`src/lib/storage.ts`(修改)、`src/lib/ipc.ts`(修改，补 `exportRecordingMarkdown`)、`src/App.tsx`(修改)、`src/components/RecordDetail.tsx`(修改)、`src/components/Settings.tsx`(修改)、`src-tauri/src/commands/storage.rs`(修改，补 `read_text_file`/`migrate_from_localstorage`)
- **依赖**：T02
- **可交付物**：`StorageAdapter` + `FileStorageAdapter`；首次启动一次性迁移；设置页"存储位置/导出全部数据 JSON"；RecordDetail 导出走对话框
- **验收**：Web 版与桌面版数据互通；清浏览器数据后桌面版仍可从文件恢复；离线可导出

### T04 · 窗口原生能力：单实例 / 托盘 / 自启 / 图标 / 标题栏 【P1】

- **源文件**：`src-tauri/src/lib.rs`(修改，插件与托盘)、`src-tauri/tauri.conf.json`(修改，窗口/标题栏/bundle)、`src-tauri/icons/*`(新增/补齐)、`src/components/Settings.tsx`(修改，开机自启开关)、`src/App.tsx`(修改，托盘事件→toast)
- **依赖**：T01（可与 T03/T05 并行）
- **可交付物**：单实例聚焦、托盘菜单、关闭最小化到托盘、开机自启开关、应用图标与标题栏定制
- **验收**：重复启动只开一个窗口；托盘可显示/隐藏；自启开关状态可持久化

### T05 · 音频与转写的桌面适配及诚实降级 【P1】

- **源文件**：`src-tauri/src/commands/audio.rs`(新增)、`src/lib/audio.ts`(修改)、`src/components/Recorder.tsx`(修改)、`src/components/Settings.tsx`(修改，系统音频源/隐私边界)、`src-tauri/src/lib.rs`(修改，注册音频命令)
- **依赖**：T02
- **可交付物**：命令 6/7/8（列设备/启停系统音频采集）；Linux 检测到 PulseAudio/PipeWire monitor 源时启用原生采集，否则明确提示并降级仅麦克风；转写能力边界在 UI 明示
- **验收**：有 monitor 源时可录制系统声音；无源时提示清晰、录音不中断；**不虚构全平台能力**

---

## 9. 共享知识 / 跨文件约定

| 类别 | 约定 |
| --- | --- |
| 命名 | Rust 命令 `snake_case`（`write_text_file`）；前端调用同名字符串；存储键沿用 `listenrecord.` 前缀（`records.v1`/`settings.v1`/`theme.v1`/`migrated.v1`） |
| IPC 返回 | 统一 `Result<T, AppError>`；前端 `call<T>()` 统一 catch → 中文 toast；**禁止组件内散落 try/catch** |
| 环境判断 | `isDesktop() === '__TAURI_INTERNALS__' in window`；Web 环境所有原生调用静默回退到 localStorage / 演示模式 |
| 路径安全 | 用户文件路径**必须来自 `dialog.save()` 返回值**；应用私有目录来自 `app_data_dir()`；自定义写文件命令须校验路径前缀，拒绝越权路径 |
| 数据格式 | `Recording` 结构三端（Web/桌面/文件）完全一致；时间的 ISO 8601 UTC；文件用 UTF-8 + 2 空格缩进 JSON |
| 错误处理 | `AppError` 四类：`Io/Dialog/Audio/Serialize`；每条错误附中文可读消息；降级路径 `console.warn` + UI toast 双通道 |
| 平台差异 | Linux 用 `webkit2gtk-4.1`；系统音频 Linux 依赖 PipeWire/PulseAudio monitor；Web Speech 在 Linux WebKitGTK 不可靠 → 演示模式兜底；macOS/Windows 需各自构建，配置一次写全 |
| 构建 | `npm run tauri build` 前先 `npm run build` 产出 `dist/`；`base:'./'` 必须；产物只在 Linux 验证 |
| 隐私边界 | 录音/转写原文本地；Web Speech 可能联网（UI 明示）；自定义模型仅在用户主动测试/启用时发文字；无统计 SDK |
| 版本 | Tauri 锁 2.9.5；升级 2.10.x 仅改 Cargo.toml + package.json 版本号，不改架构 |

---

## 10. 任务依赖图

```mermaid
graph TD
    T01["T01 基础设施与构建打通<br/>P0 · deb/AppImage 可产出"] --> T02["T02 IPC 桥接与命令骨架<br/>P0 · call/app_version/export"]
    T02 --> T03["T03 持久化兼容与数据迁移<br/>P0 · StorageAdapter/导出"]
    T02 --> T05["T05 音频与转写桌面适配<br/>P1 · 系统音频降级"]
    T01 --> T04["T04 窗口原生能力<br/>P1 · 单实例/托盘/自启"]
    T03 --> DONE(["桌面产品化 MVP 可发布"])
    T04 --> DONE
    T05 --> DONE
    style T01 fill:#2563eb,color:#fff
    style T02 fill:#2563eb,color:#fff
    style T03 fill:#0891b2,color:#fff
    style T04 fill:#7c3aed,color:#fff
    style T05 fill:#7c3aed,color:#fff
    style DONE fill:#059669,color:#fff
```

**并行建议**：T01 → T02 串行奠基；T03、T05 依赖 T02 可并行；T04 仅依赖 T01，可全程并行。关键路径为 **T01 → T02 → T03**（P0 MVP）。

---

## 11. 待明确事项（需主理人 / 用户拍板）

| # | 问题 | 选项 | 架构师建议 |
| --- | --- | --- | --- |
| Q1 | 系统等声音录制在 Linux 的期望？ | A. 必须原生可用（P1 投入 cpal + PulseAudio monitor）<br>B. 接受"仅麦克风 + 提示"降级 | **B 为基线**；A 作为 P1 增强，检测到 monitor 源才启用，不承诺全平台 |
| Q2 | 是否本期实现真正离线转写？ | A. 本期上 whisper-rs（体积/模型下载增加）<br>B. P2 增强 | **A（本期决策更新）**：先跑通体验——`whisper-rs 0.16.0` + base 模型 + 一键下载 + 结束时整段转写覆盖；详见 **Part C** |
| Q3 | 数据迁移方式？ | A. 无感自动迁移<br>B. 弹窗用户确认 | **B**：涉及用户数据，给确认与备份入口更稳妥 |
| Q4 | 自动更新本期启用？ | A. 启用（需签名密钥 + 更新服务器）<br>B. P2 | **B**：本期预留依赖与入口，避免运维复杂度 |
| Q5 | Linux 之外平台何时产出？ | A. 本期配置 + CI 三平台<br>B. 仅 Linux，其他平台后续 | **B**：本机只能构建 Linux；配置写全，CI 后续接入 `tauri-action` |

> **决策更新（本期）**：Q2 由「B：P2 增强」改为「**A：本期实施 whisper-rs 本地离线转写，先跑通体验**」。原 Q2 结论与 §2.5 中「P2 规划」表述以第三部分（Part C）为准；Part C 是**增量设计**，Part A / Part B 的既有架构、9 个 IPC 命令语义与 UI 结构全部保持不变。

---

# Part C · whisper-rs 本地离线转写增量设计（本期实施）

> 角色：高见远（Gao）· Architect　|　类型：**增量**（加一个本地转写后端 + IPC + 少量 UI 注入）　|　硬目标：**在当前环境真实编译通过、真实下载模型、真实转写出文字**。
> 设计基线：`docs/system_design.md` Part A/B + 现有 9 个 IPC 命令 + 现有 Recorder / Settings 组件，一律不重写、不改语义。

## C0. 结论速览

| 决策项 | 结论 | 一句话理由 |
| --- | --- | --- |
| crate | `whisper-rs = "=0.16.0"`，`default-features = false` | 最新稳定版（2026-03-12）；CPU-only 不开任何 GPU feature，ggml 自带 SIMD |
| 默认模型 | **base / `ggml-base.bin`**（约 141 MiB） | tiny 中文几乎不可用；small 下载 465 MiB 且 CPU 转写慢；base 是"跑通体验"平衡点 |
| 模型分发 | **应用内一键下载（系统 curl）+ 设置里手动指定路径**，不随包内置 | 零新增下载依赖、体积不爆炸、失败可诊断、诚实告知用户 |
| 转写策略 | **双轨**：Web Speech 只作实时预览（可关）；录音结束后 whisper 整段转写覆盖为终稿 | 保留现有体验，离线终稿真正可用；Linux WebKitGTK 无 Web Speech 也能出真实文字 |
| 音频入参 | 前端 PCM 旁路采样 → JS 编成 16 kHz 单声道 s16le WAV → `ByteArray` IPC；系统声音 WAV 由 Rust 重采样 | 绕开 WebKitGTK 对 webm/opus 解码的不确定性，不动 MediaRecorder 回放链路 |
| 并发模型 | `Mutex<Option<WhisperRuntime>>` + `spawn_blocking` | 推理串行（CPU 友好），UI 永不阻塞；`WhisperContext` 只 `Send` 不 `Sync`，用 Mutex 收敛 |
| 验收 demo | ① 英文 `jfk.wav` 走"选择文件转写"；② 麦克风说一句中文走完整链路 | 两段都可在本机真实复现，不依赖虚构样例 |

### 环境探测复核（设计依据，已实际执行）

| 项 | 实测值 | 对设计的影响 |
| --- | --- | --- |
| rustc / cargo | 1.99.1 / 1.99.1 | 满足 `whisper-rs-sys 0.15.0` 的 MSRV 1.88 ✅ |
| cmake / clang | 3.28.3 / clang 18.1.3 | 满足 bindgen + C++ 构建 ✅ |
| libclang | **只有 `/usr/lib/llvm-18/lib/libclang.so.1`，无 `libclang.so`** | 必须在 `.cargo/config.toml` 设 `LIBCLANG_PATH`（见 C1.3 坑位）⚠️ |
| CPU / 内存 | 5 核 / 8.2 GB（可用 6.9 GB），无 GPU | 纯 CPU 推理，`n_threads = 4`，base 运行时内存约 200–400 MB ✅ |
| 下载工具 | `/usr/bin/curl`、`/usr/bin/wget` 均存在 | P0 下载器用 curl 子进程，零 Rust 新依赖 ✅ |
| HF 模型 URL | `ggml-tiny.bin` HEAD → HTTP 200，`content-length: 77691713` | 直连可达，无需镜像（镜像 `hf-mirror.com` 作为兜底）✅ |
| 实测模型大小 | tiny 77,691,713 B；base 147,951,465 B；small 487,601,967 B | 下载器优先读 HTTP `Content-Length`，硬编码表仅兜底 |

---

## C1. 技术选型决策

### C1.1 whisper-rs 版本与对应 whisper.cpp

| 项 | 结论 | 依据 |
| --- | --- | --- |
| 选定的 crate | **`whisper-rs = "=0.16.0"`** | crates.io `max_stable_version = 0.16.0`，发布于 2026-03-12，是目前最新稳定版 |
| 底层绑定 | 配套 `whisper-rs-sys 0.15.0`（2026-03-12 发布，MSRV **1.88.0**，vendored whisper.cpp 1.8.x） | 以最终 `Cargo.lock` 实际解析为准；不要把 sys 误写成 0.16 |
| API 形态 | `WhisperContext::new_with_params` → `create_state()` → `state.full(params, &pcm)` → `state.as_iter()` | 0.16.0 文档确认；片段时间戳为**百分秒（10 ms）**，需 ×10 转 ms |
| Feature 策略 | `default-features = false`，**不启用** `cuda` / `metal` / `vulkan` / `hipblas` / `intel-sycl` / `openblas` | 无 GPU；GGML CPU 后端在 CMake 编译时按主机构建 SIMD，运行时自动选最优路径（AVX2/FMA），无需手动 feature |
| 可选 feature | `openmp`（P1 再评估，需 libgomp）；`log_backend`（P1，把 ggml 日志接到日志面板）；`raw-api`（不需要） | 跑通阶段保持最小 feature 面，减少链接失败点 |
| 线程数 | `FullParams::set_n_threads(4)` | 5 核留 1 核给 UI / WebView，避免界面卡顿 |

**Cargo.toml 增量**（`src-tauri/Cargo.toml`，只加不改既有版本锁）：

```toml
[dependencies]
# ... 既有依赖（tauri =2.9.5 / 插件 / serde / thiserror）完全不动 ...
whisper-rs = { version = "=0.16.0", default-features = false }
hound = "=3.5.1"          # 读 WAV、取 s16le 样本；极小依赖
```

同时把 `rust-version = "1.77.2"` 更新为 `rust-version = "1.88.0"`（whisper-rs-sys 的真实 MSRV；本机 1.99.1 无影响，但避免 CI 误判）。

### C1.2 模型选型（"先跑通体验"推荐 base）

| 模型 | 文件 | 实测大小 | 内存量级 | CPU 相对速度（5 核估计） | 中文效果 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| tiny | `ggml-tiny.bin` | 74 MiB | ~300 MB | 最快，约 6–10× 实时 | 很差，中文常错字/漏句 | **仅用于链路冒烟**（验证"能出字"） |
| **base** | `ggml-base.bin` | **141 MiB** | ~200–400 MB | 约 3–6× 实时 | 简单中文基本可用，专名/数字会错 | ✅ **默认推荐**：跑通体验的最佳平衡 |
| small | `ggml-small.bin` | 465 MiB | ~700 MB–1 GB | 约 1–2× 实时 | 明显更稳 | P1 可选，首期不默认 |
| medium / large | `ggml-medium.bin` / `ggml-large-v3.bin` | ≥1.4 GB | ≥2 GB | CPU 太慢 | 好 | 本期明确不支持 |
| `*.en` 系列 | `ggml-base.en.bin` 等 | 同量级 | 同量级 | 略快 | **不支持中文** | ❌ 不要用 |
| `*-q8_0` 量化 | 如 `ggml-base-q8_0.bin` | 稍大/近似 | 近似 | 近似 | 近似 | P1 可评估，跑通阶段不必要 |

**确切下载 URL**（已实测 HEAD 200；`resolve/main` 会 302 到 HF CDN，`curl -L` 跟随即可）：

```
https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin   # 77,691,713 B
https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin    # 147,951,465 B  ← 默认
https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin   # 487,601,967 B
镜像兜底：把 huggingface.co 替换为 hf-mirror.com 即可（同一路径）
```

**中文提示**：`.bin` 是 whisper.cpp 经典 ggml 格式，`whisper-rs-sys` 内置的 whisper.cpp 直接支持，无需转换。

### C1.3 模型分发策略（跑通阶段：快 + 诚实）

| 方案 | 优点 | 代价 | 本期 |
| --- | --- | --- | --- |
| 随包内置 base | 开箱即用 | deb/AppImage +141 MiB，构建慢，升级包体翻倍 | ❌ 不做 |
| 首次启动后台自动下载 | 用户无感 | 首次启动即联网（违背"离线优先"叙事）、失败面大、进度/续传复杂 | ❌ 不做 |
| **设置页一键下载 + 手动指定路径** | 实现快（curl 子进程）、用户知情、失败可诊断、不联网也能用已有模型 | 用户需点一次按钮 | ✅ **采用** |

落地细节：

- 默认落盘目录：`<app_data_dir>/models/ggml-base.bin`；`whisper_load_model(path = null)` 自动探测该路径，存在即加载。
- 一键下载：`curl -L --fail --retry 3 -o <tmp>` 子进程（写 `.part` 临时文件，完成后原子 `rename`），每 300 ms 轮询文件大小，通过 `whisper://download-progress` 事件推送 `{model, downloaded, total, percent}`；总大小优先用 HTTP `Content-Length`（HEAD `-I -L`），失败回退硬编码表。
- 手动路径：设置页用现有 `dialog:allow-open` 权限选 `.bin`，把绝对路径传给 `whisper_load_model(path)`；后端校验文件存在且扩展名为 `.bin`。
- 卸载：`whisper_unload_model` 释放 `WhisperContext`，释放约 200–400 MB 内存。

⚠️ **编译坑位（已实测）**：本机 `libclang` 只有 `libclang.so.1 -> libclang-18.so.18`，没有 `libclang.so`，bindgen 可能报 "Unable to find libclang"。在 `src-tauri/.cargo/config.toml` 显式指定：

```toml
[env]
LIBCLANG_PATH = { value = "/usr/lib/llvm-18/lib", force = false }
```

若仍失败，兜底顺序：① `WHISPER_DONT_GENERATE_BINDINGS=1 cargo build --release`（使用 crate 自带 bindings）；② 用 whisper.cpp CLI 先验证模型/音频链路（见 C8 降级路径）；③ 退到 `whisper-rs = "=0.15.1"`（vendored 更老但更保守）。

---

## C2. 增量能力设计

### C2.1 新增 IPC 命令一览（不改既有 9 个命令）

| 命令 | 参数 | 返回 | P0/P1 | 说明 |
| --- | --- | --- | --- | --- |
| `whisper_get_status` | — | `WhisperModelStatus` | **P0** | 查询加载状态/模型名/路径/whisper.cpp 版本；不阻塞（用 `try_lock`） |
| `whisper_load_model` | `path: Option<String>` | `WhisperModelInfo` | **P0** | `null` = 默认 `models/ggml-base.bin`；同路径重复调用复用上下文；**在 `spawn_blocking` 内加载** |
| `whisper_unload_model` | — | `()` | **P0** | 释放上下文与内存 |
| `whisper_download_model` | `model: String`（`tiny`/`base`） | `WhisperModelInfo` | **P0** | curl 子进程下载；进度走 `whisper://download-progress` 事件；已存在则校验大小后跳过 |
| `whisper_transcribe_wav` | `wav: ByteArray<Vec<u8>>`, `language: Option<String>` | `WhisperTranscription` | **P0** | 接收 JS 生成的 16 kHz/mono/s16 WAV；可选 `persist: bool` 落盘供复现 |
| `whisper_transcribe_file` | `path: String`, `language: Option<String>` | `WhisperTranscription` | **P0** | 转写磁盘 WAV（系统声音 / 用户选择的样例）；内部统一走 `transcribe_wav_samples` |
| `whisper_transcribe_pcm16` | `pcm: ByteArray<Vec<i16>>`, `sampleRate: u32` | `WhisperTranscription` | P1 | 内存 PCM 直传，供后续流式/其他来源复用 |
| `whisper_list_models` | — | `Vec<WhisperModelInfo>` | P1 | 列出 `models/` 下已下载文件及大小 |

事件（Tauri `app.emit` → 前端 `listen`）：

| 事件名 | 载荷 | P0/P1 |
| --- | --- | --- |
| `whisper://download-progress` | `{ model, downloaded, total, percent }` | **P0** |
| `whisper://transcribe-progress` | `{ stage: "encode"|"decode", percent }` | P1（segment callback） |

新增错误变体：`AppError::Whisper(String)` → `kind() = "whisper"`，消息中文（如"本地转写失败：模型文件不存在"）。前端 `ipc.ts` 的 `errorMessage()` 无需改动即可识别。

### C2.2 Web Speech 与 whisper 共存策略（推荐：双轨）

| 方案 | 体验 | 隐私 | 结论 |
| --- | --- | --- | --- |
| 只用 Web Speech | 实时、零延迟 | Chrome 会联网上传音频；Linux WebKitGTK 多不可用 | ❌ 正是要解决的痛点 |
| 只用 whisper 整段转写 | 停止后等 5–30 s 才出字，无实时反馈 | 真离线 | 可，但体验回退 |
| **实时预览 + 离线终稿覆盖** | 有字即显（若浏览器支持）；停止后 whisper 重转写并**覆盖**为终稿 | 预览可能联网（UI 明示），终稿 100% 本机 | ✅ **推荐** |

具体行为：

1. 录音中：`Recorder.tsx` 现有 Web Speech / 演示逻辑**完全保留**，界面标注「实时预览（浏览器可能联网）」；Linux 无 Web Speech 时仍进演示模式，但提示语改为"演示预览将在结束后由本地模型转写替换"。
2. 停止后：若 `status.state === 'ready'` 且本次有真实 PCM → 调用 `whisper_transcribe_wav`，把返回的片段映射为 `TranscriptSegment[]`，**替换** `segmentsRef.current`，再调用现有 `generateSummary` / `generateTodos` / `buildMindMap` 生成终稿。
3. 失败或模型未就绪：保留原实时/演示文本，toast 明确"本地转写未执行：模型未加载 / 转写失败，已保留预览文本"。**绝不静默伪装成本地结果**。
4. 设置页开关 `transcription.realtimePreview`（默认 `true`）：关闭后录音中不显示 Web Speech 结果，只保留波形与计时，停止后纯 whisper 出稿。

**体验取舍坦诚说明**：whisper 是整段离线转写，不是流式；"边说边出字"仍由 Web Speech 提供，本地模型负责最终准确性与离线可交付性。

### C2.3 音频如何交给 whisper（关键链路）

| 来源 | 现有产物 | P0 转换路径 | 目标规格 |
| --- | --- | --- | --- |
| 麦克风（前端） | `MediaRecorder` → webm/opus Blob（仅内存） | **新增 PCM 旁路**：在现有 `AudioContext` 上用 `ScriptProcessorNode(4096,1,1)` 从同一 `source` 旁路采集 Float32（接零增益节点避免回授），停止时 JS 线性插值降采样 + 量化为 s16，拼 44 字节 WAV 头 | 16 kHz / mono / s16le WAV |
| 系统声音（桌面） | `parec`/`ffmpeg` 写 44.1 kHz stereo WAV 到 `<data_dir>/audio/system-*.wav` | Rust 侧 `hound` 读 s16 → 声道求平均 → 线性插值降采样到 16 kHz | 16 kHz / mono / f32 → whisper |
| 用户样例 | 任意 WAV（如 `samples/jfk.wav`） | `whisper_transcribe_file` 直接读；非 16 kHz 由同一 Rust 转换函数处理 | 同上 |

**为什么不在 Rust 侧解码 webm/opus**：WebKitGTK 的 GStreamer 后端对 `audio/webm;codecs=opus` 的 `decodeAudioData` 支持不稳定，引入 `symphonia`/ffmpeg 解码又要新增依赖或系统约束；PCM 旁路使用 `ScriptProcessorNode`（虽已 deprecated 但在 Chromium/WebKitGTK 均可用），**不改现有 MediaRecorder 回放链路**，是最小侵入且最可验证的路径。

IPC 二进制传输用 Tauri 2 内置的 `tauri::ipc::ByteArray<Vec<u8>>`，前端直接传 `Uint8Array`，避免 JSON 逐元素序列化膨胀。

JS WAV 编码要点（放在 `src/lib/audio.ts`）：

```ts
// srcRate 通常为 48000，target = 16000；ratio = srcRate / 16000
// 每 target 采样点取 [i*ratio, (i+1)*ratio) 区间均值（盒式降采样，抗混叠优于直接抽点）
// 样本 = clamp(round(f * 32767), -32768, 32767) → DataView.setInt16(..., true)
// 头：RIFF/WAVE/fmt (PCM, 1ch, 16000, 32000 B/s, blockAlign 2, bits 16) + data
```

Rust 侧统一转换（`src-tauri/src/whisper/audio.rs`）：`wav_bytes_to_mono_f32(&[u8]) -> AppResult<Vec<f32>>`，用 `hound::WavReader` 读样本 → 多声道平均 → 若 `spec.sample_rate != 16000` 线性插值重采样 → 返回 f32（whisper 要求 16 kHz mono f32）。

### C2.4 AppState 如何持有 whisper 上下文（线程安全 / 懒加载 / 不阻塞 UI）

```rust
// src-tauri/src/state.rs 增量（原有字段保持不动）
pub struct WhisperRuntime {
    pub context: whisper_rs::WhisperContext, // Send，但非 Sync → 必须包进 Mutex
    pub model_path: String,
    pub model_name: String,
}

pub struct AppState {
    pub data_dir: PathBuf,
    pub cache_loaded: bool,
    pub audio_capture: Mutex<Option<AudioCaptureProcess>>,
    // ↓ 新增
    pub whisper: Mutex<Option<WhisperRuntime>>,   // 全局单例，推理天然串行
    pub whisper_loading: AtomicBool,              // 供 get_status 快速判断，不等锁
}
```

约定：

1. **懒加载**：应用启动只建空槽，不加载模型（启动快、内存省）。首次 `load` 或 `transcribe_*` 时加载。
2. **不阻塞 UI**：`#[tauri::command] async fn ...` 内部把「模型加载 / WAV 解码 / `state.full()`」整体放进 `tauri::async_runtime::spawn_blocking`，`.await` 的是 JoinHandle，不是 CPU 工作。
3. **锁的粒度**：`spawn_blocking` 闭包内才 `lock()`，锁覆盖整个推理过程（保证同一时刻只有一次推理，避免 CPU 抢核）；**锁内不做 IO await、不 emit**。命令返回前锁已释放。
4. **状态查询零等待**：`whisper_get_status` 用 `try_lock()`，拿不到锁就返回 `{state:"busy"}`，不让 UI 卡住。
5. **内存**：base 上下文约 200–400 MB，5 核 6.9 GB 可用内存充足；卸载即时释放。长音频（>10 min）P0 不切片，P1 再加分段转写。

### C2.5 前端 UI 改动（最小注入，不改布局结构）

**设置页**（`src/components/Settings.tsx`）：把现有两个「离线本地模型（即将支持）」占位按钮替换为一个真实卡片——

| 元素 | 行为 |
| --- | --- |
| 模型状态 chip | `未加载 / 加载中 / 就绪 / 忙 / 错误`，来自 `whisper_get_status` |
| 模型选择 | tiny / base / small 单选（默认 base，标注大小与中文效果） |
| 「下载模型」按钮 | 调 `whisper_download_model`，监听进度事件显示进度条；完成后自动 `whisper_load_model` |
| 「选择本地模型」按钮 | `dialog.open` 选 `.bin` → `whisper_load_model(path)` |
| 「卸载模型」按钮 | `whisper_unload_model` |
| 「测试转写」按钮 | 选一个 WAV → `whisper_transcribe_file` → 展示文本/片段数（工程师验收入口） |
| 实时预览开关 | `transcription.realtimePreview`，默认开，附"预览可能联网"说明 |

**录音页**（`src/components/Recorder.tsx`）：

| 元素 | 行为 |
| --- | --- |
| 控制卡片副标题 | 改为"实时预览 · 结束后本地模型转写终稿" |
| 隐私卡片 | 占位按钮改为跳设置页；文案区分"预览可能联网 / 终稿纯本机" |
| 停止后状态条 | `finishing` 阶段细分：`正在停止录音…` → `本地转写中（约 5–30 秒）…` → Toast「本地转写完成：N 段」 |
| 转写列表头部 | 展示来源标记：`本地模型` / `浏览器预览` / `演示`，让用户知道当前文本来自哪里 |
| 降级提示 | 模型未就绪/转写失败时明确文案，不假装离线成功 |

**类型/IPC**：`src/types.ts` 增加 `WhisperModelStatus` / `WhisperTranscription` / `WhisperSegment` / `settings.transcription`；`src/lib/ipc.ts` 的 `desktop` 对象追加 5–7 个封装方法（`call` / `callSafe` 语义不变）。

---

## C3. 文件列表与相对路径

| 文件 | 新增/修改 | 职责 |
| --- | --- | --- |
| `src-tauri/Cargo.toml` | 修改 | 加 `whisper-rs =0.16.0`（无 features）、`hound =3.5.1`；MSRV 改 1.88 |
| `src-tauri/.cargo/config.toml` | **新增** | `LIBCLANG_PATH=/usr/lib/llvm-18/lib`，解决 bindgen 找不到 libclang |
| `src-tauri/build.rs` | 不改动 | 保持 tauri-build 现状 |
| `src-tauri/src/lib.rs` | 修改 | `generate_handler!` 追加 6–7 个 whisper 命令；其余注册不动 |
| `src-tauri/src/error.rs` | 修改 | 新增 `AppError::Whisper` + `kind()="whisper"` |
| `src-tauri/src/state.rs` | 修改 | `AppState` 加 `whisper: Mutex<Option<WhisperRuntime>>`、`whisper_loading: AtomicBool`，定义 `WhisperRuntime` |
| `src-tauri/src/commands/mod.rs` | 修改 | `pub mod whisper;` + `pub use whisper::{...}` + 新增共享 payload struct |
| `src-tauri/src/commands/whisper.rs` | **新增** | 7 个 IPC 命令实现（状态/加载/卸载/下载/三种转写）；`spawn_blocking` 与事件发射 |
| `src-tauri/src/whisper/mod.rs` | **新增** | 本地推理模块汇总 |
| `src-tauri/src/whisper/runtime.rs` | **新增** | `load/unload/get_status`、默认模型路径解析、参数构造（`n_threads=4`, `lang`, `translate=false`） |
| `src-tauri/src/whisper/audio.rs` | **新增** | `wav_bytes_to_mono_f32`（hound 读 + 声道合并 + 重采样） |
| `src-tauri/src/whisper/model.rs` | **新增** | 模型常量表（URL / 文件名 / 期望大小）、curl 下载器、进度事件、原子落盘 |
| `src-tauri/examples/whisper_smoke.rs` | **新增** | **最小 demo**：命令行传模型路径 + WAV 路径，直接调 whisper-rs 输出片段（不依赖 Tauri/GUI） |
| `src/lib/ipc.ts` | 修改 | `desktop.*` 追加 whisper 命令封装；事件监听 helper |
| `src/lib/audio.ts` | 修改 | `RecorderEngine` 加 PCM 旁路采样、`getWavBytes()`、`pcmToWav()`；Web Speech 逻辑保留 |
| `src/types.ts` | 修改 | 新增 whisper 相关类型与 `AppSettings.transcription` |
| `src/components/Recorder.tsx` | 修改 | 停止后离线转写覆盖、来源标记、进度/降级提示 |
| `src/components/Settings.tsx` | 修改 | 本地模型管理卡片（下载/选择/加载/卸载/测试） |
| `docs/system_design.md` | 修改 | 本 Part C + Q2 决策更新 |
| `docs/whisper-class-diagram.mermaid` | **新增** | 类图（从 Part C 抽取） |
| `docs/whisper-sequence-diagram.mermaid` | **新增** | 时序图（从 Part C 抽取） |

> 既有 `audio.rs` / `storage.rs` / `system.rs` / 9 个命令的语义 `0 改动`；`Recorder.tsx` 只在 `handleStop` 与文案处增补，录音/暂停/取消流程保留。

---

## C4. 数据结构与接口

### C4.1 IPC 命令签名（Tauri 2，`#[tauri::command]`）

| 命令 | Rust 签名（省略 `AppHandle` 注入） | 前端调用示例 |
| --- | --- | --- |
| `whisper_get_status` | `() -> AppResult<WhisperModelStatus>` | `call<WhisperModelStatus>('whisper_get_status')` |
| `whisper_load_model` | `(path: Option<String>) -> AppResult<WhisperModelInfo>` | `call('whisper_load_model', { path: null })` |
| `whisper_unload_model` | `() -> AppResult<()>` | `callVoidSafe('whisper_unload_model')` |
| `whisper_download_model` | `(model: String) -> AppResult<WhisperModelInfo>` | `call('whisper_download_model', { model: 'base' })` |
| `whisper_transcribe_wav` | `(wav: tauri::ipc::ByteArray<Vec<u8>>, language: Option<String>, persist: Option<bool>) -> AppResult<WhisperTranscription>` | `call('whisper_transcribe_wav', { wav: uint8Array, language: 'zh', persist: true })` |
| `whisper_transcribe_file` | `(path: String, language: Option<String>) -> AppResult<WhisperTranscription>` | `call('whisper_transcribe_file', { path, language: 'zh' })` |
| `whisper_transcribe_pcm16` (P1) | `(pcm: ByteArray<Vec<i16>>, sampleRate: u32, language: Option<String>) -> AppResult<WhisperTranscription>` | — |

所有返回沿用现有约定：`Result<T, AppError>`，错误序列化为 `{ kind, message }`，前端 `ipc.ts` 统一转中文；**不引入新的响应包装**。

### C4.2 关键 struct（Rust ↔ TS 一一对应，serde `rename_all = "camelCase"`）

```rust
/// 模型状态（whisper_get_status 返回）
pub struct WhisperModelStatus {
    pub state: String,              // "unloaded" | "loading" | "ready" | "busy" | "error"
    pub model_path: Option<String>,
    pub model_name: Option<String>, // "tiny" | "base" | "small" | "custom"
    pub whisper_cpp_version: String,
    pub message: String,
}

/// 模型信息（load / download 返回）
pub struct WhisperModelInfo {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
}

/// 转写片段：时间戳以毫秒暴露，前端直接 ÷1000 得 offset
pub struct WhisperSegmentPayload {
    pub start_ms: u64,              // whisper 原生时间戳（百分秒）× 10
    pub end_ms: u64,
    pub text: String,
}

/// 完整转写结果
pub struct WhisperTranscription {
    pub text: String,               // 全文拼接
    pub segments: Vec<WhisperSegmentPayload>,
    pub language: String,           // 实际使用的语言，如 "zh"
    pub duration_ms: u64,           // 音频总时长
    pub model: String,              // 用的模型名，便于前端标注来源
}
```

```ts
// src/types.ts 增量
export interface WhisperSegment { startMs: number; endMs: number; text: string }
export interface WhisperTranscription {
  text: string; segments: WhisperSegment[]; language: string; durationMs: number; model: string;
}
export interface WhisperModelStatus {
  state: 'unloaded' | 'loading' | 'ready' | 'busy' | 'error';
  modelPath: string | null; modelName: string | null; whisperCppVersion: string; message: string;
}
export interface WhisperModelInfo { name: string; path: string; sizeBytes: number }
```

**片段映射**（前端 `Recorder.tsx`）：`WhisperSegmentPayload[] → TranscriptSegment[]`，`id = uid('seg')`，`speaker = 当前选中说话人`，`offset = start_ms / 1000`，`time = formatTime(offset)`。注意：whisper 的 segment **不是说话人分离**，P0 全部标为当前说话人并在 UI 明示。

---

## C5. 调用流程（Mermaid 时序图）

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant UI as Settings / Recorder (React)
    participant AE as RecorderEngine (audio.ts)
    participant DB as DesktopBridge (ipc.ts)
    participant CMD as Rust whisper 命令
    participant RT as WhisperRuntime (Mutex)
    participant WH as whisper-rs (CPU)
    participant FS as 本地文件系统

    Note over UI,CMD: ⓪ 准备：下载并加载本地模型（设置页，一次性）
    U->>UI: 选择 base（141 MiB）并点击「下载模型」
    UI->>DB: whisper_download_model({model:'base'})
    DB->>CMD: invoke
    CMD->>FS: curl -L 下载到 models/ggml-base.bin.part
    loop 每 300ms
        CMD-->>UI: emit whisper://download-progress {downloaded,total,percent}
    end
    CMD->>FS: rename(.part → ggml-base.bin)
    CMD-->>UI: WhisperModelInfo
    UI->>DB: whisper_load_model({path:null})
    DB->>CMD: invoke
    CMD->>CMD: spawn_blocking → WhisperContext::new_with_params
    CMD->>RT: 写入 Mutex<Option<WhisperRuntime>>
    CMD-->>UI: state = ready

    Note over UI,WH: ① 录音中：现有链路不变（Web Speech 仅作实时预览）
    U->>UI: 点击「开始听记」
    UI->>AE: start(onLevel) —— 既有 MediaRecorder + AnalyserNode
    AE->>AE: 旁路 ScriptProcessorNode 采集 PCM Float32
    AE-->>UI: 实时波形 / Web Speech 预览片段（标注「预览」）

    Note over UI,FS: ② 录音结束 → 生成 16kHz 单声道 WAV
    U->>UI: 点击「结束并生成纪要」
    UI->>AE: stop()
    AE->>AE: 盒式降采样 48k→16k + f32→s16 + 44B WAV 头
    AE-->>UI: getWavBytes() → Uint8Array

    Note over UI,WH: ③ 本地转写（spawn_blocking，UI 显示进度）
    UI->>DB: whisper_transcribe_wav({wav, language:'zh', persist:true})
    DB->>CMD: invoke (ByteArray)
    CMD->>CMD: spawn_blocking
    CMD->>CMD: hound 读 WAV → 声道平均 → 16k f32
    CMD->>RT: lock() 取出 WhisperContext（串行推理）
    CMD->>WH: create_state() + full(params: n_threads=4, lang=zh, translate=false)
    WH-->>CMD: segments (start/end 为百分秒)
    CMD->>CMD: ×10 → startMs/endMs，拼 text
    CMD-->>UI: WhisperTranscription {text, segments, model:'base'}

    Note over UI,FS: ④ 回填终稿 → 复用既有 nlp.ts → 落盘
    UI->>UI: segments 映射为 TranscriptSegment[]（覆盖预览）
    UI->>UI: generateSummary() / generateTodos() / buildMindMap()
    UI-->>U: Toast「本地转写完成（base，N 段）」
    UI->>DB: onFinish(record) → 既有 write_text_file / records.json
    DB->>FS: 写入应用数据目录
    FS-->>UI: ok

    Note over CMD,WH: 失败分支：模型未就绪 / 解码失败
    CMD-->>UI: {kind:'whisper', message:'…'}
    UI->>UI: 保留预览文本 + 明确 toast「本地转写未执行」
```

---

## C6. 任务列表（按依赖顺序，P0/P1 区分）

> 遵循硬约束：≤5 个任务；每个任务 ≥3 个文件；按模块/层次分组；T01 为基础设施。

### T01 · 基础设施与最小推理内核跑通（P0）

- **文件**：`src-tauri/Cargo.toml`、`src-tauri/.cargo/config.toml`（新增）、`src-tauri/src/error.rs`、`src-tauri/src/state.rs`、`src-tauri/src/whisper/mod.rs`（新增）、`src-tauri/src/whisper/runtime.rs`（新增）、`src-tauri/examples/whisper_smoke.rs`（新增）
- **依赖**：无
- **交付物**：`cargo build --release` 通过；下载 `ggml-tiny.bin` 后 `cargo run --release --example whisper_smoke -- <model> <jfk.wav>` 在终端**真实输出英文文字与时间戳**。
- **验收点**：bindgen/libclang 问题解决；`WhisperContext` 能加载 ggml 模型；`state.full()` 能跑完；`WHISPER_CPP_VERSION` 可打印。

### T02 · 模型生命周期与 IPC（P0）

- **文件**：`src-tauri/src/commands/whisper.rs`（新增）、`src-tauri/src/whisper/model.rs`（新增）、`src-tauri/src/commands/mod.rs`、`src-tauri/src/lib.rs`、`src/lib/ipc.ts`
- **依赖**：T01
- **交付物**：`whisper_get_status` / `whisper_load_model` / `whisper_unload_model` / `whisper_download_model` 可用；设置页尚未改，先用 Tauri devtools/CLI invoke 验证：一键下载 base 有进度事件、加载后 `state=ready`、卸载后内存回落。
- **验收点**：模型文件落在 `<data_dir>/models/`；curl 失败有中文错误；重复加载不重建上下文。

### T03 · 音频到 WAV 与转写 IPC（P0）

- **文件**：`src/lib/audio.ts`（PCM 旁路 + `pcmToWav` + `getWavBytes`）、`src-tauri/src/whisper/audio.rs`（新增）、`src-tauri/src/commands/whisper.rs`、`src-tauri/src/lib.rs`、`src/lib/ipc.ts`
- **依赖**：T01、T02
- **交付物**：`whisper_transcribe_wav` / `whisper_transcribe_file` 可用；命令行对 `jfk.wav` 转写出文本；前端录 10 秒音能拿到合法 WAV 并转写。
- **验收点**：WAV 头可被 `hound` 打开；48k→16k 后时长正确；推理期间 UI 不冻结（`spawn_blocking` 生效）。

### T04 · 前端端到端集成（P0）

- **文件**：`src/components/Recorder.tsx`、`src/components/Settings.tsx`、`src/types.ts`、`src/lib/ipc.ts`、`src/lib/audio.ts`
- **依赖**：T02、T03
- **交付物**：设置页可下载/加载/卸载/测试模型；录音结束自动触发本地转写并覆盖终稿；来源标记与失败降级文案齐备；`npm run build && npm run tauri build` 产出 deb/AppImage。
- **验收点**：**端到端验收**：麦克风说一句中文 → 停止 → 出现真实中文转写 → summary/todos 基于转写生成；`jfk.wav` 文件转写路径可用。

### T05 · 验收、文档与体验优化（P1）

- **文件**：`docs/system_design.md`、`README.md`、`src-tauri/src/commands/whisper.rs`、`src-tauri/src/whisper/runtime.rs`、`src/components/Recorder.tsx`
- **依赖**：T04
- **交付物**：验收记录（速度/内存/效果实测值）；可选模型 small；`whisper://transcribe-progress`；实时预览开关 UI；中文效果调参（`initial_prompt`、去重、长音频分段）；README 离线边界更新。
- **验收点**：P1 项均不影响 P0 主链路回退。

### 任务依赖图

```mermaid
graph LR
    T01["T01 基础设施 + 推理内核<br/>P0"] --> T02["T02 模型/IPC<br/>P0"]
    T01 --> T03["T03 音频→WAV→转写<br/>P0"]
    T02 --> T04["T04 前端端到端<br/>P0"]
    T03 --> T04
    T04 --> T05["T05 验收与优化<br/>P1"]
```

---

## C7. 依赖包

### Rust crates（`src-tauri/Cargo.toml`）

```toml
whisper-rs = { version = "=0.16.0", default-features = false }  # 核心；不开任何 GPU feature
hound = "=3.5.1"                                                # WAV 读取/写入
# 传递依赖 whisper-rs-sys 0.15.0（vendored whisper.cpp，MSRV 1.88）
```

### npm 包

**本期无需新增 npm 包**（事件监听用 `@tauri-apps/api` 已有 `listen`，二进制传输用已有 `@tauri-apps/api/core` 的 `invoke`）。

### 系统 / 工具（无需 apt 安装，本机已具备）

| 项 | 状态 | 用途 |
| --- | --- | --- |
| `cmake >= 3.16` | ✅ 3.28.3 | 构建 vendored whisper.cpp / ggml |
| `g++ / clang` | ✅ g++ 13.3 / clang 18 | C++ 编译 + bindgen |
| `libclang` | ⚠️ 有 `.so.1` 无 `.so` | 设 `LIBCLANG_PATH=/usr/lib/llvm-18/lib`（或可选 `apt install libclang-dev`） |
| `curl` | ✅ | 模型下载器（P0，零 Rust 新依赖） |
| `ffmpeg` / `parec` | ✅ | 系统声音录制与样例 WAV 生成（不新增依赖） |
| `reqwest` / `tokio` | ❌ 不引入 | P0 不用；下载用 curl，异步用 Tauri 自带 `async_runtime` |

### 模型文件

| 模型 | URL | 大小 | 用途 |
| --- | --- | --- | --- |
| tiny | `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin` | 77,691,713 B | 冒烟测试 |
| **base（默认）** | `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin` | 147,951,465 B | 跑通体验 |
| small（P1） | `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin` | 487,601,967 B | 效果升级 |

镜像兜底：`hf-mirror.com/ggerganov/whisper.cpp/resolve/main/...`（同路径）。

---

## C8. 风险与诚实边界

| 风险 / 边界 | 事实与预期 | 应对 |
| --- | --- | --- |
| **CPU 转写速度** | 5 核 AVX2、4 线程估计：tiny ≈ 6–10× 实时（10 s 音频约 1–2 s），base ≈ 3–6× 实时（10 s 音频约 2–4 s，60 s 音频约 10–20 s），small ≈ 1–2× 实时。**这是估计值，需用 T01/T03 实测替换** | UI 明示"约 5–30 秒"，不用"实时"字样；`n_threads=4` 可调 |
| **中文效果** | base 对清晰普通话短句基本可用；专名、数字、方言、多人重叠、远场噪声易错；**不与云端大模型比准确率** | UI 标注模型名；保留人工编辑入口（既有 RecordDetail 可改文本，若没有则 P1 加） |
| **首次编译耗时** | whisper.cpp C++ + bindgen 首次约 **3–8 分钟**（本机 5 核）；后续增量快 | 先跑 `examples/whisper_smoke` 单独验证，避免 GUI 全量重编；缓存 target |
| **模型下载体积** | base 141 MiB / tiny 74 MiB / small 465 MiB；首次下载依赖 HF 可达 | 不随包内置；进度可见；失败给 `hf-mirror.com` 提示；已下载文件复用 |
| **无说话人分离** | whisper segment ≠ diarization；P0 全部标记为当前说话人 | UI 明示"说话人需手动修正"（现有功能保留） |
| **非流式** | 本地模型只在录音结束后整段转写；实时反馈仍靠 Web Speech | 文案区分"实时预览"与"本地终稿" |
| **Web Speech 隐私** | 预览在 Chrome 下仍可能联网上传音频 | 设置页开关可关预览；隐私文案如实分述 |
| **演示模式无真实音频** | 无麦克风时只有 DEMO_LINES 文本，whisper 无可转写内容 | 演示模式不调用 whisper，明确 toast；验收必须用真实录音或样例 WAV |
| **内存** | base 推理期RSS 约 200–400 MB；small 约 700 MB–1 GB | 6.9 GB 可用足够；提供卸载按钮 |
| **平台** | 本机只验证 Ubuntu 24.04 x86_64；macOS/Windows 的 feature 与路径需另行适配 | 本期只承诺 Linux；其他平台不虚构能力 |
| **长音频** | P0 不切片，>10 min 音频内存与耗时线性增长 | P1 做 30–60 s 分段 + 上下文接续 |

### 降级路径（若 whisper-rs 编译卡住）

1. **bindgen 报错** → 按 C1.3 设 `LIBCLANG_PATH`；仍失败用 `WHISPER_DONT_GENERATE_BINDINGS=1 cargo build --release`（crate 自带 bindings）。
2. **CMake/链接报错** → 确认 `cmake`/`g++` 版本；清理 `target/` 后重试；临时去掉 `openmp` 等可选 feature。
3. **Rust 绑定整体不通** → 先用 whisper.cpp CLI 证明链路：`cmake -B build && cmake --build build -j4 --config Release && ./build/bin/whisper-cli -m ggml-tiny.bin -f samples/jfk.wav -t 4 -l en`，确认模型与 CPU 推理可用后，再回退 crate 到 `whisper-rs = "=0.15.1"` 重试。
4. **HF 下载失败** → 切换 `hf-mirror.com`；或手动下载 `.bin` 到 `<data_dir>/models/` 后用"选择本地模型"路径加载（**这条永远可用**，是最终兜底）。

---

## C9. 待明确事项（附架构师建议默认值，可直接拍板）

| # | 问题 | 选项 | 建议默认值 | 理由 |
| --- | --- | --- | --- | --- |
| Q1 | 默认模型选哪个？ | tiny / **base** / small | **base** | tiny 中文不可用；small 太慢太大；base 平衡 |
| Q2 | 模型分发方式？ | 随包内置 / 启动自动下载 / **一键下载+手动路径** | **一键下载+手动路径** | 快、诚实、体积可控、离线可用 |
| Q3 | Web Speech 实时预览是否保留？ | 保留（默认开）/ 保留但默认关 / 移除 | **保留且默认开**，设置可关、文案标注联网 | 不破坏现有体验，用户可选纯离线 |
| Q4 | 转写触发时机？ | **停止后自动覆盖** / 手动按钮触发 / 两者 | **停止后自动覆盖**，失败保留预览 | 最少操作即可看到真实结果 |
| Q5 | 推理线程数？ | 2 / **4** / 5 | **4** | 5 核留 1 核给 UI，实测可调 |
| Q6 | P0 是否支持 small / 量化模型？ | 支持 / **不支持** | **不支持**（列表显示但标"后续"） | 控制范围，先跑通 |
| Q7 | 模型未加载时录音结束怎么办？ | 阻断保存 / **保留预览+提示** | **保留预览+明确提示** | 不丢用户数据，诚实降级 |
| Q8 | demo 模式是否调用 whisper？ | 调用 / **不调用** | **不调用**（无真实音频） | 避免"假离线转写"误导 |

> 以上 8 项若无异议，工程师可直接按建议默认值实施，无需二次确认。

### 类图（同步抽取至 `docs/whisper-class-diagram.mermaid`）

```mermaid
classDiagram
    class AppState {
        +PathBuf data_dir
        +Mutex audio_capture
        +Mutex whisper
        +AtomicBool whisper_loading
        +new(data_dir) AppState
    }
    class WhisperRuntime {
        +WhisperContext context
        +String model_path
        +String model_name
    }
    class WhisperModelStatus {
        +String state
        +String model_path
        +String model_name
        +String whisper_cpp_version
        +String message
    }
    class WhisperTranscription {
        +String text
        +Vec~WhisperSegmentPayload~ segments
        +String language
        +u64 duration_ms
        +String model
    }
    class WhisperSegmentPayload {
        +u64 start_ms
        +u64 end_ms
        +String text
    }
    class WhisperCommands {
        +whisper_get_status() WhisperModelStatus
        +whisper_load_model(path) WhisperModelInfo
        +whisper_unload_model() void
        +whisper_download_model(model) WhisperModelInfo
        +whisper_transcribe_wav(wav, language) WhisperTranscription
        +whisper_transcribe_file(path, language) WhisperTranscription
    }
    class WhisperRuntimeService {
        +ensure_loaded(app, path) AppResult
        +unload(app) void
        +transcribe(app, samples, language) WhisperTranscription
        +default_model_path(app) PathBuf
    }
    class WhisperAudioUtil {
        +wav_bytes_to_mono_f32(bytes) Vec~f32~
        +resample_linear(input, from, to) Vec~f32~
    }
    class ModelDownloader {
        +download(app, model) WhisperModelInfo
        +emit_progress(app, downloaded, total) void
        +MODEL_TABLE
    }
    class RecorderEngine {
        -Float32Array[] pcm_chunks
        +start(onLevel, includeSystem) RecorderStartResult
        +stop() string
        +getWavBytes() Uint8Array
        +pcmToWav(chunks, srcRate) Uint8Array
    }
    class DesktopBridge {
        +call(cmd, args) Promise
        +whisperStatus() Promise
        +whisperLoad(path) Promise
        +whisperTranscribeWav(wav, lang) Promise
    }
    class Recorder {
        +handleStop() void
        +applyWhisperResult(result) void
    }
    class Settings {
        +modelStatus
        +handleDownload() void
        +handleLoadModel() void
        +handleTestTranscribe() void
    }

    AppState "1" *-- "0..1" WhisperRuntime : Mutex 持有
    WhisperCommands --> WhisperRuntimeService : 调用(spawn_blocking)
    WhisperCommands --> ModelDownloader : 下载
    WhisperCommands --> WhisperAudioUtil : 解码 WAV
    WhisperRuntimeService --> WhisperRuntime : 加锁读写
    WhisperRuntimeService --> WhisperTranscription : 产出
    WhisperTranscription "1" *-- "n" WhisperSegmentPayload : 包含
    Recorder --> RecorderEngine : PCM 旁路
    Recorder --> DesktopBridge : 转写请求
    Settings --> DesktopBridge : 模型管理
    DesktopBridge --> WhisperCommands : Tauri invoke
```
