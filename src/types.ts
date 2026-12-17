/** 听记应用的核心数据类型定义 */

/** 单个语音转写片段（一句话） */
export interface TranscriptSegment {
  id: string;
  /** 说话人标识，如「说话人 1」 */
  speaker: string;
  /** 句子正文 */
  text: string;
  /** 相对录音起点的秒数 */
  offset: number;
  /** 格式化后的时间戳 mm:ss */
  time: string;
}

/** 待办事项 */
export interface TodoItem {
  id: string;
  text: string;
  done: boolean;
  /** 责任人（来自说话人标记） */
  assignee: string;
}

/** 思维导图节点 */
export interface MindMapNode {
  id: string;
  label: string;
  children: MindMapNode[];
}

/** 一条完整的听记记录（Web / 桌面 / 文件三端结构完全一致） */
export interface Recording {
  id: string;
  title: string;
  /** ISO 8601 UTC 日期字符串 */
  createdAt: string;
  /** 时长（秒） */
  duration: number;
  source: 'live' | 'demo' | 'file' | 'note';
  segments: TranscriptSegment[];
  /** AI 分段小结（要点数组） */
  summary: string[];
  todos: TodoItem[];
  mindmap: MindMapNode;
  tags: string[];
}

/** 用户任务优先级（参考听记 v1.5 的任务中心） */
export type TaskPriority = 'high' | 'medium' | 'low';

/** 任务状态（对齐 SRS FR-T05：待办 / 进行中 / 已完成） */
export type TaskStatus = 'todo' | 'in_progress' | 'done';

/** 用户手工创建的任务；与从听记待办汇总出的任务一起展示 */
export interface UserTask {
  id: string;
  title: string;
  description?: string;
  /** ISO 8601 截止时间（可含时间，可选） */
  dueDate?: string;
  priority: TaskPriority;
  /** 兼容旧数据：done=true 等价 status='done' */
  status: TaskStatus;
  done: boolean;
  createdAt: string;
}

/** 桌面端音频设备：monitor/loopback 源可用于系统声音采集 */
export interface AudioDevice {
  id: string;
  name: string;
  isMonitor: boolean;
}

/** 桌面端专属设置，Web 版不使用但结构保持一致 */
export interface DesktopSettings {
  dataDir: string;
  autostart: boolean;
  audioSource: 'microphone' | 'system+mic';
  minimizeToTray: boolean;
}

/** whisper 本地转写片段（时间戳毫秒，来自 whisper.cpp 百分秒 × 10） */
export interface WhisperSegment {
  startMs: number;
  endMs: number;
  text: string;
}

/** whisper 整段转写结果 */
export interface WhisperTranscription {
  text: string;
  segments: WhisperSegment[];
  language: string;
  durationMs: number;
  /** 用的模型名，供 UI 标注终稿来源 */
  model: string;
  /** 本次输出是否经过繁→简转换（旧数据可能缺此字段） */
  simplified?: boolean;
  /** 分段数（短音频为 1） */
  chunkCount?: number;
  /** 是否走了长音频分段路径 */
  segmented?: boolean;
}

/** whisper 分段转写进度事件载荷 */
export interface WhisperTranscribeProgress {
  chunk: number;
  total: number;
  percent: number;
}

/** whisper 本地模型状态 */
export interface WhisperModelStatus {
  state: 'unloaded' | 'loading' | 'ready' | 'busy' | 'error';
  modelPath: string | null;
  modelName: string | null;
  whisperCppVersion: string;
  message: string;
}

/** whisper 模型信息（下载 / 加载返回） */
export interface WhisperModelInfo {
  name: string;
  path: string;
  sizeBytes: number;
}

/** whisper 模型下载进度事件载荷 */
export interface WhisperDownloadProgress {
  model: string;
  downloaded: number;
  total: number;
  percent: number;
}

/** 转写偏好：实时预览可关闭以启用纯本地链路 */
export interface TranscriptionSettings {
  realtimePreview: boolean;
  /** 本地 whisper 终稿是否转为简体中文（默认 true） */
  outputSimplified: boolean;
}

/** 字号设置（FR-G05：小 / 标准 / 大 / 超大） */
export type FontSize = 'small' | 'normal' | 'large' | 'xlarge';

export const FONT_SCALE: Record<FontSize, number> = {
  small: 0.9,
  normal: 1,
  large: 1.1,
  xlarge: 1.25,
};

/** 用户设置 */
export interface AppSettings {
  theme: 'system' | 'light' | 'dark';
  fontSize?: FontSize;
  /** 默认导出格式（FR-S05） */
  exportFormat?: 'md' | 'txt';
  model: {
    endpoint: string;
    apiKey: string;
    modelName: string;
  };
  /** 识别语言，传给 Web Speech API */
  language: string;
  /** 桌面端设置（可选，Web 版缺省） */
  desktop?: DesktopSettings;
  /** 转写偏好（可选，缺省为开启实时预览） */
  transcription?: TranscriptionSettings;
  /** 任务中心：用户手工创建的个人任务（可选，旧数据缺省为空） */
  tasks?: UserTask[];
  /** 首页「精选听记」的记录 id 列表（最多 8 条，可选） */
  favoriteIds?: string[];
}

/** 知识库检索命中片段 */
export interface SearchHit {
  recordId: string;
  recordTitle: string;
  createdAt: string;
  segment: TranscriptSegment;
  score: number;
  /** 命中的关键词 */
  keywords: string[];
}

/** 应用视图枚举 */
export type ViewName =
  | 'dashboard'
  | 'recorder'
  | 'detail'
  | 'knowledge'
  | 'history'
  | 'tasks'
  | 'schedule'
  | 'settings';
