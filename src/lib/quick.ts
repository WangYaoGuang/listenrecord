/**
 * 「速记 / 文本导入」：把一段文字拆成转写片段并生成本地纪要、待办与思维导图。
 * 不调用网络，用于参考听记 v1.5 的「速记」与「上传文本」能力。
 */
import type { Recording } from '../types';
import { buildMindMap, generateSummary, generateTodos } from './nlp';
import { buildSegments, uid } from './utils';

/** 按行、句末标点与过长分句切分文本 */
function splitText(text: string): string[] {
  const pieces: string[] = [];
  for (const rawLine of text.split(/\r?\n+/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const sentences = line.split(/(?<=[。！？!?；;])\s*/).map((item) => item.trim()).filter(Boolean);
    for (const sentence of sentences) {
      if (sentence.length <= 120) {
        pieces.push(sentence);
        continue;
      }
      let buffer = '';
      for (const part of sentence.split(/(?<=[，,、])/)) {
        if (buffer && buffer.length + part.length > 120) {
          pieces.push(buffer.trim());
          buffer = part;
        } else {
          buffer += part;
        }
      }
      if (buffer.trim()) pieces.push(buffer.trim());
    }
  }
  if (pieces.length === 0 && text.trim()) pieces.push(text.trim());
  return pieces;
}

/** 生成一条 source='note' 的本地记录；没有任何文字时返回 null。 */
export function createTextRecord(titleInput: string, textInput: string): Recording | null {
  const text = textInput.trim();
  if (!text) return null;
  const pieces = splitText(text);
  let offset = 0;
  const lines: Array<[string, string, number]> = [];
  for (const piece of pieces) {
    lines.push(['速记', piece, offset]);
    // 约 5 个字符/秒的粗略时间轴，仅用于让片段可排序与显示时间，不代表真实录音时长。
    offset += Math.max(1, Math.round(piece.length / 5));
  }
  const segments = buildSegments(lines);
  const first = pieces[0] ?? '未命名速记';
  const title = (titleInput.trim() || `${first.slice(0, 20)}${first.length > 20 ? '…' : ''}`).slice(0, 60);
  const summary = generateSummary(segments);
  const todos = generateTodos(segments);
  return {
    id: uid('record'),
    title,
    createdAt: new Date().toISOString(),
    duration: offset,
    source: 'note',
    segments,
    summary,
    todos,
    mindmap: buildMindMap(title, segments, summary, todos),
    tags: ['速记', '文本'],
  };
}
