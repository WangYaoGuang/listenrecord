import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Database,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  HardDrive,
  Info,
  KeyRound,
  Loader2,
  LockKeyhole,
  Monitor,
  Moon,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  ScanFace,
  ShieldCheck,
  Sun,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';
import type {
  AppSettings,
  AudioDevice,
  FontSize,
  Recording,
  WhisperDownloadProgress,
  WhisperModelStatus,
} from '../types';
import { desktop, exportAllData, isDesktop, onWhisperDownloadProgress } from '../lib/ipc';
import { initializeDesktopStorage, isDesktopFileStorageActive } from '../lib/storage';
import { whisperLanguage } from '../lib/utils';

interface SettingsProps {
  settings: AppSettings;
  records: Recording[];
  onUpdateSettings: (settings: AppSettings) => void;
  onResetData: () => void;
  showToast: (message: string) => void;
}

/** 设置页：外观主题、自定义模型、桌面能力、隐私说明与数据管理 */
export default function Settings({
  settings,
  records,
  onUpdateSettings,
  onResetData,
  showToast,
}: SettingsProps) {
  const [draft, setDraft] = useState<AppSettings['model']>(settings.model);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  // 桌面端能力状态
  const [appVersion, setAppVersion] = useState('—');
  const [dataDir, setDataDir] = useState('—');
  const [autostart, setAutostart] = useState(false);
  const [audioDevices, setAudioDevices] = useState<AudioDevice[]>([]);
  const [busy, setBusy] = useState(false);
  const [migrated, setMigrated] = useState(
    () => isDesktopFileStorageActive() || localStorage.getItem('listenrecord.migrated.v1') === '1',
  );

  // whisper 本地离线转写：模型状态、下载进度与转写测试结果
  const [whisperStatus, setWhisperStatus] = useState<WhisperModelStatus | null>(null);
  const [selectedModel, setSelectedModel] = useState<'tiny' | 'base' | 'small-q8_0' | 'small-q5_1'>('base');
  const [downloadProgress, setDownloadProgress] = useState<WhisperDownloadProgress | null>(null);
  const [whisperBusy, setWhisperBusy] = useState(false);
  const [whisperTest, setWhisperTest] = useState<{ ok: boolean; message: string } | null>(null);
  const unlistenProgressRef = useRef<(() => void) | null>(null);
  const lastModelRef = useRef(settings.model);
  /** BUG-3：只接受当前正在下载的模型的进度事件，避免旧事件/切换模型串台 */
  const activeDownloadRef = useRef<string | null>(null);
  /** BUG-6：成功后短暂保留 100% 进度条，卸载时清理定时器 */
  const progressClearTimerRef = useRef<number | null>(null);

  /** F11：外部 hydration 替换 settings.model 时，仅在用户未编辑草稿的情况下同步。 */
  useEffect(() => {
    if (JSON.stringify(draft) === JSON.stringify(lastModelRef.current)) {
      setDraft(settings.model);
    }
    lastModelRef.current = settings.model;
    // draft 故意不进依赖：只在 settings.model 变化时判断一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.model]);

  useEffect(() => {
    if (!isDesktop()) return;
    let alive = true;
    void (async () => {
      const [version, dir, auto, devices] = await Promise.all([
        desktop.version(showToast),
        desktop.dataDir(showToast),
        desktop.autostartEnabled(showToast),
        desktop.listAudioDevices(showToast),
      ]);
      if (!alive) return;
      if (version) setAppVersion(version);
      if (dir) setDataDir(dir);
      setAutostart(auto);
      setAudioDevices(devices ?? []);
    })();
    return () => {
      alive = false;
    };
  }, [showToast]);

  /** 本地模型状态轮询 + 下载进度事件订阅 */
  useEffect(() => {
    if (!isDesktop()) return;
    let alive = true;
    const refresh = () => {
      void desktop.whisperStatus().then((status) => {
        if (alive && status) setWhisperStatus(status);
      });
    };
    refresh();
    // F12：空闲时降频，下载/加载/转写期间由事件与手动刷新驱动。
    const timer = window.setInterval(refresh, 4000);
    void onWhisperDownloadProgress((progress) => {
      if (alive && progress.model === activeDownloadRef.current) setDownloadProgress(progress);
    }).then((unlisten) => {
      if (alive) unlistenProgressRef.current = unlisten;
      else unlisten();
    });
    return () => {
      alive = false;
      window.clearInterval(timer);
      if (progressClearTimerRef.current !== null) {
        window.clearTimeout(progressClearTimerRef.current);
        progressClearTimerRef.current = null;
      }
      unlistenProgressRef.current?.();
      unlistenProgressRef.current = null;
    };
  }, []);

  const desktopOn = isDesktop();
  const monitors = audioDevices.filter((device) => device.isMonitor);
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings.model);

  const saveModel = () => {
    onUpdateSettings({ ...settings, model: draft });
    setTestResult(null);
    showToast('模型配置已保存到本机');
  };

  const testConnection = async () => {
    if (!draft.endpoint.trim()) {
      setTestResult({ ok: false, message: '请先填写接口地址。' });
      return;
    }
    setTesting(true);
    setTestResult(null);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(draft.endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(draft.apiKey ? { Authorization: `Bearer ${draft.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: draft.modelName,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 4,
        }),
      });
      setTestResult({
        ok: response.ok,
        message: response.ok ? `连接成功（HTTP ${response.status}）` : `服务返回 HTTP ${response.status}，请检查密钥与模型名。`,
      });
    } catch (error) {
      const message = error instanceof Error && error.name === 'AbortError'
        ? '请求超时（8 秒），请检查网络或接口地址。'
        : '无法连接，请检查地址与跨域（CORS）设置。密钥只保存在本机。';
      setTestResult({ ok: false, message });
    } finally {
      window.clearTimeout(timeout);
      setTesting(false);
    }
  };

  const setTheme = (theme: 'light' | 'dark') => {
    onUpdateSettings({ ...settings, theme });
    showToast(theme === 'dark' ? '已切换到深色主题' : '已切换到浅色主题');
  };

  const setFontSize = (fontSize: FontSize) => {
    onUpdateSettings({ ...settings, fontSize });
    showToast('字号已更新');
  };

  const handleReset = () => {
    if (!window.confirm('确定清空全部听记、任务与精选并恢复内置演示数据吗？此操作无法撤销。')) return;
    onResetData();
    showToast('已恢复演示数据，个人任务与精选已清空');
  };

  /** 手动备份全部数据，浏览器端给出明确说明而非死按钮 */
  const handleBackup = async () => {
    if (!desktopOn) {
      showToast('浏览器版请用详情页的「导出」逐条归档 Markdown；完整 JSON 备份仅桌面端提供');
      return;
    }
    setBusy(true);
    let path: string | null = null;
    try {
      path = await exportAllData(records, settings, showToast);
    } finally {
      setBusy(false);
    }
    if (path) showToast(`备份已保存到 ${path}`);
  };

  /** 重新检查迁移：同样走确认弹窗 + 备份，不会无感强迁 */
  const handleMigration = async () => {
    if (!window.confirm('重新迁移会用当前浏览器数据覆盖已保存的 records.json / settings.json。\n\n若文件中有更新内容，请先备份。确认继续？')) return;
    setBusy(true);
    let ok = false;
    try {
      ok = await initializeDesktopStorage(showToast, true);
    } finally {
      setBusy(false);
    }
    setMigrated(ok);
  };

  /** 开机自启开关 */
  const handleAutostart = async () => {
    if (!desktopOn) {
      showToast('开机自启仅桌面端支持');
      return;
    }
    setBusy(true);
    const ok = await desktop.setAutostart(!autostart, showToast);
    setBusy(false);
    if (ok) {
      setAutostart(!autostart);
      showToast(autostart ? '已关闭开机自启' : '已开启开机自启');
    }
  };

  /** 重新探测系统音频源 */
  const handleDetectAudio = async () => {
    if (!desktopOn) {
      showToast('系统音频源探测仅桌面端支持');
      return;
    }
    setBusy(true);
    let devices: AudioDevice[] | null = null;
    try {
      devices = await desktop.listAudioDevices(showToast);
    } finally {
      setBusy(false);
    }
    setAudioDevices(devices ?? []);
    const found = (devices ?? []).filter((device) => device.isMonitor);
    showToast(found.length > 0
      ? `检测到 ${found.length} 个系统声音监听源，可在听记页开启`
      : '未检测到系统声音监听源，当前仅支持麦克风录音');
  };

  /** 刷新本地模型状态 */
  const refreshWhisperStatus = async () => {
    const status = await desktop.whisperStatus();
    if (status) setWhisperStatus(status);
  };

  /** 一键下载模型（curl 子进程），完成后自动加载 */
  const handleWhisperDownload = async () => {
    const model = selectedModel;
    activeDownloadRef.current = model;
    setWhisperBusy(true);
    setWhisperTest(null);
    if (progressClearTimerRef.current !== null) {
      window.clearTimeout(progressClearTimerRef.current);
      progressClearTimerRef.current = null;
    }
    setDownloadProgress({ model, downloaded: 0, total: 0, percent: 0 });
    try {
      const info = await desktop.whisperDownload(model, showToast);
      if (info) {
        // BUG-2/3：成功（含「文件已存在」快速路径）后显示 100% 片刻再清除，不再永久停留。
        setDownloadProgress({ model, downloaded: info.sizeBytes, total: info.sizeBytes, percent: 100 });
        progressClearTimerRef.current = window.setTimeout(() => {
          setDownloadProgress(null);
          progressClearTimerRef.current = null;
        }, 1500);
        showToast(`模型 ${info.name} 下载完成，正在加载…`);
        const loaded = await desktop.whisperLoad(info.path, showToast);
        if (loaded) showToast(`本地模型已就绪：${loaded.name}`);
      } else {
        // BUG-6：失败分支（callSafe 已 toast）立即清除进度，避免卡在中间值。
        setDownloadProgress(null);
      }
    } finally {
      activeDownloadRef.current = null;
      setWhisperBusy(false);
      await refreshWhisperStatus();
    }
  };

  /** 加载模型（传 null 时走默认 base 路径） */
  const handleWhisperLoad = async (path: string | null) => {
    setWhisperBusy(true);
    const info = await desktop.whisperLoad(path, showToast);
    setWhisperBusy(false);
    if (info) {
      showToast(`已加载本地模型：${info.name}`);
      await refreshWhisperStatus();
    }
  };

  /** 卸载模型，释放内存 */
  const handleWhisperUnload = async () => {
    setWhisperBusy(true);
    const ok = await desktop.whisperUnload(showToast);
    setWhisperBusy(false);
    if (ok) {
      showToast('本地模型已卸载，内存已释放');
      await refreshWhisperStatus();
    }
  };

  /** 选择磁盘上的 ggml .bin 文件 */
  const handleWhisperChoose = async () => {
    if (!desktopOn) {
      showToast('选择本地模型仅桌面端支持');
      return;
    }
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: 'whisper ggml 模型', extensions: ['bin'] }],
      });
      if (typeof selected === 'string') await handleWhisperLoad(selected);
    } catch (error) {
      showToast(`选择模型失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  /** 试转写：选一个 WAV，展示真实转写文本与片段数（工程师验收入口） */
  const handleWhisperTest = async () => {
    if (!desktopOn || whisperStatus?.state !== 'ready') {
      setWhisperTest({ ok: false, message: '请先下载并加载本地模型，再进行试转写。' });
      return;
    }
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: 'WAV 音频', extensions: ['wav'] }],
      });
      if (typeof selected !== 'string') return;
      setWhisperBusy(true);
      setWhisperTest(null);
      const result = await desktop.whisperTranscribeFile(
        selected,
        whisperLanguage(settings.language),
        showToast,
        settings.transcription?.outputSimplified ?? true,
      );
      setWhisperBusy(false);
      setWhisperTest(result
        ? {
          ok: true,
          message: `${result.segments.length} 段 · ${result.model} · 音频 ${(result.durationMs / 1000).toFixed(1)} 秒\n${result.text.slice(0, 240)}`,
        }
        : { ok: false, message: '转写失败，请查看提示或换一个 16 kHz WAV 文件。' });
    } catch (error) {
      setWhisperBusy(false);
      setWhisperTest({
        ok: false,
        message: `试转写失败：${error instanceof Error ? error.message : String(error)}`,
      });
    }
  };

  /** 实时预览开关：关闭后录音中只留波形，录音结束纯本地转写出稿 */
  const toggleRealtimePreview = () => {
    const next = !(settings.transcription?.realtimePreview ?? true);
    onUpdateSettings({
      ...settings,
      transcription: { ...settings.transcription!, realtimePreview: next },
    });
    showToast(next ? '实时预览已开启（浏览器可能联网）' : '实时预览已关闭，终稿将由本地模型生成');
  };

  /** 简体输出开关：关闭后保留 whisper 原始（可能为繁体）文本 */
  const toggleOutputSimplified = () => {
    const next = !(settings.transcription?.outputSimplified ?? true);
    onUpdateSettings({
      ...settings,
      transcription: { ...settings.transcription!, outputSimplified: next },
    });
    showToast(next ? '本地终稿将转为简体中文' : '本地终稿保留模型原始输出（可能含繁体）');
  };

  /** 切换音频源偏好（桌面端）；无监听源时明确说明降级 */
  const setAudioSource = (source: 'microphone' | 'system+mic') => {
    const next: AppSettings = {
      ...settings,
      desktop: { ...settings.desktop!, audioSource: source },
    };
    onUpdateSettings(next);
    if (source === 'system+mic' && desktopOn && monitors.length === 0) {
      showToast('已保存偏好，但当前无监听源，实际录音仍会降级为仅麦克风');
    } else {
      showToast(source === 'system+mic' ? '已选择「系统声音 + 麦克风」' : '已选择「仅麦克风」');
    }
  };

  const whisperStateLabel: Record<string, string> = {
    unloaded: '未加载',
    loading: '加载中',
    ready: '就绪',
    busy: '转写中',
    error: '错误',
  };
  const whisperStateClass: Record<string, string> = {
    unloaded: '!bg-slate-100 !text-slate-500 dark:!bg-slate-800',
    loading: '!bg-amber-50 !text-amber-600 dark:!bg-amber-900/20',
    ready: '!bg-emerald-50 !text-emerald-600 dark:!bg-emerald-900/20',
    busy: '!bg-blue-50 !text-blue-600 dark:!bg-blue-900/20',
    error: '!bg-rose-50 !text-rose-600 dark:!bg-rose-900/20',
  };

  const privacyItems = [
    { icon: HardDrive, title: '录音与转写', desc: '桌面端系统声音采集会写入本机数据目录，麦克风 PCM 与浏览器端录音仅留在内存。', tag: '留在本机' },
    { icon: ScanFace, title: '说话人标记', desc: '说话人由你手动标记，不做声纹分离，也不上传任何声纹特征。', tag: '留在本机' },
    { icon: Database, title: '知识库检索', desc: '关键词与二元分词打分全部本地执行，问题不上传。', tag: '留在本机' },
    { icon: Cpu, title: 'AI 纪要 / 待办 / 思维导图', desc: '使用本地规则引擎生成；除你手动点击「测试连接」发送的 ping 外，不向外部发送文字。', tag: '本机生成' },
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white sm:text-3xl">设置</h1>
        <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">主题、模型与隐私偏好，全部保存在你的设备上。</p>
      </div>

      {/* 桌面端专属：存储 / 窗口 / 音频 / 能力入口 */}
      {desktopOn && (
        <section className="card p-6">
          <div className="flex items-center gap-2">
            <Monitor size={18} className="text-brand-500" />
            <h2 className="section-title">桌面端能力</h2>
            <span className="chip ml-auto">v{appVersion}</span>
          </div>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            单实例、系统托盘、关闭最小化到托盘、开机自启与本地文件读写已启用。
          </p>

          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-100 p-4 dark:border-slate-800">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
                <FolderOpen size={15} className="text-brand-500" /> 数据目录
              </div>
              <p className="mt-2 break-all font-mono text-[11px] leading-relaxed text-slate-700 dark:text-slate-300">{dataDir}</p>
              <div className="mt-2 flex items-center gap-1.5 text-[11px]">
                <span className={`h-1.5 w-1.5 rounded-full ${migrated ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                <span className="text-slate-500">{migrated ? '已迁移到文件存储（保留浏览器副本）' : '兼容模式（localStorage）'}</span>
              </div>
            </div>

            <div className="rounded-xl border border-slate-100 p-4 dark:border-slate-800">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
                <Power size={15} className="text-brand-500" /> 开机自启
              </div>
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">登录系统后自动在后台启动听记。</p>
              <button onClick={handleAutostart} disabled={busy} className="btn-outline mt-3 !py-1.5 !text-xs disabled:opacity-50">
                {autostart ? '已开启 · 点击关闭' : '未开启 · 点击开启'}
              </button>
            </div>
          </div>

          <div className="mt-4 rounded-xl border border-slate-100 p-4 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
                <Wifi size={15} className="text-brand-500" /> 系统音频源
              </div>
              <button onClick={handleDetectAudio} disabled={busy} className="btn-ghost !px-2 !py-1 !text-[11px]">
                <RefreshCw size={13} /> 重新探测
              </button>
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
              {monitors.length > 0
                ? `检测到 ${monitors.length} 个监听源：${monitors.map((device) => device.name).join('、')}`
                : '未检测到 PulseAudio/PipeWire 监听源：系统声音采集不可用，录音将仅使用麦克风（不会中断）。'}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {(['microphone', 'system+mic'] as const).map((source) => (
                <button
                  key={source}
                  onClick={() => setAudioSource(source)}
                  className={`rounded-lg border px-3 py-1.5 text-[11px] font-medium transition ${
                    (settings.desktop?.audioSource ?? 'microphone') === source
                      ? 'border-brand-400 bg-brand-50 text-brand-600 dark:bg-brand-900/30 dark:text-brand-300'
                      : 'border-slate-200 text-slate-500 dark:border-slate-700'
                  }`}
                >
                  {source === 'microphone' ? '仅麦克风' : '系统声音 + 麦克风'}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            <button onClick={handleBackup} disabled={busy} className="btn-outline !text-xs disabled:opacity-50">
              <Download size={15} /> 备份全部数据（JSON）
            </button>
            <button
              onClick={handleMigration}
              disabled={busy || migrated}
              title={migrated ? '已迁移到文件存储，无需重复迁移（重复迁移会用浏览器缓存覆盖文件）' : undefined}
              className="btn-outline !text-xs disabled:opacity-50"
            >
              <Database size={15} /> 重新检查数据迁移
            </button>
            <button
              disabled
              title="本期未启用自动更新，不会联网检查"
              className="btn-outline !text-xs opacity-50"
            >
              <Info size={15} /> 检查更新（本期未启用）
            </button>
            <button
              onClick={() => document.getElementById('whisper-model-card')?.scrollIntoView({ behavior: 'smooth' })}
              className="btn-outline !text-xs"
            >
              <Cpu size={15} /> 本地离线转写模型
            </button>
          </div>
          <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-slate-400">
            <Info size={13} className="mt-0.5 shrink-0" />
            关闭窗口会最小化到系统托盘；请通过托盘菜单「退出听记」真正退出。数据迁移始终弹窗确认并先备份，不会无感强迁。
          </p>
        </section>
      )}

      {/* whisper-rs 本地离线转写模型（桌面端） */}
      {desktopOn && (
        <section id="whisper-model-card" className="card p-6">
          <div className="flex flex-wrap items-center gap-2">
            <Cpu size={18} className="text-brand-500" />
            <h2 className="section-title">本地离线转写（whisper-rs）</h2>
            <span className={`chip ml-auto ${whisperStateClass[whisperStatus?.state ?? 'unloaded']}`}>
              {whisperStateLabel[whisperStatus?.state ?? 'unloaded']}
            </span>
          </div>
          <p className="mt-1 text-sm leading-relaxed text-slate-500 dark:text-slate-400">
            音频在本机用 whisper.cpp 整段转写，模型不随安装包分发；录音结束后自动覆盖为本地终稿。
            {whisperStatus?.whisperCppVersion ? ` · whisper.cpp ${whisperStatus.whisperCppVersion}` : ''}
          </p>
          {whisperStatus?.message && (
            <p className="mt-2 text-[11px] text-slate-400">{whisperStatus.message}</p>
          )}
          {whisperStatus?.modelPath && (
            <p className="mt-1 break-all font-mono text-[11px] text-slate-400">{whisperStatus.modelPath}</p>
          )}

          {/* 模型选择 */}
          <div className="mt-5">
            <label className="mb-2 block text-xs font-medium text-slate-600 dark:text-slate-300">模型</label>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {([
                { key: 'tiny', size: '74 MiB', note: '仅冒烟，中文很差' },
                { key: 'base', size: '141 MiB', note: '默认，中文基本可用' },
                { key: 'small-q8_0', size: '252 MiB', note: '推荐 · 中文≈完整 small' },
                { key: 'small-q5_1', size: '181 MiB', note: '最小体积 · 质量略降' },
              ] as const).map((item) => (
                <button
                  key={item.key}
                  onClick={() => setSelectedModel(item.key)}
                  disabled={whisperBusy}
                  className={`rounded-xl border px-3 py-2.5 text-left text-xs transition disabled:opacity-50 ${
                    selectedModel === item.key
                      ? 'border-brand-400 bg-brand-50 text-brand-700 dark:border-brand-700 dark:bg-brand-900/30 dark:text-brand-200'
                      : 'border-slate-200 text-slate-500 hover:border-brand-300 dark:border-slate-700 dark:text-slate-400'
                  }`}
                >
                  <span className="block font-semibold">{item.key} · {item.size}</span>
                  <span className="mt-0.5 block text-[11px] opacity-70">{item.note}</span>
                </button>
              ))}
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
              量化版体积更小、下载更快，但速度不保证提升（本机实测 4 线程最优）；完整 small（465 MiB）不提供一键下载，可用「选择本地 .bin」手动加载。
            </p>
          </div>

          {/* 下载进度 */}
          {downloadProgress && (
            <div className="mt-4 rounded-xl bg-slate-50 px-3 py-2.5 dark:bg-slate-800/50">
              <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                <span>下载 {downloadProgress.model}：{(downloadProgress.downloaded / 1048576).toFixed(1)} / {(downloadProgress.total / 1048576).toFixed(1)} MiB</span>
                <span>{Math.max(0, Math.min(100, downloadProgress.percent)).toFixed(1)}%</span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                <div className="h-full rounded-full bg-brand-500 transition-[width]" style={{ width: `${Math.max(0, Math.min(100, downloadProgress.percent))}%` }} />
              </div>
            </div>
          )}

          {/* 操作按钮 */}
          <div className="mt-5 flex flex-wrap gap-2">
            <button onClick={handleWhisperDownload} disabled={whisperBusy} className="btn-primary !text-xs disabled:opacity-50">
              {whisperBusy ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
              下载并加载 {selectedModel}
            </button>
            <button onClick={handleWhisperChoose} disabled={whisperBusy} className="btn-outline !text-xs disabled:opacity-50">
              <FolderOpen size={15} /> 选择本地 .bin
            </button>
            <button onClick={() => handleWhisperLoad(null)} disabled={whisperBusy} className="btn-outline !text-xs disabled:opacity-50">
              加载默认 base
            </button>
            <button onClick={handleWhisperUnload} disabled={whisperBusy || whisperStatus?.state !== 'ready'} className="btn-outline !text-xs disabled:opacity-50">
              <Trash2 size={15} /> 卸载模型
            </button>
            <button onClick={handleWhisperTest} disabled={whisperBusy || whisperStatus?.state !== 'ready'} className="btn-outline !text-xs disabled:opacity-50">
              <ScanFace size={15} /> 测试转写 WAV
            </button>
          </div>

          {whisperTest && (
            <pre className={`mt-4 whitespace-pre-wrap rounded-xl px-3 py-2.5 text-[11px] leading-relaxed ${whisperTest.ok ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300' : 'bg-rose-50 text-rose-600 dark:bg-rose-900/20 dark:text-rose-300'}`}>
              {whisperTest.message}
            </pre>
          )}

          {/* 实时预览开关 */}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 p-4 dark:border-slate-800">
            <div>
              <p className="text-xs font-medium text-slate-700 dark:text-slate-200">Web Speech 实时预览</p>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                默认开启；浏览器可能联网上传音频。关闭后只用本地模型出终稿。
              </p>
            </div>
            <button onClick={toggleRealtimePreview} className="btn-outline !py-1.5 !text-xs">
              {(settings.transcription?.realtimePreview ?? true) ? '已开启 · 点击关闭' : '已关闭 · 点击开启'}
            </button>
          </div>

          {/* 简体输出开关 */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 p-4 dark:border-slate-800">
            <div>
              <p className="text-xs font-medium text-slate-700 dark:text-slate-200">本地终稿输出简体</p>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                默认开启：用内置繁简映射表把繁体字形转为简体（不发送提示词）。关闭则保留模型原始输出（可能含繁体），用于原文对照。
              </p>
            </div>
            <button onClick={toggleOutputSimplified} className="btn-outline !py-1.5 !text-xs">
              {(settings.transcription?.outputSimplified ?? true) ? '已开启 · 点击关闭' : '已关闭 · 点击开启'}
            </button>
          </div>
          <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-slate-400">
            <Info size={13} className="mt-0.5 shrink-0" />
            CPU 转写非流式：约 5–30 秒出终稿；base 约 200–400 MB 内存。模型下载失败时可手动下载 ggml-base.bin 到数据目录的 models/ 后「选择本地 .bin」。
          </p>
        </section>
      )}

      {/* 外观 */}
      <section className="card p-6">
        <div className="flex items-center gap-2">
          <Sun size={18} className="text-amber-500" />
          <h2 className="section-title">外观主题</h2>
        </div>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">跟随系统、浅色与深色主题真实生效，记忆你的选择。</p>
        <div className="mt-4 grid grid-cols-3 gap-3 sm:max-w-md">
          <button
            onClick={() => onUpdateSettings({ ...settings, theme: 'system' })}
            className={`flex items-center justify-center gap-2 rounded-xl border px-4 py-3 text-sm font-medium transition ${
              settings.theme === 'system'
                ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300'
                : 'border-slate-200 text-slate-500 hover:border-brand-300 dark:border-slate-700'
            }`}
          >
            <Monitor size={17} /> 跟随系统
            {settings.theme === 'system' && <CheckCircle2 size={15} />}
          </button>
          <button
            onClick={() => setTheme('light')}
            className={`flex items-center justify-center gap-2 rounded-xl border px-4 py-3 text-sm font-medium transition ${
              settings.theme === 'light'
                ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300'
                : 'border-slate-200 text-slate-500 hover:border-brand-300 dark:border-slate-700'
            }`}
          >
            <Sun size={17} /> 浅色
            {settings.theme === 'light' && <CheckCircle2 size={15} />}
          </button>
          <button
            onClick={() => setTheme('dark')}
            className={`flex items-center justify-center gap-2 rounded-xl border px-4 py-3 text-sm font-medium transition ${
              settings.theme === 'dark'
                ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300'
                : 'border-slate-200 text-slate-500 hover:border-brand-300 dark:border-slate-700'
            }`}
          >
            <Moon size={17} /> 深色
            {settings.theme === 'dark' && <CheckCircle2 size={15} />}
          </button>
        </div>

        <h3 className="mt-6 text-sm font-semibold text-slate-700 dark:text-slate-200">字号（FR-G05）</h3>
        <p className="mt-1 text-xs text-slate-400">全局缩放界面文字，选择后即时预览。</p>
        <div className="mt-3 grid grid-cols-4 gap-2 sm:max-w-md">
          {([['small', '小'], ['normal', '标准'], ['large', '大'], ['xlarge', '超大']] as Array<[FontSize, string]>).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setFontSize(key)}
              className={`rounded-xl border px-3 py-2 text-xs font-medium transition ${
                (settings.fontSize ?? 'normal') === key
                  ? 'border-brand-400 bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300'
                  : 'border-slate-200 text-slate-500 hover:border-brand-300 dark:border-slate-700'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <h3 className="mt-6 text-sm font-semibold text-slate-700 dark:text-slate-200">默认导出格式（FR-S05）</h3>
        <div className="mt-3 flex gap-2">
          {([['md', 'Markdown'], ['txt', '纯文本']] as const).map(([key, label]) => (
            <button
              key={key}
              onClick={() => onUpdateSettings({ ...settings, exportFormat: key })}
              className={`rounded-xl border px-4 py-2 text-xs font-medium transition ${
                (settings.exportFormat ?? 'md') === key
                  ? 'border-brand-400 bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300'
                  : 'border-slate-200 text-slate-500 hover:border-brand-300 dark:border-slate-700'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <h3 className="mt-6 text-sm font-semibold text-slate-700 dark:text-slate-200">键盘快捷键（FR-S03）</h3>
        <div className="mt-3 grid gap-2 text-xs text-slate-500 dark:text-slate-400 sm:grid-cols-2">
          <span>开始速记 <kbd className="rounded border px-1.5 py-0.5 dark:border-slate-700">Ctrl+Alt+Shift+Q</kbd></span>
          <span>麦克风录音 <kbd className="rounded border px-1.5 py-0.5 dark:border-slate-700">R</kbd></span>
          <span>暂停/继续 <kbd className="rounded border px-1.5 py-0.5 dark:border-slate-700">P</kbd></span>
          <span>停止保存 <kbd className="rounded border px-1.5 py-0.5 dark:border-slate-700">S</kbd></span>
        </div>
      </section>

      {/* 自定义模型 */}
      <section className="card p-6">
        <div className="flex items-center gap-2">
          <Cpu size={18} className="text-brand-500" />
          <h2 className="section-title">自定义模型</h2>
        </div>
        <p className="mt-1 text-sm leading-relaxed text-slate-500 dark:text-slate-400">
          实验性配置（尚未接入纪要生成）。当前版本的纪要、待办与思维导图**始终由本机规则引擎生成**，不会发送到任何服务；此处的地址和密钥仅用于下方的「测试连接」探测，不会用于生成摘要。
        </p>
        <div className="mt-5 space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">接口地址（OpenAI 兼容）</label>
            <input
              value={draft.endpoint}
              onChange={(event) => setDraft({ ...draft, endpoint: event.target.value })}
              placeholder="https://api.example.com/v1/chat/completions"
              className="input"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                <KeyRound size={13} /> API 密钥
              </label>
              <div className="relative">
                <input
                  type={showKey ? 'text' : 'password'}
                  value={draft.apiKey}
                  onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })}
                  placeholder="sk-..."
                  className="input !pr-10"
                />
                <button
                  onClick={() => setShowKey((value) => !value)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                >
                  {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">模型名称</label>
              <input
                value={draft.modelName}
                onChange={(event) => setDraft({ ...draft, modelName: event.target.value })}
                placeholder="gpt-4o-mini"
                className="input"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={saveModel} className="btn-primary" disabled={!dirty}>
              <Save size={16} /> 保存配置
            </button>
            <button onClick={testConnection} className="btn-outline" disabled={testing}>
              {testing ? <Loader2 size={16} className="animate-spin" /> : <WifiOff size={16} />} 测试连接
            </button>
            {dirty && <span className="text-xs text-amber-500">有未保存的修改</span>}
          </div>
          {testResult && (
            <div className={`rounded-xl px-3 py-2.5 text-xs ${testResult.ok ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300' : 'bg-rose-50 text-rose-600 dark:bg-rose-900/20 dark:text-rose-300'}`}>
              {testResult.message}
            </div>
          )}
          <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-slate-400">
            <LockKeyhole size={13} className="mt-0.5 shrink-0" />
            密钥以明文保存在本机 {desktopOn ? '数据文件与浏览器缓存' : '浏览器的 localStorage'} 中，请勿在公共设备上使用。测试连接仅发送一个「ping」请求验证可达性，不生成摘要；当前版本没有代码使用此配置生成纪要。
          </p>
        </div>
      </section>

      {/* 隐私说明 */}
      <section className="card p-6">
        <div className="flex items-center gap-2">
          <ShieldCheck size={18} className="text-emerald-500" />
          <h2 className="section-title">隐私说明</h2>
        </div>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">边听，边记。你的声音，只属于你。</p>
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          {privacyItems.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.title} className="rounded-xl border border-slate-100 p-4 dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <Icon size={18} className="text-brand-500" />
                  <span className={`chip !py-0.5 ${item.tag === '留在本机' ? '!bg-emerald-50 !text-emerald-600 dark:!bg-emerald-900/20' : ''}`}>
                    {item.tag}
                  </span>
                </div>
                <h3 className="mt-3 text-sm font-semibold text-slate-800 dark:text-slate-100">{item.title}</h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">{item.desc}</p>
              </div>
            );
          })}
        </div>
        <div className="mt-4 space-y-2">
          <div className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2.5 text-xs text-slate-500 dark:bg-slate-800/50 dark:text-slate-400">
            <WifiOff size={15} className="text-emerald-500" /> 没有统计 SDK，没有埋点，没有后台上传。
          </div>
          <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2.5 text-[11px] leading-relaxed text-amber-700 dark:bg-amber-900/10 dark:text-amber-300">
            <Info size={14} className="mt-0.5 shrink-0" />
            离线边界：Web Speech API 在 Chrome 下可能把音频上传至其服务（可在上方关闭实时预览）；本地 whisper 终稿 100% 在本机计算，模型文件需自行下载。Linux WebKitGTK 支持不稳定时会降级演示模式，演示模式不调用本地模型。自动更新本期未启用，不会联网检查更新。
          </p>
        </div>
      </section>

      {/* 数据管理 */}
      <section className="card p-6">
        <div className="flex items-center gap-2">
          <Database size={18} className="text-slate-500" />
          <h2 className="section-title">数据管理</h2>
        </div>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {desktopOn
            ? '确认迁移后数据保存在应用数据目录，并保留浏览器缓存以便兼容；建议定期用上方按钮导出 JSON 备份。'
            : '数据保存在当前浏览器的 localStorage 中，建议定期导出 Markdown 归档。'}
        </p>
        <button onClick={handleReset} className="btn mt-4 border border-rose-200 text-rose-600 hover:bg-rose-50 dark:border-rose-900 dark:hover:bg-rose-900/20">
          <RotateCcw size={16} /> 清空听记、任务并恢复演示数据
        </button>
        <span className="ml-3 text-xs text-slate-400"><Trash2 size={12} className="mr-1 inline" />此操作不可撤销</span>
      </section>

      <footer className="pb-6 text-center text-xs text-slate-400">
        听记 ListenRecord v1.0 · 边听，边记。让每一段声音，都留下可以行动的答案。
      </footer>
    </div>
  );
}
