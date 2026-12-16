# 听记 ListenRecord · 三平台 CI / small 加速 / 长音频分段 增量设计

> 角色：高见远（Gao）· Architect　|　类型：**增量设计 + 本地实测**　|　基线：`docs/system_design.md` Part A/B/C、`docs/simplify-design-and-review.md`
> 目标：**务实可落地**——凡本环境能验证的均已真实执行（联网 HEAD、模型下载、真实转写、速度基准、IPC 序列化代价）；不能验证的（跨平台 runner 产物）明确标注"配置就绪，需 push 后由 runner 产出"。
> 本报告落盘：`docs/ci-small-segment-design.md`；配套图：`docs/ci-small-segment-class.mermaid`、`docs/ci-small-segment-sequence.mermaid`。

---

## 0. 执行摘要（先看结论）

| 增量 | 核心决策 | 关键证据 | 诚实边界 |
| --- | --- | --- | --- |
| **① 三平台 CI** | `tauri-apps/tauri-action@v1.0.0`（引用 `@v1`），3 个 job：macOS 双架构矩阵 / Windows x64 / Linux deb+AppImage；两份工作流 `ci.yml`（只产出 artifacts）+ `release.yml`（tag 触发建 Release） | 官方 README/文档已 WebFetch 核实；本机确认 `tauri.conf.json` 仅 `["deb","appimage"]`，必须用平台配置 + `--bundles` 覆盖 | 本环境非 git 仓库、无 runner；**配置就绪，需用户 push 后由 GitHub runner 产出**。不承诺签名/公证，先 unsigned/ad-hoc |
| **② small 加速** | **默认开放 `ggml-small-q8_0.bin`（252 MiB）**；`q5_1`（181 MiB）作为"最小体积"备选；完整 small（465 MiB）仅手动指定。**不宣称量化带来提速** | 实测 3 次：q8_0 2.88s ≈ 完整 small 2.62–2.91s，q5_1 **3.29s（更慢）**；q8_0 中文质量与完整版一致，q5_1 出现「寄药」退化 | `ggml-small-q5_0.bin` **HTTP 404，官方仓库不存在**；真正的收益是体积/内存（-46%），不是速度。4 线程已是最优（实测 2/3/4/5 = 4.43/3.51/2.75/2.81s） |
| **③ 长音频分段** | **固定 30s 窗 + 2s overlap，在 `runtime.rs::transcribe_samples()` 内部做**；VAD 因需额外 silero 模型 + 本环境 URL 全部 404，降为 P2 | 实测 65s / 325s 音频：whisper.cpp 内部滑动窗口**未截断**，但边界出现分段不一致（首 21s 合并 2 段、325s 得 88 段而非 90）；速率线性 | VAD API 在 whisper-rs 0.16.0 存在但 `enable_vad()` **未设 vad_model_path 会 panic**，且官方 silero 模型 URL 实测 404 → 本期不用 |
| **R4 技术债** | **本次一并改 base64**（`Vec<u8>` number 数组 → base64 字符串） | 实测 10s WAV：number[] JSON 1,142,501 字符 / 13ms vs base64 426,668 字符 / 1ms（**2.68× 更小、13× 更快**） | 需改 2 个命令签名 + 前端封装，属内部 IPC、无外部兼容负担；~0.5 人日 |

**一句话总览**：CI 配置一次性写全待 push；small 用 q8_0 而非 q5_0/q5_1（体积降 46%、质量不掉、速度不亏）；长音频用确定性切片+重叠去重，并把 R4 的 base64 改造搭车完成，否则长录音的 IPC 会让分段收益被序列化开销吃掉。

---

# Part A · 核实与实测（本环境真实执行）

## A1 联网核实结果

| 核实项 | 结论 | 方法 / 证据 |
| --- | --- | --- |
| tauri-action 最新版本 | **v1.0.0**，推荐引用 `tauri-apps/tauri-action@v1` | WebFetch GitHub Releases latest + 官方 README（v1.0.0 tag 原文） |
| tauri-action 关键 inputs | `projectPath`、`tauriScript`、`args`、`tagName`/`releaseName`/`releaseDraft`、`uploadWorkflowArtifacts` | 官方 README inputs 全文 |
| Ubuntu 构建依赖 | `libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf` + 本文补充 cmake/libclang/gtk/fuse | Tauri 官方 GitHub 流水线文档 |
| 未签名 macOS | 官方建议配置 **ad-hoc signing identity** 避免 Apple Silicon 下载被判 "damaged" | Tauri 文档 "If you build a macOS app without an Apple signing certificate..." |
| `--bundles` | CLI 支持，且 Tauri 会按平台读取 `tauri.<platform>.conf.json` 合并配置 | WebFetch Tauri CLI Reference（`bundle` 命令 `--bundles` 选项 + "platform-specific file is looked up and merged"） |
| whisper-rs 0.16.0 VAD API | **存在**：`enable_vad(bool)`、`set_vad_model_path(Option<&str>)`、`set_vad_params(WhisperVadParams)`；`enable_vad` 未设 path 会 panic | WebFetch docs.rs `FullParams` / `WhisperVadParams` |
| whisper.cpp 版本 | vendored **1.8.3**（本机 smoke 打印确认） | `whisper_smoke` 输出 |
| 官方 silero VAD 模型 URL | 尝试 3 个候选 URL **全部 404** | 本地 `curl -I`：ggerganov/whisper.cpp 与 ggml-org/whisper-vad 下 `ggml-silero-v5.6.0.bin` / `v5.5.4.bin` |
| small 量化模型 | 官方仓库有 **q5_1 / q8_0**，**无 q5_0** | 本地 HEAD 实测（下表） |

### 模型 URL / 大小 HEAD 实测（本地 `curl -L -I`）

| 文件 | HTTP | Content-Length | 结论 |
| --- | --- | ---: | --- |
| `ggml-small-q5_0.bin` | **404** | 15 | **不存在**（用户提到的 q5_0 需纠正） |
| `ggml-small-q5_1.bin` | 200 | 190,085,487 | 可用（≈181 MiB） |
| `ggml-small-q8_0.bin` | 200 | 264,464,607 | 可用（≈252 MiB） |
| `ggml-small.bin` | 200 | 487,601,967 | 可用（≈465 MiB） |
| `ggml-base-q8_0.bin` | 200 | 81,768,585 | 可用（本期不引入，避免范围膨胀） |
| `ggml-base.bin` | 200 | 147,951,465 | 现有默认 |

下载 URL 模板（可直接写入 `MODEL_TABLE`，`resolve/main` 会 302 到 CDN，`curl -L` 跟随）：
```
https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q8_0.bin
https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-small-q8_0.bin   # 镜像兜底
```

## A2 本地实测（不是估算）

环境：5 核 / 6.8 GiB 可用 / 无 GPU / whisper.cpp 1.8.3 / 4 线程 / release 构建。
中文样例：`samples/zh-test.wav`（10.824 s，16 kHz mono）。长音频：用 `ffmpeg concat` 把该样例重复 6 次（64.944 s）与 30 次（324.720 s）生成，命令见 D6。

### A2.1 长音频基线：当前整段输入行为

| 音频 | 耗时 | 实时倍率 | 片段数 | 观察 |
| --- | ---: | ---: | ---: | --- |
| 10.82 s | 1.09 s | 9.93× | 3 | 基线正常 |
| **64.94 s** | 3.34 s | 19.42× | **16** | **未截断**，但首 21.4 s 被合并为 2 段（按 10 s 单元应为 6 段）→ 内部 30s 窗边界导致分组不一致 |
| **324.72 s** | 16.03 s | 20.25× | **88** | 30 个重复单元应得 90 段，实际 88 → 边界处少 2 段；耗时随长度线性增长且**无进度反馈** |

> **结论修正**：需求描述担心的"长音频被截断"在本样例上**未复现**——whisper.cpp 内部已有滑动窗口。真实痛点是**边界分段不一致、无逐段进度、上下文不接续**，以及超长录音时用户面对十几秒黑盒等待。显式分段的价值是**可控、可观测、可去重**，而非"修复截断"。设计文档按此诚实表述。

### A2.2 small 三变体速度 / 质量对比（真实下载 + 真实转写）

10.82 s 中文样例，每模型跑 3 次取稳定值：

| 模型 | 体积 | 耗时（3 次） | 实时倍率 | 关键句输出（暴露质量） |
| --- | ---: | --- | ---: | --- |
| base | 141 MiB | 0.83 / 0.82 / 0.82 s | ≈13.2× | 请把会议**记要**发送给全体同事 |
| small 完整 | 465 MiB | 2.62 / 2.67 / 2.91 s | ≈3.7–4.1× | 请把会议**寄要**发送给全体同事 |
| **small q8_0** | **252 MiB** | **2.88 / 2.88 / 2.87 s** | **≈3.76×** | 请把会议**寄要**发送给全体同事（**与完整版一致**） |
| small q5_1 | 181 MiB | 3.28 / 3.29 / 3.29 s | ≈3.29× | 请把会议**寄药**发送给全体同事（**退化**） |

64.94 s 长样例（单次）：base 3.34 s（19.4×）、small 完整 9.94 s（6.53×）、q8_0 10.28 s（6.32×）、q5_1 11.20 s（5.80×）。

> **关键判断**：在这台 CPU-only 机器上，量化**没有带来提速**（q5_1 甚至慢 ~15%），收益是**下载体积 -46% / -61% 与内存占用**。因此产品文案不能写"量化加速"，应写"更小、更快下载、同等中文质量（q8_0）"。真正的速度上限由模型规模与硬件决定；若用户要更快，应推荐 base。
> 注：`zh-test.wav` 是重复合成音频，解码极快，倍率偏乐观；真实会议语音会更慢，但**模型间相对关系**成立。

### A2.3 线程数调优（q8_0，10.82 s）

| n_threads | 2 | 3 | **4** | 5 |
| --- | ---: | ---: | ---: | ---: |
| 耗时 | 4.433 s | 3.511 s | **2.749 s** | 2.806 s |

→ 现有 `DEFAULT_N_THREADS = 4` **已是最优**，5 核机器留 1 核给 UI 是正确的；本次**不改线程数**，不虚构调参收益。

### A2.4 R4 的 IPC 代价（Node 实测）

10 秒 16 kHz WAV ≈ 320,000 字节：

| 传输方式 | 序列化后字符数 | 编码耗时 | 解码耗时 |
| --- | ---: | ---: | ---: |
| `Array.from(wav)` → JSON number[] | **1,142,501** | 13 ms | — |
| base64 字符串 | **426,668** | 1 ms | ~0 ms |

→ **2.68× 更小、约 13× 更快**。5 分钟录音（≈9.3 MB）时 number[] JSON 会膨胀到约 3300 万字符，这正是长音频分段要放大的问题，故本次搭车修复。

---

# Part B · 设计一：三平台 CI 自动打包

## B1 总体架构

```
用户 push / tag
   │
   ├─ ci.yml（push 任意分支 + PR + 手动）── 3 jobs 并行构建 → workflow artifacts（不建 Release）
   │
   └─ release.yml（push tag app-v* + 手动）─ 3 jobs 并行构建 → 自动建草稿 Release + 上传安装包
        │
        ├─ job build-macos     : matrix arm64 / intel
        ├─ job build-windows   : x86_64-pc-windows-msvc
        └─ job build-linux     : deb + AppImage
```

**为什么两份工作流**：`tauri-action` 的"建 Release"与"只构建"由是否传 `tagName/releaseName/releaseId` 决定。分成两份文件可以避免在单个 YAML 里做复杂条件判断，且 CI 分支 push 不会误建 Release。

## B2 完整配置文件（可直接复制，无占位符）

> 前提：**在 `/workspace/listenrecord-app/` 目录内执行 `git init`**（即仓库根 = Tauri 项目根），因此 `projectPath: '.'`、`tauriScript: 'npm run tauri'`。若用户在父目录初始化，把两处改为 `projectPath: 'listenrecord-app'` 即可。

### B2.1 `.gitignore`（新增，必须——否则会把 190–488 MB 模型提交进去）

```gitignore
# Node / 前端
node_modules/
dist/
*.tsbuildinfo
.vite/

# Rust / Tauri
src-tauri/target/
src-tauri/gen/

# 模型二进制：绝不入库（模型由用户运行时下载）
src-tauri/models/*.bin
src-tauri/models/*.part
src-tauri/audio/
src-tauri/audio/*

# 系统与编辑器
.DS_Store
Thumbs.db
*.log
.idea/
.vscode/
```

### B2.2 `.github/workflows/ci.yml`（新增）

```yaml
name: CI · 三平台构建（不发布）

on:
  push:
    branches: ['**']
    tags-ignore: ['app-v*']
  pull_request:
  workflow_dispatch:

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  build-macos:
    name: macOS ${{ matrix.arch }}
    runs-on: macos-latest
    strategy:
      fail-fast: false
      matrix:
        include:
          - arch: arm64
            target: aarch64-apple-darwin
          - arch: intel
            target: x86_64-apple-darwin
    steps:
      - uses: actions/checkout@v4

      - name: setup node
        uses: actions/setup-node@v4
        with:
          node-version: lts/*
          cache: npm

      - name: install Rust stable
        uses: dtolnay/rust-toolchain@stable
        with:
          targets: ${{ matrix.target }}

      - name: locate libclang for bindgen
        run: echo "LIBCLANG_PATH=$(xcode-select -p)/Toolchains/XcodeDefault.xctoolchain/usr/lib" >> "$GITHUB_ENV"

      - name: Rust cache
        uses: swatinem/rust-cache@v2
        with:
          workspaces: './src-tauri -> target'
          shared-key: macos-${{ matrix.arch }}
          cache-on-failure: true

      - name: install frontend dependencies
        run: npm ci

      - name: build bundles (unsigned / ad-hoc)
        uses: tauri-apps/tauri-action@v1
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          APPLE_SIGNING_IDENTITY: '-'
        with:
          projectPath: '.'
          tauriScript: 'npm run tauri'
          args: '--target ${{ matrix.target }} --bundles dmg,app'
          uploadWorkflowArtifacts: true
          workflowArtifactNamePattern: 'listenrecord-[version]-[platform]-[arch]-[bundle]'

  build-windows:
    name: Windows x64
    runs-on: windows-latest
    env:
      LIBCLANG_PATH: 'C:\Program Files\LLVM\bin'
    steps:
      - uses: actions/checkout@v4

      - name: setup node
        uses: actions/setup-node@v4
        with:
          node-version: lts/*
          cache: npm

      - name: install Rust stable
        uses: dtolnay/rust-toolchain@stable
        with:
          targets: x86_64-pc-windows-msvc

      - name: ensure LLVM/libclang for bindgen
        shell: pwsh
        run: |
          if (-not (Test-Path "C:\Program Files\LLVM\bin\libclang.dll")) {
            choco install llvm -y --no-progress
          }

      - name: Rust cache
        uses: swatinem/rust-cache@v2
        with:
          workspaces: './src-tauri -> target'
          shared-key: windows-x64
          cache-on-failure: true

      - name: install frontend dependencies
        run: npm ci

      - name: build NSIS installer
        uses: tauri-apps/tauri-action@v1
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
        with:
          projectPath: '.'
          tauriScript: 'npm run tauri'
          args: '--target x86_64-pc-windows-msvc --bundles nsis'
          uploadWorkflowArtifacts: true
          workflowArtifactNamePattern: 'listenrecord-[version]-[platform]-[arch]-[bundle]'

  build-linux:
    name: Linux x64 (deb + AppImage)
    runs-on: ubuntu-22.04
    env:
      # 覆盖 src-tauri/.cargo/config.toml 里写死的 llvm-18（CI 是 llvm-14）
      LIBCLANG_PATH: /usr/lib/llvm-14/lib
    steps:
      - uses: actions/checkout@v4

      - name: install system dependencies
        run: |
          sudo apt-get update
          sudo apt-get install -y \
            libwebkit2gtk-4.1-dev \
            libappindicator3-dev libayatana-appindicator3-dev \
            librsvg2-dev patchelf libfuse2 xdg-utils file \
            cmake libclang-dev build-essential pkg-config \
            libgtk-3-dev libxdo-dev libssl-dev

      - name: setup node
        uses: actions/setup-node@v4
        with:
          node-version: lts/*
          cache: npm

      - name: install Rust stable
        uses: dtolnay/rust-toolchain@stable

      - name: Rust cache
        uses: swatinem/rust-cache@v2
        with:
          workspaces: './src-tauri -> target'
          shared-key: linux-x64
          cache-on-failure: true

      - name: install frontend dependencies
        run: npm ci

      - name: build deb + AppImage
        uses: tauri-apps/tauri-action@v1
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
        with:
          projectPath: '.'
          tauriScript: 'npm run tauri'
          args: '--bundles deb,appimage'
          uploadWorkflowArtifacts: true
          workflowArtifactNamePattern: 'listenrecord-[version]-[platform]-[arch]-[bundle]'
```

### B2.3 `.github/workflows/release.yml`（新增）

```yaml
name: Release · 三平台发布

on:
  push:
    tags: ['app-v*']
  workflow_dispatch:

permissions:
  contents: write

jobs:
  release-macos:
    name: Release macOS ${{ matrix.arch }}
    runs-on: macos-latest
    strategy:
      fail-fast: false
      matrix:
        include:
          - arch: arm64
            target: aarch64-apple-darwin
          - arch: intel
            target: x86_64-apple-darwin
    steps:
      - uses: actions/checkout@v4
      - name: setup node
        uses: actions/setup-node@v4
        with:
          node-version: lts/*
          cache: npm
      - name: install Rust stable
        uses: dtolnay/rust-toolchain@stable
        with:
          targets: ${{ matrix.target }}
      - name: locate libclang for bindgen
        run: echo "LIBCLANG_PATH=$(xcode-select -p)/Toolchains/XcodeDefault.xctoolchain/usr/lib" >> "$GITHUB_ENV"
      - name: Rust cache
        uses: swatinem/rust-cache@v2
        with:
          workspaces: './src-tauri -> target'
          shared-key: macos-${{ matrix.arch }}
          cache-on-failure: true
      - name: install frontend dependencies
        run: npm ci
      - name: build and upload to release
        uses: tauri-apps/tauri-action@v1
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          APPLE_SIGNING_IDENTITY: '-'
        with:
          projectPath: '.'
          tauriScript: 'npm run tauri'
          args: '--target ${{ matrix.target }} --bundles dmg,app'
          tagName: app-v__VERSION__
          releaseName: '听记 ListenRecord v__VERSION__'
          releaseBody: '本地优先的桌面听记工具。macOS 为 ad-hoc 签名，首次打开请右键 → 打开。'
          releaseDraft: true
          prerelease: false
          uploadWorkflowArtifacts: true
          releaseAssetNamePattern: '[name]_[version]_[platform]_[arch].[ext]'

  release-windows:
    name: Release Windows x64
    runs-on: windows-latest
    env:
      LIBCLANG_PATH: 'C:\Program Files\LLVM\bin'
    steps:
      - uses: actions/checkout@v4
      - name: setup node
        uses: actions/setup-node@v4
        with:
          node-version: lts/*
          cache: npm
      - name: install Rust stable
        uses: dtolnay/rust-toolchain@stable
        with:
          targets: x86_64-pc-windows-msvc
      - name: ensure LLVM/libclang for bindgen
        shell: pwsh
        run: |
          if (-not (Test-Path "C:\Program Files\LLVM\bin\libclang.dll")) {
            choco install llvm -y --no-progress
          }
      - name: Rust cache
        uses: swatinem/rust-cache@v2
        with:
          workspaces: './src-tauri -> target'
          shared-key: windows-x64
          cache-on-failure: true
      - name: install frontend dependencies
        run: npm ci
      - name: build and upload to release
        uses: tauri-apps/tauri-action@v1
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
        with:
          projectPath: '.'
          tauriScript: 'npm run tauri'
          args: '--target x86_64-pc-windows-msvc --bundles nsis'
          tagName: app-v__VERSION__
          releaseName: '听记 ListenRecord v__VERSION__'
          releaseBody: '本地优先的桌面听记工具。Windows 安装包未做代码签名，首次运行可能出现 SmartScreen 提示。'
          releaseDraft: true
          prerelease: false
          uploadWorkflowArtifacts: true
          releaseAssetNamePattern: '[name]_[version]_[platform]_[arch].[ext]'

  release-linux:
    name: Release Linux x64 (deb + AppImage)
    runs-on: ubuntu-22.04
    env:
      LIBCLANG_PATH: /usr/lib/llvm-14/lib
    steps:
      - uses: actions/checkout@v4
      - name: install system dependencies
        run: |
          sudo apt-get update
          sudo apt-get install -y \
            libwebkit2gtk-4.1-dev \
            libappindicator3-dev libayatana-appindicator3-dev \
            librsvg2-dev patchelf libfuse2 xdg-utils file \
            cmake libclang-dev build-essential pkg-config \
            libgtk-3-dev libxdo-dev libssl-dev
      - name: setup node
        uses: actions/setup-node@v4
        with:
          node-version: lts/*
          cache: npm
      - name: install Rust stable
        uses: dtolnay/rust-toolchain@stable
      - name: Rust cache
        uses: swatinem/rust-cache@v2
        with:
          workspaces: './src-tauri -> target'
          shared-key: linux-x64
          cache-on-failure: true
      - name: install frontend dependencies
        run: npm ci
      - name: build and upload to release
        uses: tauri-apps/tauri-action@v1
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
        with:
          projectPath: '.'
          tauriScript: 'npm run tauri'
          args: '--bundles deb,appimage'
          tagName: app-v__VERSION__
          releaseName: '听记 ListenRecord v__VERSION__'
          releaseBody: '本地优先的桌面听记工具。提供 .deb 与 .AppImage 两种安装包。'
          releaseDraft: true
          prerelease: false
          uploadWorkflowArtifacts: true
          releaseAssetNamePattern: '[name]_[version]_[platform]_[arch].[ext]'
```

### B2.4 平台 bundle 覆盖配置（新增，双保险）

`src-tauri/tauri.macos.conf.json`
```json
{
  "$schema": "https://schema.tauri.app/config/2",
  "bundle": { "active": true, "targets": ["dmg", "app"] }
}
```

`src-tauri/tauri.windows.conf.json`
```json
{
  "$schema": "https://schema.tauri.app/config/2",
  "bundle": { "active": true, "targets": ["nsis"] }
}
```

> 说明：`tauri.conf.json` 当前 `targets = ["deb","appimage"]`，Linux 直接用默认值；macOS/Windows 由平台专属文件覆盖，且 CI 里再显式传 `--bundles` —— 两条路径一致，避免任一机制失效导致"构建成功但没有安装包"。已有 `icons/icon.icns`、`icons/icon.ico` 均已存在（本机核实），三平台图标齐备。

## B3 关键机制说明

| 主题 | 设计 |
| --- | --- |
| **系统依赖** | Linux 列表 = 官方必需（webkit2gtk-4.1 / appindicator / librsvg / patchelf）+ 本项目 whisper-rs 额外需要（`cmake`、`libclang-dev`、`libgtk-3-dev`、`build-essential`、AppImage 运行相关 `libfuse2`/`file`/`xdg-utils`）。macOS 由 Xcode CLT 提供 clang/libclang/cmake；Windows runner 预装 LLVM，缺失时用 choco 兜底。**Windows 无需 apt 类系统依赖**。 |
| **libclang 路径坑** | `src-tauri/.cargo/config.toml` 写死 `/usr/lib/llvm-18/lib`（为本机准备，`force=false`）。CI 通过 job 级 `env: LIBCLANG_PATH` 覆盖为 runner 实际版本（Ubuntu 22.04 = llvm-14；Windows = LLVM\bin；macOS = Xcode toolchain）。这是白名单式修复，**不改本地配置**。 |
| **缓存** | Rust：`swatinem/rust-cache@v2` + `workspaces: './src-tauri -> target'`，`shared-key` 按平台/架构区分（避免 macOS 双架构互相污染）；Node：`setup-node` 的 `cache: npm`；**模型不进 CI**——构建期不需要 `.bin`，且 `.gitignore` 已排除，用户运行时才下载。 |
| **签名 / 公证** | 本期先 **unsigned / ad-hoc**：macOS `APPLE_SIGNING_IDENTITY: '-'`（官方推荐避免 Apple Silicon "damaged"）；Windows 未签名，SmartScreen 会提示；Linux 无签名。Release body 已如实告知用户。后续如需正式签名，只需在 Secrets 配 `APPLE_CERTIFICATE`/`APPLE_CERTIFICATE_PASSWORD`/`APPLE_SIGNING_IDENTITY` 与 Windows 证书，不改 job 结构。 |
| **产物策略** | `ci.yml` 只传 `uploadWorkflowArtifacts: true`、不传 tag/release → 不建 Release，产物在 Actions 页面下载；`release.yml` 传 `tagName: app-v__VERSION__`（action 自动用版本号建 tag）→ 创建**草稿** Release 并上传全部安装包，人工核对后发布。`releaseDraft: true` 是安全默认。 |
| **触发方式** | `ci.yml`：任意分支 push、PR、手动；`release.yml`：`app-v*` tag 或手动。两种触发互不干扰。 |
| **权限** | `release.yml` 顶部 `permissions: contents: write`（否则 GITHUB_TOKEN 默认只读，报 "Resource not accessible by integration"）；`ci.yml` 无需写权限。 |

## B4 用户接入步骤（本环境非 git 仓库，必须照做）

```bash
cd /workspace/listenrecord-app

# 1) 初始化仓库（当前目录非 git、无 remote）
git init
git branch -M main
git add .                       # .gitignore 已排除 node_modules/target/模型 .bin
git status                      # 确认无 *.bin、target/、node_modules/ 被暂存
git commit -m "chore: enable three-platform CI for ListenRecord"

# 2) 关联远端（把 <URL> 换成用户自己的 GitHub 仓库地址）
git remote add origin <URL>
git push -u origin main

# 3) 验证 CI（不发布）
#    push 后打开 GitHub 仓库 → Actions → 「CI · 三平台构建（不发布）」
#    应看到 4 个矩阵项：macOS arm64 / macOS intel / Windows x64 / Linux x64

# 4) 触发发布（建草稿 Release）
git tag app-v1.0.0
git push origin app-v1.0.0
#    Actions → 「Release · 三平台发布」→ 完成后在 Releases 看到草稿，人工核对安装包后点 Publish
```

> 若 GitHub 仓库 Workflow permissions 为只读，到 Settings → Actions → Workflow permissions 勾选 "Read and write permissions"（`release.yml` 已声明 `contents: write`，但组织策略可能收紧）。

## B5 验收边界（诚实）

- ✅ **本环境可验证**：YAML 结构与字段对照官方 README 逐项核对；`icons/icon.icns`/`icon.ico` 存在；`npm ci` 依赖 `package-lock.json` 存在；非 git / 无 remote / 无 CI 配置已确认。
- ❌ **本环境不可验证**：macOS `.dmg/.app`、Windows `.nsis.exe`、GitHub runner 上的任何产物。**配置就绪，需 push 后由 runner 产出**。本机 continue 只能产出 Linux deb/AppImage（已在 `/workspace/listenrecord-desktop/` 有先例）。
- ⚠️ 未做正式代码签名与公证；这是有意的"先跑通 unsigned"取舍。

---

# Part C · 设计二：small 模型加速（开放下载）

## C1 决策

| 项 | 结论 | 理由 |
| --- | --- | --- |
| 默认开放哪个 small | **`small-q8_0` → `ggml-small-q8_0.bin`（264,464,607 B ≈ 252 MiB）** | 实测中文质量与完整 small **一致**，速度 2.88s vs 完整 2.62–2.91s **基本持平**，下载体积 **-46%**、内存更低；6.8 GiB 可用内存下余量充足 |
| 备选 | `small-q5_1` → `ggml-small-q5_1.bin`（190,085,487 B ≈ 181 MiB） | 体积最小，但实测慢 15% 且出现「寄药」退化；UI 明确标注"最小体积 / 质量略降" |
| 完整 small | `ggml-small.bin`（487,601,967 B）仍列 `downloadable: false` | 超大、无速度优势；保留"手动选择本地 .bin"通道即可 |
| q5_0 | **不引入** | 官方仓库 HTTP 404，不存在 |
| 线程数 | 保持 `DEFAULT_N_THREADS = 4` | 实测 4 线程最优（2/3/4/5 → 4.43/3.51/2.75/2.81s） |
| 文案 | 不写"量化加速"，写"更小体积 / 更快下载 / 同等质量" | 实测支撑；避免虚假宣传 |

## C2 Rust 改动：`src-tauri/src/whisper/model.rs`

`MODEL_TABLE` 增量（字段结构不变，仅扩容 + 打开开关）：

```rust
pub const MODEL_TABLE: &[ModelSpec] = &[
    // ... tiny / base 保持原样 ...
    ModelSpec {
        name: "small-q8_0",
        file_name: "ggml-small-q8_0.bin",
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q8_0.bin",
        mirror_url: "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-small-q8_0.bin",
        expected_size: 264_464_607,
        downloadable: true,          // ★ 新开放
    },
    ModelSpec {
        name: "small-q5_1",
        file_name: "ggml-small-q5_1.bin",
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin",
        mirror_url: "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin",
        expected_size: 190_085_487,
        downloadable: true,          // ★ 新开放
    },
    ModelSpec {
        name: "small",
        file_name: "ggml-small.bin",
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin",
        mirror_url: "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-small.bin",
        expected_size: 487_601_967,
        downloadable: false,         // 保持：仅手动指定路径
    },
];
```

配套小改：
- `resolve_model()` 错误信息由 `"可选 tiny / base"` 改为 `"可选 tiny / base / small-q8_0 / small-q5_1"`。
- `infer_model_name()`：把关键词数组按**长度降序**遍历（`["small-q8_0","small-q5_1","tiny","base","small",...]`），使终稿来源标注精确到量化变体；不改变现有 tiny/base 行为。
- `download()` 的 `downloadable` 守卫语义不变（完整 small 仍返回中文提示），但 UI 不再让它可点。
- **下载器无需改动**：现有 `probe_content_length` + `curl` + `.part` 原子落盘 + 进度事件对新 URL 天然适用；HEAD 实测已确认两个新 URL 200。

## C3 UI / 类型 / README

| 文件 | 改动 |
| --- | --- |
| `src/components/Settings.tsx` | `selectedModel` 联合类型扩为 `'tiny' \| 'base' \| 'small-q8_0' \| 'small-q5_1'`；模型卡片数组改为：`tiny 74 MiB 仅冒烟` / `base 141 MiB 默认` / `small-q8_0 252 MiB 推荐·中文≈完整 small` / `small-q5_1 181 MiB 最小体积·质量略降`；**删除 `disabled={item.key === 'small'}` 与"本期不开放"提示**（F9 顺带修复）；说明文字补"量化版体积更小、速度不保证提升"。 |
| `src/types.ts` | 若模型 key 有联合类型定义，同步扩展；`WhisperTranscription` 增 `chunkCount?: number` / `segmented?: boolean`（见 Part D）。 |
| `src/lib/ipc.ts` | `whisperDownload(model: string)` 已是字符串入参，无需改；仅注释更新可用模型名。 |
| `README.md` | §4.2 模型表更新：新增两个量化模型 URL / 体积 / 实测速度；把"small 本期不开放"改为"small 已开放 q8_0（推荐）与 q5_1（最小体积），完整 small 需手动指定"；补一段"量化不必然加速"的诚实说明与本节实测表格。 |

## C4 速度预期（给用户的口径）

| 场景 | 预期 | 依据 |
| --- | --- | --- |
| 10 s 中文 | base ≈0.8 s；small-q8_0 ≈2.9 s；small-q5_1 ≈3.3 s | 本机 3 次实测，重复合成音频（偏乐观） |
| 60 s 中文 | base ≈3 s；small-q8_0 ≈10 s；small-q5_1 ≈11 s | 64.94 s 实测外推 |
| 真实会议语音 | **比上表慢**，具体倍数需用户第一次转写时自行感知 | 合成音频重复度高，解码快；不承诺固定倍数 |
| UI 文案 | "约 5–30 秒出终稿（取决于模型与音频）" | 与现有文案一致，不引入精确承诺 |

---

# Part D · 设计三：长音频分段转写

## D1 策略选择：固定时长切片 + 重叠 vs VAD

| 维度 | 固定 30 s + 2 s overlap | whisper.cpp VAD / energy 检测 |
| --- | --- | --- |
| 额外依赖 | **无** | whisper-rs 0.16.0 有 `enable_vad`/`set_vad_model_path`，但**必须另附 silero ggml 模型**；本环境核实 3 个候选官方 URL 全部 404 |
| 确定性 | 高：边界可预测，易单测 | 低：依赖静音阈值，中文/远场/背景噪声下切点漂移 |
| CPU 开销 | 一次额外编码 ~2 s 重叠（≈7%） | VAD 需额外一遍推理 + 拼接 |
| 与现有链路兼容 | 直接在 `transcribe_samples` 内包一层，零新模型 | 需新下载器 + 新路径设置 + 模型缺失降级分支 |
| 本期结论 | ✅ **采用** | ❌ 否决，记为 P2（待官方 VAD 模型可用、且有真实中文长录音样本后再评） |

**参数**：`WINDOW_S = 30.0`（对齐 whisper 上下文窗口）、`OVERLAP_S = 2.0`（覆盖边界语句）、`MIN_SPLIT_S = 60.0`（短于 60 s 走原单段路径，**保证现有 QA 基线 10.82 s / 3 段输出完全不变**）。

## D2 在哪一层做

**结论：在 Rust `src-tauri/src/whisper/runtime.rs::transcribe_samples()` 内部做**，不放在命令层、不放在前端。

理由（沿用上轮审查 I.3 的汇聚点分析）：
- `whisper_transcribe_wav` / `whisper_transcribe_file` / `whisper_transcribe_pcm16` 三条入口全部经 `run_inference → transcribe_samples`；一处改动全覆盖，不会漏。
- 繁→简转换（`to_simplified`）也在同一函数，分段后每段仍走同一转换，不需重复实现。
- Web Speech 实时预览走前端 `SpeechRecognition`，完全不经过此函数 → 不受影响。
- 时间戳在 Rust 侧以毫秒生成，前端 `TranscriptSegment.offset = startMs/1000` 无需改语义。
- 前端拿到的已是合并后的全局时间轴，不需要知道分段细节（可选展示 `chunkCount`）。

## D3 算法设计

### D3.1 切片计划 `plan_chunks`

```
输入：samples.len(), sample_rate=16000, WINDOW=30s, OVERLAP=2s
step = (30 - 2) * 16000 = 448_000 samples
chunk i: start = i * step, end = min(start + 30*16000, len)
输出：Vec<ChunkPlan { start_sample, end_sample }>
```

- 10.82 s（173,184 samples）→ 1 chunk（不分片）
- 64.94 s（1,039,104）→ 3 chunks：`[0,480000)`、`[448000,928000)`、`[896000,1039104)`
- 324.72 s（5,195,520）→ 12 chunks
- 单测直接断言这三个数字。

### D3.2 逐段推理 `transcribe_chunk`

从当前 `transcribe_samples` 函数体抽出为内部函数，参数增加 `initial_prompt: Option<&str>`：
- 第 0 块：`initial_prompt = SIMPLIFIED_PROMPT`（保持简体引导，行为与今天一致）。
- 第 i>0 块：取上一块末尾 **最多 2 段、合计 ≤120 字** 的已简化文本作为 `initial_prompt`，实现上下文接续；若为空则回退 `SIMPLIFIED_PROMPT`。
- `set_no_context(false)`（默认）让 whisper 用上 prompt；Greedy 采样与 `n_threads=4` 不变。
- 每块仍调 `state.full(params, chunk_samples)`；片段时间戳为**块内相对百分秒**，先 ×10 得毫秒。

### D3.3 时间戳映射与重叠去重 `merge_segments`

```
对每个 chunk i，记 offset_ms = start_sample * 1000 / 16000
  对每个本地片段 s：
    global_start = offset_ms + s.start_ms
    global_end   = offset_ms + s.end_ms
    clamp 到 [0, duration_ms]

合并规则（按 chunk 顺序）：
  let prev_end = 0
  for (i, segs) in chunks:
    cutoff = offset_ms + OVERLAP_MS / 2        // OVERLAP_MS=2000 → 进入新窗 1 s 后才开始收
    for s in segs:
      if i > 0 && s.global_end <= cutoff: continue         // 丢掉重叠区左半的重复内容
      norm_cur = normalize(s.text)                          // 去标点/空白
      if i > 0 && is_near_duplicate(norm_cur, prev_last_text, s.global_start, prev_end):
          continue                                          // 与上一块尾句同形 → 丢
      let start = max(s.global_start, prev_end)             // 强制单调不回退
      if start > s.global_end { start = s.global_end }
      push(WhisperSegmentPayload { start_ms: start, end_ms: s.global_end, text: s.text })
      prev_end = s.global_end
      prev_last_text = norm_cur
```

`is_near_duplicate` 判定：字符集合 Jaccard ≥ 0.8 **且** `global_start < prev_end`（确实落在重叠区）。用集合而非全文串，容忍量化后个别字差异；阈值保守，宁可少删不误删。
`normalize`：去除 `，。！？、,.!?;；:\s` 后转小写。

**不做了什么**：不做跨块语义级去重（可能误删重复语句，如本测试的重复样例），只做重叠区同形去重 + 时间单调化。这样 6 次重复样例应得到 18 段（6×3），是验收硬断言。

### D3.4 进度事件

`transcribe_samples` 增加可选回调参数 `on_progress: Option<&dyn Fn(usize, usize)>`：
- 命令层（`commands/whisper.rs`）传入闭包，每完成一块 emit `whisper://transcribe-progress`，载荷 `{ chunk: usize, total: usize, percent: f64 }`；
- `examples/whisper_smoke.rs` 传 `None`（保持 CLI 简洁）。
- 前端在 `Recorder.tsx` 的"本地转写中"状态条显示 `第 n/N 段`；未分段（<60 s）时不发事件，保持原有文案。

## D4 接口变化（全部向后兼容）

| 层 | 变化 |
| --- | --- |
| `transcribe_samples` | 新增第 6 参 `on_progress: Option<&dyn Fn(usize, usize)>`（内部函数，非 IPC；smoke 传 `None`） |
| `WhisperTranscription` | 新增 `chunk_count: u32`（serde default 0）、`segmented: bool`（default false）——旧前端忽略即可 |
| Tauri 事件 | 新增 `whisper://transcribe-progress` → `{ chunk, total, percent }` |
| IPC 命令签名 | **不变**（除 Part E 的 base64 改造） |
| `src/types.ts` | `WhisperTranscription` 增 `chunkCount?: number; segmented?: boolean`；`ipc.ts` 增 `onTranscribeProgress(cb)` 监听 helper |

## D5 R4 技术债：本次是否一并改 base64？——**建议：是，且必须一起**

**评估**：

| 维度 | 不改 | 改 base64（推荐） |
| --- | --- | --- |
| 10 s WAV IPC | 160,000 个 JSON 数字，1.14 M 字符，13 ms 编码（实测） | 426,668 字符，1 ms 编码（实测） |
| 5 min 录音 | ≈4.6 M 数字 / ≈33 M 字符 JSON，主线程卡顿明显 | ≈12.4 M 字符，线性但轻得多 |
| 与分段的关系 | 分段本身**不增加** IPC 载荷（仍是一次性传完整 WAV），但分段功能的价值正是"支持长录音"→ 长录音必然踩到 R4，收益被吃掉 | 一次改完，长音频链路才真正可用 |
| 工作量 | 0 | 约 25 行 Rust + 15 行 TS + 1 个 crate + 单测，≈0.5 人日 |
| 兼容性 | — | 内部 IPC，无外部调用方；两个命令签名变更 + 前端封装同步即可 |

**具体改法**：
- `Cargo.toml` 增 `base64 = "0.22"`。
- `whisper_transcribe_wav(wav: String, ...)`：Rust 侧 `base64::engine::general_purpose::STANDARD.decode(&wav)` → `Vec<u8>`；`persist` 落盘逻辑不变。
- `whisper_transcribe_pcm16(pcm_b64: String, sample_rate: u32, ...)`：decode 为字节后按 little-endian 两两转 `i16`（注意 `Int16Array` 的字节序）。
- 前端 `ipc.ts`：新增 `bytesToBase64(bytes: Uint8Array)`，按 `0x8000` 字节分块 `btoa(String.fromCharCode(...chunk))` 后拼接（**必须分块**，否则大数组触发 `Maximum call stack size exceeded`）；`pcm` 走 `new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)`。
- 注释与 README 删除"number 数组"说明，改为 base64。
- 边界：不升级 Tauri 版本（2.9.5 无 `ByteArray`），保持既有依赖锁。

## D6 测试方案（可在本环境执行）

### 生成 >60 s 中文音频（已实际执行过）

```bash
cd /workspace/listenrecord-app/src-tauri
# 6 次重复 → 64.944 s
for i in 1 2 3 4 5 6; do echo "file '$(pwd)/samples/zh-test.wav'"; done > /tmp/concat.txt
ffmpeg -y -v error -f concat -safe 0 -i /tmp/concat.txt -c copy /tmp/zh-long.wav
ffprobe -v error -show_entries format=duration -of default=nw=1 /tmp/zh-long.wav   # 64.944000

# 30 次重复 → 324.720 s（长压力）
for i in $(seq 1 30); do echo "file '$(pwd)/samples/zh-test.wav'"; done > /tmp/concat30.txt
ffmpeg -y -v error -f concat -safe 0 -i /tmp/concat30.txt -c copy /tmp/zh-5min.wav
```

> 工程落地时把这段固化为 `scripts/gen-long-audio.sh`（使用相对于脚本的路径，不写死 `/workspace`）。

### 验收用例

| # | 用例 | 期望（硬断言） |
| --- | --- | --- |
| 1 | `plan_chunks(173184)` | 1 chunk；输出片段数 3、时间戳与当前完全一致（回归保护） |
| 2 | `plan_chunks(1039104)` | 3 chunks，边界 `[0,480000) [448000,928000) [896000,1039104)` |
| 3 | 64.94 s `whisper_smoke`（base） | 输出 **18 段**（6×3）；`你好,我们来测试本地离线转写功能。` 恰好出现 6 次；时间戳单调递增、无 >2 s 空洞；`chunkCount=3`、`segmented=true` |
| 4 | 324.72 s（base） | 输出 **90 段**（30×3）；耗时线性（实测基线 16.03 s，分段后应同量级，不出现数量级退化） |
| 5 | 重叠去重单测 | 构造两块重叠区完全相同的片段 → 合并后只留一份；`start_ms` 不回退 |
| 6 | `whisper://transcribe-progress` | 64.94 s 收到 3 次进度事件，`percent` = 33/67/100 |
| 7 | q8_0 + 分段组合 | 10.82 s 仍 3 段、关键句「会议寄要」质量与完整 small 一致（验证 Part C 与 Part D 不互相破坏） |
| 8 | base64 回归 | 10 s WAV IPC 不再出现 16 万元素数组；转写结果与改造前逐字符一致 |
| 9 | 降级 | 音频 <60 s 不发进度事件；模型未加载时行为与今天一致（保留预览 + 明确提示） |

---

# Part E · 文件清单（新增 / 修改）

| 文件 | 类型 | 所属任务 | 改动要点 |
| --- | --- | --- | --- |
| `.gitignore` | 新增 | T01 | 排除 node_modules/target/模型 .bin（防误提交大文件） |
| `.github/workflows/ci.yml` | 新增 | T01 | 3 jobs 构建 + workflow artifacts |
| `.github/workflows/release.yml` | 新增 | T01 | 3 jobs 构建 + 草稿 Release |
| `src-tauri/tauri.macos.conf.json` | 新增 | T01 | targets = dmg,app |
| `src-tauri/tauri.windows.conf.json` | 新增 | T01 | targets = nsis |
| `src-tauri/src/whisper/model.rs` | 修改 | T02 | MODEL_TABLE 增 q8_0/q5_1、打开 downloadable、错误文案、infer 精度 |
| `src/components/Settings.tsx` | 修改 | T02 | 模型卡片开放 small 两个变体；删除"不开放"禁用 |
| `src/types.ts` | 修改 | T02/T04 | 模型 key 联合类型；`WhisperTranscription` 新字段 |
| `README.md` | 修改 | T02/T04 | 模型表、速度实测、base64 说明 |
| `src-tauri/src/whisper/segment.rs` | 新增 | T03 | `plan_chunks` / `merge_segments` / `normalize` / 单测 |
| `src-tauri/src/whisper/runtime.rs` | 修改 | T03 | `transcribe_samples` 分段包装 + 进度回调 + 上下文接续 |
| `src-tauri/src/whisper/mod.rs` | 修改 | T03 | `pub mod segment;` + re-export |
| `src-tauri/src/commands/whisper.rs` | 修改 | T03/T04 | 进度事件 emit；base64 解码；新字段透传 |
| `src-tauri/examples/whisper_smoke.rs` | 修改 | T03 | 新回调参数传 `None`；支持新模型路径 |
| `src-tauri/Cargo.toml` | 修改 | T04 | `base64 = "0.22"` |
| `src/lib/ipc.ts` | 修改 | T04 | `bytesToBase64`；两个命令签名同步；进度监听 helper |
| `src/components/Recorder.tsx` | 修改 | T03/T04 | "第 n/N 段"进度文案 |
| `scripts/gen-long-audio.sh` | 新增 | T05 | 可复现的长音频生成脚本 |
| `docs/ci-small-segment-design.md` | 新增 | T05 | 本报告 |
| `docs/ci-small-segment-class.mermaid` | 新增 | T05 | 增量类图 |
| `docs/ci-small-segment-sequence.mermaid` | 新增 | T05 | 增量时序图 |

> 既有 9 个业务命令、`Recorder` 录音/暂停/取消流程、繁简转换逻辑、Web Speech 预览链路**均不改语义**。

---

# Part F · 数据结构与调用流程

## F1 类图（同时落盘 `docs/ci-small-segment-class.mermaid`）

```mermaid
classDiagram
    direction LR
    class ModelSpec {
        +str name
        +str file_name
        +str url
        +str mirror_url
        +u64 expected_size
        +bool downloadable
    }
    class ModelTable {
        +MODEL_TABLE: List~ModelSpec~
        +resolve_model(name) ModelSpec
        +infer_model_name(path) str
        +download(app, name) WhisperModelInfo
    }
    class ChunkPlan {
        +usize start_sample
        +usize end_sample
    }
    class Segmenter {
        +f32 WINDOW_S = 30.0
        +f32 OVERLAP_S = 2.0
        +f32 MIN_SPLIT_S = 60.0
        +plan_chunks(len, rate) List~ChunkPlan~
        +merge_segments(chunks, overlap_ms) List~WhisperSegmentPayload~
        +is_near_duplicate(cur, prev) bool
    }
    class TranscribeRuntime {
        +transcribe_samples(ctx, samples, lang, model, simplify, on_progress) WhisperTranscription
        -transcribe_chunk(ctx, samples, prompt) List~WhisperSegmentPayload~
    }
    class WhisperSegmentPayload {
        +u64 start_ms
        +u64 end_ms
        +str text
    }
    class WhisperTranscription {
        +str text
        +List~WhisperSegmentPayload~ segments
        +str language
        +u64 duration_ms
        +str model
        +bool simplified
        +u32 chunk_count
        +bool segmented
    }
    class Base64Wire {
        +decode(s) Vec~u8~
        +decode_pcm16(s) Vec~i16~
    }
    class WhisperCommands {
        +whisper_transcribe_wav(wav_b64, lang, persist, simplify) WhisperTranscription
        +whisper_transcribe_file(path, lang, simplify) WhisperTranscription
        +whisper_transcribe_pcm16(pcm_b64, rate, lang, simplify) WhisperTranscription
        +whisper_download_model(model) WhisperModelInfo
        +emit_transcribe_progress(chunk, total) void
    }
    class DesktopBridge {
        +bytesToBase64(u8arr) str
        +whisperTranscribeWav(wav, lang) Promise
        +onTranscribeProgress(cb) unlisten
    }
    ModelTable "1" *-- "n" ModelSpec
    WhisperCommands --> ModelTable : 下载
    WhisperCommands --> Base64Wire : 解码入参
    WhisperCommands --> TranscribeRuntime : spawn_blocking 调用
    TranscribeRuntime --> Segmenter : 分段/合并
    Segmenter "1" *-- "n" ChunkPlan
    TranscribeRuntime ..> WhisperTranscription : 产出
    WhisperTranscription "1" *-- "n" WhisperSegmentPayload
    DesktopBridge ..> WhisperCommands : Tauri invoke(base64)
```

## F2 时序图（同时落盘 `docs/ci-small-segment-sequence.mermaid`）

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant UI as Recorder / Settings
    participant DB as DesktopBridge (ipc.ts)
    participant CMD as Rust whisper 命令
    participant SEG as Segmenter (segment.rs)
    participant RT as transcribe_samples
    participant WH as whisper-rs 1.8.3 CPU

    Note over UI,CMD: ⓪ 下载并加载 small-q8_0（设置页，一次性）
    U->>UI: 选择 small-q8_0（252 MiB）
    UI->>DB: whisperDownload('small-q8_0')
    DB->>CMD: whisper_download_model
    CMD->>CMD: curl -L HEAD 264464607 → .part → rename
    CMD-->>UI: emit download-progress → WhisperModelInfo
    UI->>DB: whisperLoad(path)
    CMD-->>UI: state=ready

    Note over UI,WH: ① 录音结束：生成 16kHz WAV 并 base64 编码
    U->>UI: 结束听记
    UI->>DB: bytesToBase64(wav)（分块 0x8000）
    DB->>CMD: whisper_transcribe_wav(wav_b64, 'zh', simplify)

    Note over CMD,WH: ② 分段推理（spawn_blocking，UI 不冻结）
    CMD->>CMD: base64 decode → Vec<u8> → f32 samples
    CMD->>SEG: plan_chunks(len=1039104, 16000)
    SEG-->>CMD: 3 个 ChunkPlan
    loop 每块 i = 0..2
        CMD->>RT: transcribe_chunk(samples[a..b], prompt_i)
        RT->>WH: create_state + full(n_threads=4, lang=zh)
        WH-->>RT: 本地片段（百分秒）
        RT->>RT: ×10 → ms + to_simplified
        CMD-->>UI: emit transcribe-progress {chunk:i+1,total:3}
    end

    Note over SEG,UI: ③ 合并：全局时间映射 + 重叠去重 + 单调化
    CMD->>SEG: merge_segments(chunks, overlap_ms=2000)
    SEG-->>CMD: 18 段全局片段（start_ms 单调递增）
    CMD-->>UI: WhisperTranscription {chunkCount:3, segmented:true}

    Note over UI,U: ④ 回填终稿
    UI->>UI: segments → TranscriptSegment[] → nlp.ts 生成纪要
    UI-->>U: Toast「本地转写完成（small-q8_0，18 段 / 3 块）」
```

---

# Part G · 任务分解

## G1 依赖包

**Rust crates（`src-tauri/Cargo.toml`）**

| crate | 版本 | 用途 | 任务 |
| --- | --- | --- | --- |
| `base64` | `=0.22` | IPC base64 编解码（零系统依赖） | T04 |
| `whisper-rs` | `=0.16.0` | 已存在，不改 | — |
| `hound` | `=3.5.1` | 已存在，不改 | — |

**npm**：无新增（`invoke`/`listen`/`btoa` 均为浏览器与 `@tauri-apps/api` 已有能力）。

**CI Actions**：`actions/checkout@v4`、`actions/setup-node@v4`、`dtolnay/rust-toolchain@stable`、`swatinem/rust-cache@v2`、`tauri-apps/tauri-action@v1`；Windows 兜底 `choco install llvm`。

**系统 / 工具**：本环境已具备 `ffmpeg`/`ffprobe`/`curl`/`cmake`/`clang`；模型已真实下载到 `src-tauri/models/`（q8_0/q5_1/full small），供本地验收复用。

## G2 任务列表（≤5，按依赖排序）

### T01 · 工程基础设施与三平台 CI 【P0】

- **源文件**：`.gitignore`(新增)、`.github/workflows/ci.yml`(新增)、`.github/workflows/release.yml`(新增)、`src-tauri/tauri.macos.conf.json`(新增)、`src-tauri/tauri.windows.conf.json`(新增)
- **依赖**：无（首任务）
- **可交付物**：两份完整工作流 + 平台 bundle 覆盖配置 + 忽略规则；`git init` 后模型二进制不会被误提交
- **验收点**：YAML 字段与 tauri-action v1.0.0 README 逐项核对通过；**需用户 push 后由 runner 产出** 4 类产物（mac arm64/intel、Windows nsis、Linux deb+AppImage）；本环境只能核对配置，不能构建跨平台产物（诚实标注）
- **优先级理由**：不阻塞代码编译，但决定后续每次改动都能被三平台验证，先行

### T02 · small 量化模型开放（q8_0 默认 / q5_1 备选）【P0】

- **源文件**：`src-tauri/src/whisper/model.rs`、`src/components/Settings.tsx`、`src/types.ts`、`README.md`
- **依赖**：T01（按流程顺序；技术上可并行）
- **可交付物**：两个新模型可一键下载并加载；UI 卡片不再禁用 small；README 更新真实速度/质量表
- **验收点**：`whisper_download_model('small-q8_0')` 下载 264,464,607 B 并落盘；`whisper_smoke models/ggml-small-q8_0.bin samples/zh-test.wav zh` 输出 3 段且关键句为「请把会议寄要发送给全体同事」；q5_1 卡片标注质量略降
- **优先级理由**：用户最关心"small 开放"，改动面小、风险低

### T03 · 长音频分段内核（30 s 窗 + 2 s overlap + 去重 + 进度）【P0】

- **源文件**：`src-tauri/src/whisper/segment.rs`(新增)、`src-tauri/src/whisper/runtime.rs`、`src-tauri/src/whisper/mod.rs`、`src-tauri/src/commands/whisper.rs`、`src-tauri/examples/whisper_smoke.rs`
- **依赖**：T01
- **可交付物**：`plan_chunks`/`merge_segments` 单测；>60 s 自动分段、时间戳连续、重叠去重；`whisper://transcribe-progress` 事件
- **验收点**：D6 用例 1–6、9 全部通过；10.82 s 回归输出仍为 3 段；64.94 s 得 18 段、324.72 s 得 90 段
- **优先级理由**：核心功能增量，独立于模型改造，可并行开发

### T04 · IPC wire 格式 base64 化（R4 技术债搭车）【P0】

- **源文件**：`src-tauri/Cargo.toml`、`src-tauri/src/commands/whisper.rs`、`src/lib/ipc.ts`、`README.md`
- **依赖**：T01（**建议与 T03 同批发布**，因为长音频是 R4 的放大器）
- **可交付物**：`whisper_transcribe_wav`/`whisper_transcribe_pcm16` 改收 base64 字符串；前端分块编码；number 数组彻底移除
- **验收点**：10 s WAV IPC 字符数 ≈426,668（原 1,142,501）；转写文本与改造前逐字符一致；5 分钟录音不再出现主线程卡顿
- **优先级理由**：不改会削弱 T03 价值；0.5 人日低成本高收益

### T05 · 验收脚本、进度 UI 与文档收尾【P1】

- **源文件**：`scripts/gen-long-audio.sh`(新增)、`docs/ci-small-segment-design.md`(新增)、`docs/ci-small-segment-class.mermaid`(新增)、`docs/ci-small-segment-sequence.mermaid`(新增)、`src/components/Recorder.tsx`、`src/types.ts`
- **依赖**：T02、T03、T04
- **可交付物**：可复现长音频脚本；进度条文案"第 n/N 段"；本报告与两张图落盘；完整 QA 清单
- **验收点**：D6 全部 9 项通过；`npm run build && npm run tauri build -- --bundles deb,appimage` 本机产出安装包；文档实测数据与代码一致

## G3 任务依赖图

```mermaid
graph TD
    T01["T01 基础设施 + 三平台 CI<br/>P0 · 配置就绪待 push"] --> T02["T02 small 量化模型开放<br/>P0 · q8_0 默认"]
    T01 --> T03["T03 长音频分段内核<br/>P0 · 30s+2s+去重"]
    T01 --> T04["T04 IPC base64 化<br/>P0 · R4 搭车修复"]
    T02 --> T05["T05 验收/脚本/文档<br/>P1 · 9 项 QA"]
    T03 --> T05
    T04 --> T05
    DONE(["可交付：三增量 MVP"])
    T05 --> DONE
    style T01 fill:#2563eb,color:#fff
    style T02 fill:#2563eb,color:#fff
    style T03 fill:#2563eb,color:#fff
    style T04 fill:#2563eb,color:#fff
    style T05 fill:#7c3aed,color:#fff
    style DONE fill:#059669,color:#fff
```

**并行建议**：T01 先行；T02 / T03 / T04 三者互相独立、仅依赖 T01，可三路并行；T05 收尾集成。关键路径 **T01 → T03/T04 → T05**。

## G4 共享知识 / 跨文件约定

| 类别 | 约定 |
| --- | --- |
| 版本锁 | Tauri `=2.9.5`、`whisper-rs =0.16.0`、vendored whisper.cpp 1.8.3；**本期不升级**（`ByteArray` 仍不可用，故走 base64） |
| 时间戳 | whisper 原生为**百分秒**，×10 得 ms；分段后叠加 `chunk.start_samples * 1000 / 16000`；前端 `offset = startMs / 1000`。升级 whisper-rs 时用 `jfk.wav` 已知时间戳回归 |
| IPC 错误 | 沿用 `{ kind, message }` + `AppError::Whisper`，中文消息；`ipc.ts::callSafe` 统一处理，组件内不散落 try/catch |
| 二进制 wire | 新约定：`wav`/`pcm` 入参为 **base64 字符串**；JS 分块 `0x8000` 编码；Rust 用 `base64 0.22` STANDARD 解码；不再出现 number 数组 |
| 模型命名 | `tiny` / `base` / `small-q8_0` / `small-q5_1` / `small`（完整，仅手动）；文件名 `ggml-<name>.bin`；落盘 `<data_dir>/models/`；**永不入库** |
| 进度事件 | 下载 `whisper://download-progress` `{model,downloaded,total,percent}`；转写 `whisper://transcribe-progress` `{chunk,total,percent}`（仅 segmented 时发） |
| 分段阈值 | `<60 s` 不分片（保护现有 QA 基线）；`>=60 s` 用 30 s 窗 + 2 s overlap；重叠区只做同形去重 + 时间单调化，不做语义去重 |
| 性能口径 | 不承诺固定实时倍率；UI 文案"约 5–30 秒"；量化收益表述为"体积更小、下载更快"，**不写"量化加速"** |
| CI 边界 | 本环境只做配置与静态核对；跨平台产物由 GitHub runner 产出；macOS ad-hoc / Windows 未签名 / Release 为草稿，均已写入 releaseBody |
| 诚实项 | `ggml-small-q5_0.bin` 不存在；whisper.cpp 内部已有滑动窗口（长音频未截断）；VAD 模型 URL 404 → P2；口语化错字（如「会议记要」）不是繁简转换职责 |

---

# Part H · 待明确事项（附建议默认值，可直接拍板）

| # | 问题 | 建议默认值 | 理由 |
| --- | --- | --- | --- |
| Q1 | Release 触发方式 | **tag `app-v*` + `releaseDraft: true`** | 人工核对后再发布，避免误发；改 `releaseDraft: false` 即自动公开 |
| Q2 | Windows 是否同时出 MSI | **本期只出 NSIS** | MSI 需 WiX 环境，先跑通一种；需要时在 args 加 `msi` |
| Q3 | macOS 是否做正式签名/公证 | **本期 ad-hoc** | 需 Apple Developer 账号与 Secrets；先验证构建链路 |
| Q4 | small 默认选 q8_0 还是 q5_1 | **q8_0**（252 MiB，质量不掉） | 实测 q5_1 更慢且有质量退化；q5_1 留作"网络差/磁盘紧"备选 |
| Q5 | 分段阈值 60 s 是否可调 | **常量，先不可调** | 减少设置项；若用户反馈长录音体验问题再暴露 |
| Q6 | VAD 何时做 | **P2**，待官方 silero 模型 URL 可用 | 当前 404 且无真实中文长录音样本，做出来无法验证 |
| Q7 | base64 是否单独排期 | **否，与分段同批** | 长音频是 R4 放大器，拆开会导致分段上线即卡顿 |

---

# 附：QA 验收清单（可直接贴给测试）

**CI**
- [ ] `git init && git add .` 后 `git status` 无 `*.bin` / `target/` / `node_modules/`
- [ ] push 后 Actions 出现 4 个矩阵项且全绿
- [ ] artifacts 可下载：macOS arm64/intel 的 `.dmg`+`.app`、Windows `.nsis.exe`、Linux `.deb`+`.AppImage`
- [ ] tag `app-v1.0.0` 触发草稿 Release，含上述安装包

**small**
- [ ] 设置页 small-q8_0 / small-q5_1 可点、可下载、进度条正常
- [ ] q8_0 转写 `zh-test.wav` 为 3 段，关键句「请把会议寄要发送给全体同事」
- [ ] README 速度与质量表与本报告一致

**分段**
- [ ] 10.82 s 仍 3 段（回归）；64.94 s = 18 段；324.72 s = 90 段
- [ ] 时间戳单调递增、无重复丢失、无 >2 s 空洞
- [ ] 64.94 s 收到 3 次 `transcribe-progress`，percent 33/67/100
- [ ] 繁简转换在分段后的每一段都生效

**R4**
- [ ] 10 s WAV IPC 不再出现 16 万元素数组；转写文本与改造前一致
- [ ] `npm run build && npm run tauri build -- --bundles deb,appimage` 本机通过

---

**架构师签署**：以上三项增量均给出可直接实施的配置/代码位置、真实实测依据与明确验收点；凡本环境不能验证者（跨平台 runner 产物、真实会议语音速度、正式签名）均已标注边界，未虚构结论。
