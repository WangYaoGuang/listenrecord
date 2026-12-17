/**
 * 持久化抽象层。
 *
 * - Web 版：完全沿用 localStorage（零迁移、零行为变化）。
 * - 桌面版：localStorage 作为即时缓存，确认迁移后由 FileStorageAdapter 双写到
 *   `%APPDATA%/listenrecord/records.json` 与 `settings.json`；文件读取失败自动回退缓存。
 */
import { desktop, exportAllData, isDesktop, writeTextFile } from './ipc';
import type { AppSettings, DesktopSettings, FontSize, Recording, TaskStatus, UserTask } from '../types';
import { createSeedRecords } from './seed';

const RECORDS_KEY = 'listenrecord.records.v1';
const SETTINGS_KEY = 'listenrecord.settings.v1';
const THEME_KEY = 'listenrecord.theme.v1';
const MIGRATED_KEY = 'listenrecord.migrated.v1';

export const DEFAULT_DESKTOP: DesktopSettings = {
  dataDir: '',
  autostart: false,
  audioSource: 'microphone',
  minimizeToTray: true,
};

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'light',
  fontSize: 'normal',
  exportFormat: 'md',
  model: {
    endpoint: 'https://api.openai.com/v1/chat/completions',
    apiKey: '',
    modelName: 'gpt-4o-mini',
  },
  language: 'zh-CN',
  desktop: { ...DEFAULT_DESKTOP },
  transcription: { realtimePreview: true, outputSimplified: true },
  tasks: [],
  favoriteIds: [],
};

/** 存储适配器接口：业务组件只依赖它，不感知数据落在内存还是文件。 */
export interface StorageAdapter {
  loadRecords(): Recording[];
  saveRecords(records: Recording[]): void;
  loadSettings(): AppSettings;
  saveSettings(settings: AppSettings): void;
}

/** 浏览器 / 桌面兼容模式：纯 localStorage。 */
class LocalStorageAdapter implements StorageAdapter {
  loadRecords(): Recording[] {
    return readLocalRecords();
  }

  saveRecords(records: Recording[]): void {
    writeLocalRecords(records);
  }

  loadSettings(): AppSettings {
    return readLocalSettings();
  }

  saveSettings(settings: AppSettings): void {
    writeLocalSettings(settings);
  }
}

/** 桌面文件适配器：localStorage 即时生效 + 异步双写到应用数据目录。 */
class FileStorageAdapter implements StorageAdapter {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly dataDir: string) {}

  loadRecords(): Recording[] {
    return readLocalRecords();
  }

  saveRecords(records: Recording[]): void {
    writeLocalRecords(records);
    this.persist('records.json', records);
  }

  loadSettings(): AppSettings {
    return readLocalSettings();
  }

  saveSettings(settings: AppSettings): void {
    writeLocalSettings(settings);
    this.persist('settings.json', settings);
  }

  /** 串行化写文件，避免快速连续保存产生乱序覆盖。 */
  private persist(filename: string, data: unknown): void {
    const path = joinPath(this.dataDir, filename);
    const content = JSON.stringify(data, null, 2);
    this.chain = this.chain
      .then(() => writeTextFile(path, content, (message) => console.warn('[ListenRecord]', message)))
      .then(() => undefined)
      .catch((error: unknown) => console.warn('[ListenRecord] 文件持久化失败，已保留本地缓存。', error));
  }
}

let activeAdapter: StorageAdapter = new LocalStorageAdapter();
/** 本次会话是否已切到桌面文件存储；不依赖可能写入失败的 localStorage 标记。 */
let desktopFileStorageActive = false;

/** 当前生效的适配器。 */
export function getAdapter(): StorageAdapter {
  return activeAdapter;
}

/** 迁移完成后切换到文件适配器。 */
export function activateDesktopStorage(dataDir: string): void {
  activeAdapter = new FileStorageAdapter(dataDir);
  desktopFileStorageActive = true;
}

/** 当前进程是否已经启用桌面文件存储（供设置页展示迁移状态）。 */
export function isDesktopFileStorageActive(): boolean {
  return desktopFileStorageActive;
}

/** 读取全部听记记录；首次使用时写入演示种子数据 */
export function loadRecords(): Recording[] {
  return activeAdapter.loadRecords();
}

/** 保存听记记录（最新在前） */
export function saveRecords(records: Recording[]): void {
  activeAdapter.saveRecords(records);
}

/** 读取设置 */
export function loadSettings(): AppSettings {
  return activeAdapter.loadSettings();
}

/** 保存设置 */
export function saveSettings(settings: AppSettings): void {
  activeAdapter.saveSettings(settings);
}

/** 清空全部记录并恢复演示数据 */
export function resetRecords(): Recording[] {
  const seeded = createSeedRecords();
  saveRecords(seeded);
  return seeded;
}

/**
 * 桌面端首次启动的数据迁移：弹窗确认 + 先备份，再写文件。绝不无感强迁。
 * 返回 true 表示当前已使用文件存储；false 表示保留 localStorage 兼容模式。
 */
/**
 * F5：模块级单例，React 18 StrictMode 下 effect 双执行时只弹一次确认框。
 * force=true 是用户显式点击「重新检查数据迁移」，不复用单例。
 */
let migrationPromise: Promise<boolean> | null = null;

export async function initializeDesktopStorage(
  showToast?: (message: string) => void,
  force = false,
): Promise<boolean> {
  if (force) {
    // 强制迁移（设置页「重新检查数据迁移」）由调用方完成二次确认；成功/失败结果同样写回单例，
    // 避免之前缓存的 false 让后续普通初始化误以为仍处于兼容模式。
    migrationPromise = initializeDesktopStorageImpl(showToast, true);
    return migrationPromise;
  }
  if (!migrationPromise) {
    migrationPromise = initializeDesktopStorageImpl(showToast, false);
  }
  return migrationPromise;
}

async function initializeDesktopStorageImpl(
  showToast?: (message: string) => void,
  force = false,
): Promise<boolean> {
  if (!isDesktop()) return false;
  if (force && desktopFileStorageActive) {
    showToast?.('已在使用桌面数据文件，无需重复迁移');
    return true;
  }
  const dataDir = await desktop.dataDir(showToast);
  if (!dataDir) return false;

  if (!force && localStorage.getItem(MIGRATED_KEY) === '1') {
    activateDesktopStorage(dataDir);
    return true;
  }

  if (!force) {
    // 已有桌面数据文件时优先继续使用文件，而不是重新询问「从浏览器缓存迁移」把它们覆盖掉。
    // 这同时兜底了迁移成功后 localStorage 标记因配额写不进去、下次启动误判为未迁移的情况。
    const existingRecords = await desktop.readTextFile(joinPath(dataDir, 'records.json'));
    const existingSettings = await desktop.readTextFile(joinPath(dataDir, 'settings.json'));
    if (existingRecords !== null || existingSettings !== null) {
      try {
        localStorage.setItem(MIGRATED_KEY, '1');
      } catch (error) {
        console.warn('[ListenRecord] 迁移标记写入失败，但已检测到桌面数据文件，继续使用文件存储。', error);
      }
      activateDesktopStorage(dataDir);
      showToast?.('已检测到桌面数据文件，继续使用文件存储');
      return true;
    }
  }

  // force=true 时调用方（设置页）已弹过确认框，不再重复确认。
  if (!force) {
    const confirmed = window.confirm(
      '听记当前的数据保存在浏览器存储中。\n\n' +
        '是否迁移到桌面数据文件（records.json / settings.json）？\n' +
        '下一步会先弹出备份对话框，将当前数据导出为 JSON。\n\n' +
        '取消则继续使用兼容模式，数据仍保存在 localStorage。',
    );
    if (!confirmed) {
      showToast?.('已保留兼容模式，数据仍保存在 localStorage');
      return false;
    }
  }

  const backupPath = await exportAllData(loadRecords(), loadSettings(), showToast);
  if (!backupPath) {
    showToast?.('已取消备份，迁移中止，原数据未改动');
    return false;
  }

  const payload = JSON.stringify({ records: loadRecords(), settings: loadSettings() });
  const result = await desktop.migrateFromLocalStorage(payload, showToast);
  if (!result) {
    showToast?.('迁移失败，已保留原有浏览器数据');
    return false;
  }

  try {
    localStorage.setItem(MIGRATED_KEY, '1');
  } catch (error) {
    // 迁移本身已成功落盘；本地缓存写不进（例如配额已满）也不能让初始化抛错导致界面卡在未水合状态。
    console.warn('[ListenRecord] 迁移标记写入失败，文件数据已保存。', error);
  }
  activateDesktopStorage(dataDir);
  showToast?.('迁移完成，数据已保存到桌面数据文件');
  return true;
}

/**
 * 从桌面文件恢复数据到 localStorage 缓存，供 App 启动后刷新界面。
 * 文件缺失或格式错误时返回 null，保持现有界面数据不变。
 */
export async function hydrateFromDesktop(
  showToast?: (message: string) => void,
): Promise<{ records: Recording[] | null; settings: AppSettings | null }> {
  const empty = { records: null, settings: null };
  if (!isDesktop() || !desktopFileStorageActive) return empty;
  const dataDir = await desktop.dataDir(showToast);
  if (!dataDir) return empty;

  const recordsRaw = await desktop.readTextFile(joinPath(dataDir, 'records.json'));
  const settingsRaw = await desktop.readTextFile(joinPath(dataDir, 'settings.json'));
  let records: Recording[] | null = null;
  let settings: AppSettings | null = null;

  if (recordsRaw !== null) {
    try {
      const parsed: unknown = JSON.parse(recordsRaw);
      if (Array.isArray(parsed)) {
        records = parsed as Recording[];
      }
    } catch (error) {
      console.warn('[ListenRecord] records.json 格式错误，继续使用本地缓存。', error);
    }
  }
  if (settingsRaw !== null) {
    try {
      const parsed = JSON.parse(settingsRaw) as Partial<AppSettings>;
      settings = normalizeSettings(parsed);
    } catch (error) {
      console.warn('[ListenRecord] settings.json 格式错误，继续使用本地缓存。', error);
    }
  }
  if (settings && records) {
    settings = {
      ...settings,
      favoriteIds: normalizeFavoriteIds(settings.favoriteIds, records),
    };
  }

  // 缓存回写只是加速下次启动；绝不能因为 localStorage 配额不足就丢掉已经解析成功的文件数据，
  // 更不能用旧缓存反写覆盖 records.json（长会议记录超过 5MB 时必然触发）。
  if (records && recordsRaw !== null) {
    try {
      localStorage.setItem(RECORDS_KEY, recordsRaw);
    } catch (error) {
      console.warn('[ListenRecord] records.json 已读取，但浏览器缓存回写失败（容量不足？），仍使用文件数据。', error);
    }
  }
  if (settings && settingsRaw !== null) {
    try {
      localStorage.setItem(SETTINGS_KEY, settingsRaw);
      localStorage.setItem(THEME_KEY, settings.theme);
    } catch (error) {
      console.warn('[ListenRecord] settings.json 已读取，但浏览器缓存回写失败（容量不足？），仍使用文件设置。', error);
    }
  }
  return { records, settings };
}

/** 简单的路径拼接，兼容 Windows 反斜杠与 Linux 斜杠。 */
function joinPath(dir: string, filename: string): string {
  return `${dir.replace(/[\\/]+$/, '')}/${filename}`;
}

/** 读取记录（供 LocalStorageAdapter 使用） */
function readLocalRecords(): Recording[] {
  try {
    const raw = localStorage.getItem(RECORDS_KEY);
    if (!raw) {
      const seeded = createSeedRecords();
      writeLocalRecords(seeded);
      return seeded;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return createSeedRecords();
    return parsed as Recording[];
  } catch {
    return createSeedRecords();
  }
}

/** 写入记录（供 LocalStorageAdapter 使用） */
function writeLocalRecords(records: Recording[]): void {
  try {
    localStorage.setItem(RECORDS_KEY, JSON.stringify(records));
  } catch (error) {
    console.warn('[ListenRecord] 本地存储写入失败，请导出归档后清理旧记录。', error);
  }
}

/** 读取设置并补齐默认值（供 LocalStorageAdapter 使用） */
function readLocalSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const theme = localStorage.getItem(THEME_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<AppSettings>) : {};
    return normalizeSettings(parsed, theme === 'light' || theme === 'dark' ? theme : undefined);
  } catch {
    return {
      ...DEFAULT_SETTINGS,
      model: { ...DEFAULT_SETTINGS.model },
      desktop: { ...DEFAULT_DESKTOP },
      transcription: { ...DEFAULT_SETTINGS.transcription! },
      tasks: [],
      favoriteIds: [],
    };
  }
}

/** 归一化用户任务，丢弃旧数据/损坏文件中的非法条目。 */
const TASK_STATUSES: TaskStatus[] = ['todo', 'in_progress', 'done'];

function normalizeTasks(raw: unknown): UserTask[] {
  if (!Array.isArray(raw)) return [];
  const tasks: UserTask[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Partial<UserTask>;
    if (typeof candidate.id !== 'string' || typeof candidate.title !== 'string') continue;
    if (candidate.id.trim() === '' || candidate.title.trim() === '') continue;
    const legacyDone = candidate.done === true;
    const status = TASK_STATUSES.includes(candidate.status as TaskStatus)
      ? (candidate.status as TaskStatus)
      : (legacyDone ? 'done' : 'todo');
    tasks.push({
      id: candidate.id,
      title: candidate.title,
      description: typeof candidate.description === 'string' ? candidate.description : undefined,
      dueDate: typeof candidate.dueDate === 'string' && !Number.isNaN(new Date(candidate.dueDate).getTime())
        ? candidate.dueDate
        : undefined,
      priority: candidate.priority === 'high' || candidate.priority === 'low' ? candidate.priority : 'medium',
      status,
      done: status === 'done',
      createdAt: typeof candidate.createdAt === 'string'
        ? candidate.createdAt
        : new Date().toISOString(),
    });
  }
  return tasks;
}

function normalizeFavoriteIds(raw: unknown, records?: Recording[] | null): string[] {
  if (!Array.isArray(raw)) return [];
  const ids = raw.filter((item): item is string => typeof item === 'string');
  const allowed = records ? new Set(records.map((record) => record.id)) : null;
  return Array.from(new Set(ids))
    .filter((id) => (allowed ? allowed.has(id) : true))
    .slice(0, 8);
}

/** 归一化设置：确保 desktop 字段始终完整。 */
function normalizeSettings(parsed: Partial<AppSettings>, themeOverride?: 'light' | 'dark'): AppSettings {
  const rawTheme = themeOverride ?? parsed.theme;
  return {
    ...DEFAULT_SETTINGS,
    ...parsed,
    theme: rawTheme === 'light' || rawTheme === 'dark' || rawTheme === 'system' ? rawTheme : DEFAULT_SETTINGS.theme,
    fontSize: (['small', 'normal', 'large', 'xlarge'] as FontSize[]).includes(parsed.fontSize as FontSize)
      ? parsed.fontSize as FontSize
      : DEFAULT_SETTINGS.fontSize,
    exportFormat: parsed.exportFormat === 'txt' ? 'txt' : 'md',
    model: { ...DEFAULT_SETTINGS.model, ...(parsed.model ?? {}) },
    desktop: {
      dataDir: parsed.desktop?.dataDir ?? DEFAULT_DESKTOP.dataDir,
      autostart: parsed.desktop?.autostart ?? DEFAULT_DESKTOP.autostart,
      audioSource: parsed.desktop?.audioSource ?? DEFAULT_DESKTOP.audioSource,
      minimizeToTray: parsed.desktop?.minimizeToTray ?? DEFAULT_DESKTOP.minimizeToTray,
    },
    // F6：新增字段必须显式补默认值，否则老配置迁移后丢失。
    transcription: {
      realtimePreview: parsed.transcription?.realtimePreview
        ?? DEFAULT_SETTINGS.transcription!.realtimePreview,
      outputSimplified: parsed.transcription?.outputSimplified
        ?? DEFAULT_SETTINGS.transcription!.outputSimplified,
    },
    tasks: normalizeTasks(parsed.tasks),
    favoriteIds: normalizeFavoriteIds(parsed.favoriteIds),
  };
}

/** 写入设置（供 LocalStorageAdapter 使用） */
function writeLocalSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    localStorage.setItem(THEME_KEY, settings.theme);
  } catch (error) {
    console.warn('[ListenRecord] 设置保存失败。', error);
  }
}
