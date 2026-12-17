/**
 * 桌面能力桥接层（DesktopBridge）。
 *
 * - `isDesktop()` 通过 Tauri 2 注入的 `__TAURI_INTERNALS__` 判断环境；
 * - `call<T>()` 统一 invoke + 中文错误转换，组件内不散落 try/catch；
 * - 浏览器环境下所有原生调用静默降级，Web 版 `npm run dev` 行为完全不变。
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  disable as disableAutostart,
  enable as enableAutostart,
  isEnabled as isAutostartEnabled,
} from '@tauri-apps/plugin-autostart';
import { save } from '@tauri-apps/plugin-dialog';
import type {
  AppSettings,
  AudioDevice,
  Recording,
  WhisperDownloadProgress,
  WhisperModelInfo,
  WhisperTranscribeProgress,
  WhisperModelStatus,
  WhisperTranscription,
} from '../types';
import { toMarkdown } from './nlp';

type Notify = (message: string) => void;

/** 当前是否运行在 Tauri 桌面容器（Web 版恒为 false）。 */
export function isDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** 把任意 IPC 错误归一为中文可读消息。 */
export function errorMessage(error: unknown): string {
  if (typeof error === 'string' && error.trim()) return error;
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return '操作失败，请稍后重试';
}

/**
 * 调用 Rust 命令。失败时抛出中文 Error，由本模块的 `callSafe` 或调用方统一处理。
 */
export async function call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!isDesktop()) {
    throw new Error('当前运行在浏览器环境，桌面原生功能不可用');
  }
  try {
    return await invoke<T>(cmd, args);
  } catch (error) {
    const message = errorMessage(error);
    console.warn(`[ListenRecord] IPC ${cmd} 调用失败：${message}`, error);
    throw new Error(message);
  }
}

/** 安全调用：错误自动 console.warn + 可选 toast，返回 fallback 而不抛出。 */
export async function callSafe<T>(
  cmd: string,
  args: Record<string, unknown> = {},
  onError?: Notify,
  fallback: T | null = null,
): Promise<T | null> {
  try {
    return await call<T>(cmd, args);
  } catch (error) {
    const message = errorMessage(error);
    onError?.(message);
    return fallback;
  }
}

/**
 * 无返回值命令的安全调用：仅以「是否抛错」判定成败，返回 true / false。
 *
 * Tauri 会把 Rust 的 `()` 序列化为 JS `null`，因此 void 命令不能沿用
 * `callSafe` 的 `null` 失败哨兵，否则成功与失败会混淆或判定被颠倒。
 */
async function callVoidSafe(
  cmd: string,
  args: Record<string, unknown> = {},
  onError?: Notify,
): Promise<boolean> {
  try {
    await call<void>(cmd, args);
    return true;
  } catch (error) {
    onError?.(errorMessage(error));
    return false;
  }
}

/** 打开系统「保存文件」对话框；浏览器环境返回 null。 */
export async function pickSavePath(
  defaultName: string,
  kind: 'md' | 'json' = 'md',
): Promise<string | null> {
  if (!isDesktop()) return null;
  try {
    const filters = kind === 'json'
      ? [{ name: 'JSON 文件', extensions: ['json'] }]
      : [{ name: 'Markdown 文件', extensions: ['md'] }];
    return await save({ defaultPath: defaultName, filters });
  } catch (error) {
    console.warn('[ListenRecord] 保存对话框失败：', error);
    return null;
  }
}

/** 命令 3：写入用户指定路径的文本文件。 */
export async function writeTextFile(path: string, content: string, onError?: Notify): Promise<boolean> {
  return callVoidSafe('write_text_file', { path, content }, onError);
}

/** 命令 5：导出单条纪要；返回实际写入路径，用户取消返回 null。 */
export async function exportRecordingMarkdown(
  record: Recording,
  onError?: Notify,
): Promise<string | null> {
  if (!isDesktop()) return null;
  const safeName = record.title.replace(/[\\/:*?"<>|\r\n]/g, '_').trim().slice(0, 40) || '未命名';
  const path = await pickSavePath(`听记-${safeName}.md`, 'md');
  if (!path) return null;
  return callSafe<string>(
    'export_recording',
    // 传前端渲染好的 Markdown，保证桌面导出与复制/Web 下载内容一致（本地化时间等）。
    { record, targetPath: path, format: 'md', markdown: toMarkdown(record) },
    onError,
  );
}

/** 导出全部数据为 JSON 备份（迁移前的保护性备份）。 */
export async function exportAllData(
  records: Recording[],
  settings: AppSettings,
  onError?: Notify,
): Promise<string | null> {
  if (!isDesktop()) return null;
  const path = await pickSavePath('listenrecord-backup.json', 'json');
  if (!path) return null;
  const payload = JSON.stringify(
    { version: 1, exportedAt: new Date().toISOString(), records, settings },
    null,
    2,
  );
  const ok = await writeTextFile(path, payload, onError);
  return ok ? path : null;
}

/**
 * 监听 whisper 模型下载进度事件；返回取消监听函数。
 * 浏览器环境返回空操作，保证 Web 版行为不变。
 */
export async function onWhisperDownloadProgress(
  onProgress: (progress: WhisperDownloadProgress) => void,
): Promise<() => void> {
  if (!isDesktop()) return () => undefined;
  try {
    return await listen<WhisperDownloadProgress>('whisper://download-progress', (event) => {
      onProgress(event.payload);
    });
  } catch (error) {
    console.warn('[ListenRecord] 监听 whisper 下载进度失败：', error);
    return () => undefined;
  }
}

/**
 * 监听长音频分段转写进度；仅在 ≥60 s 的分段路径上由后端发出。
 */
export async function onTranscribeProgress(
  onProgress: (progress: WhisperTranscribeProgress) => void,
): Promise<() => void> {
  if (!isDesktop()) return () => undefined;
  try {
    return await listen<WhisperTranscribeProgress>('whisper://transcribe-progress', (event) => {
      onProgress(event.payload);
    });
  } catch (error) {
    console.warn('[ListenRecord] 监听转写进度失败：', error);
    return () => undefined;
  }
}

/** 字节流 → base64；按 0x8000 分块，避免大数组展开触发调用栈溢出。 */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/** 桌面能力便捷封装：既有命令 + 系统声音暂停/继续 + 7 个 whisper 命令 + 自启插件。 */
export const desktop = {
  /** 命令 1 */
  version: (onError?: Notify) => callSafe<string>('app_version', {}, onError),
  /** 命令 2 */
  dataDir: (onError?: Notify) => callSafe<string>('get_app_data_dir', {}, onError),
  /** 命令 4 */
  readTextFile: (path: string, onError?: Notify) =>
    callSafe<string>('read_text_file', { path }, onError),
  /** 命令 6 */
  listAudioDevices: (onError?: Notify) =>
    callSafe<AudioDevice[]>('list_audio_devices', {}, onError, []),
  /** 命令 7 */
  startSystemAudioCapture: (deviceId: string | null, onError?: Notify): Promise<boolean> =>
    callVoidSafe('start_system_audio_capture', { deviceId }, onError),
  /** 命令 8 */
  stopSystemAudioCapture: (onError?: Notify) =>
    callSafe<string>('stop_system_audio_capture', {}, onError),
  /** 暂停系统声音采集（仅 Linux 原生采集有实际进程） */
  pauseSystemAudioCapture: (onError?: Notify): Promise<boolean> =>
    callVoidSafe('pause_system_audio_capture', {}, onError),
  /** 继续系统声音采集 */
  resumeSystemAudioCapture: (onError?: Notify): Promise<boolean> =>
    callVoidSafe('resume_system_audio_capture', {}, onError),
  /** 命令 9 */
  migrateFromLocalStorage: (payload: string, onError?: Notify): Promise<boolean> =>
    callVoidSafe('migrate_from_localstorage', { payload }, onError),

  // ── whisper-rs 本地离线转写（7 个新增命令） ──────────────────────────────
  /** 查询模型状态：轮询用，失败只在控制台提示，不打扰用户 */
  whisperStatus: (): Promise<WhisperModelStatus | null> =>
    callSafe<WhisperModelStatus>('whisper_get_status'),
  /** 加载模型；path=null 使用默认 base 模型 */
  whisperLoad: (path: string | null, onError?: Notify): Promise<WhisperModelInfo | null> =>
    callSafe<WhisperModelInfo>('whisper_load_model', { path }, onError),
  /** 卸载模型并释放内存 */
  whisperUnload: (onError?: Notify): Promise<boolean> =>
    callVoidSafe('whisper_unload_model', {}, onError),
  /** 一键下载模型（进度走 whisper://download-progress 事件） */
  whisperDownload: (model: string, onError?: Notify): Promise<WhisperModelInfo | null> =>
    callSafe<WhisperModelInfo>('whisper_download_model', { model }, onError),
  /**
   * 转写内存 WAV。Tauri 2.9.5 无 ByteArray，改走 base64 字符串
   * （比 number 数组小 2.68×、编码快约 13×）。
   */
  whisperTranscribeWav: (
    wav: Uint8Array,
    language: string,
    onError?: Notify,
    persist = false,
    outputSimplified = true,
  ): Promise<WhisperTranscription | null> =>
    callSafe<WhisperTranscription>(
      'whisper_transcribe_wav',
      { wav: bytesToBase64(wav), language, persist, outputSimplified },
      onError,
    ),
  /** 转写磁盘 WAV（样例 / 系统声音） */
  whisperTranscribeFile: (
    path: string,
    language: string,
    onError?: Notify,
    outputSimplified = true,
    removeAfter = false,
  ): Promise<WhisperTranscription | null> =>
    callSafe<WhisperTranscription>(
      'whisper_transcribe_file',
      { path, language, outputSimplified, removeAfter },
      onError,
    ),
  /** 内存 PCM16 直传（P1 能力，已实现） */
  whisperTranscribePcm16: (
    pcm: Int16Array,
    sampleRate: number,
    language: string,
    onError?: Notify,
    outputSimplified = true,
  ): Promise<WhisperTranscription | null> =>
    callSafe<WhisperTranscription>(
      'whisper_transcribe_pcm16',
      {
        pcm: bytesToBase64(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)),
        sampleRate,
        language,
        outputSimplified,
      },
      onError,
    ),

  /** 开机自启状态（插件能力，非 9 个自定义命令之一） */
  autostartEnabled: async (onError?: Notify): Promise<boolean> => {
    if (!isDesktop()) return false;
    try {
      return await isAutostartEnabled();
    } catch (error) {
      console.warn('[ListenRecord] 读取开机自启状态失败：', error);
      onError?.(errorMessage(error));
      return false;
    }
  },

  /** 开关开机自启 */
  setAutostart: async (enabled: boolean, onError?: Notify): Promise<boolean> => {
    if (!isDesktop()) {
      onError?.('开机自启仅桌面端支持，浏览器环境已忽略');
      return false;
    }
    try {
      if (enabled) await enableAutostart();
      else await disableAutostart();
      return true;
    } catch (error) {
      console.warn('[ListenRecord] 设置开机自启失败：', error);
      onError?.(errorMessage(error));
      return false;
    }
  },
};
