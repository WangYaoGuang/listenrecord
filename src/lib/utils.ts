import type { TranscriptSegment } from '../types';

/** 生成简单的唯一 ID（本地优先，无需 uuid 依赖） */
export function uid(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** 秒数 -> mm:ss */
export function formatTime(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** Web Speech 语言标签 → whisper 支持的语言码（当前仅中文 / 英文）。 */
export function whisperLanguage(locale: string | undefined): 'zh' | 'en' {
  return (locale ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

/** 记录来源的展示文案（Web 与桌面导出一致）。 */
export function sourceLabel(source: 'live' | 'demo' | 'file' | 'note' | string): string {
  if (source === 'demo') return '演示数据';
  if (source === 'file') return '文件导入';
  if (source === 'note') return '速记文本';
  return '本机实时听记';
}

/** ISO 时间 -> 友好的中文日期 */
export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '未知时间';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sameDay) return `今天 ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${time}`;
  return `${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
}

/** 从句子数组构造转写片段 */
export function buildSegments(lines: Array<[string, string, number]>): TranscriptSegment[] {
  return lines.map(([speaker, text, offset], index) => ({
    id: `seg_${index}`,
    speaker,
    text,
    offset,
    time: formatTime(offset),
  }));
}

/** 复制到剪贴板，兼容非安全上下文 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/** 触发浏览器下载 */
export function downloadText(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 数组随机取一项 */
export function pick<T>(items: T[]): T | undefined {
  if (items.length === 0) return undefined; // F18：空数组不再返回 undefined 却声明为 T
  return items[Math.floor(Math.random() * items.length)];
}
