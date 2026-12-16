/**
 * 本地规则引擎：AI 小结 / 待办抽取 / 思维导图 / 知识库检索。
 * 所有逻辑均在浏览器内同步完成，不上传任何文字。
 */
import type { MindMapNode, Recording, SearchHit, TodoItem, TranscriptSegment } from '../types';
import { uid } from './utils';

/** 中文常见停用词，用于关键词抽取与检索降噪 */
const STOP_WORDS = new Set([
  '我们', '你们', '他们', '这个', '那个', '一个', '一些', '然后', '其实', '就是', '可以', '需要', '可能',
  '已经', '还是', '这样', '那么', '因为', '所以', '如果', '但是', '大家', '现在', '今天', '刚才', '什么',
  '怎么', '觉得', '知道', '看看', '说一下', '这个', '那个', '进行', '通过', '以及', '还有', '对于', '关于',
  'the', 'and', 'for', 'with', 'that', 'this', 'you', 'are', 'not', 'but', 'has', 'have', 'from',
]);

/** 单字停用词（参与二元词过滤） */
const STOP_CHARS = new Set(['的', '了', '和', '是', '在', '有', '我', '你', '他', '她', '它', '们', '不', '就', '也', '都', '啊', '呢', '吧', '着', '过', '与', '或', '被', '把', '给', '上', '下', '中']);

/** 抽取中文词语片段与英文单词；中文使用二元切分近似分词 */
export function tokenize(text: string): string[] {
  const normalized = text.toLowerCase().replace(/[，。！？、；：,.!?;:"'“”‘’—…\s()[\]{}《》「」]/g, ' ');
  const parts = normalized.split(/\s+/).filter(Boolean);
  const tokens: string[] = [];
  for (const part of parts) {
    if (/^[a-z0-9]+$/.test(part)) {
      if (!STOP_WORDS.has(part)) tokens.push(part);
      continue;
    }
    const chars = Array.from(part);
    for (let i = 0; i < chars.length; i += 1) {
      const ch = chars[i];
      if (STOP_CHARS.has(ch) || STOP_WORDS.has(ch)) continue;
      if (i + 1 < chars.length) {
        const bigram = ch + chars[i + 1];
        // F13：双字停用词（我们/这个/就是…）永不命中单字检查，需在此显式过滤。
        if (!STOP_CHARS.has(chars[i + 1]) && !STOP_WORDS.has(bigram)) tokens.push(bigram);
      } else {
        tokens.push(ch);
      }
    }
  }
  return tokens;
}

/** 统计全文关键词频次，返回按权重排序的词 */
function topKeywords(text: string, limit: number): string[] {
  const freq = new Map<string, number>();
  for (const token of tokenize(text)) {
    freq.set(token, (freq.get(token) ?? 0) + 1);
  }
  return Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1])
    .filter(([word]) => word.length > 1 || /[a-z0-9]/.test(word))
    .slice(0, limit)
    .map(([word]) => word);
}

/** 计算两段文本的字符重合度，用于去重 */
function overlapRatio(a: string, b: string): number {
  const setA = new Set(Array.from(a));
  const setB = new Set(Array.from(b));
  let common = 0;
  setA.forEach((ch) => {
    if (setB.has(ch)) common += 1;
  });
  // F14：Jaccard 相似度，避免 2 字短句被长句判为 100% 重复而误删。
  const union = new Set([...setA, ...setB]).size;
  return common / Math.max(1, union);
}

/**
 * 规则版「AI 分段小结」：按关键词权重、信息密度和位置给句子打分，
 * 然后按时间顺序挑选互不重复的高分句作为要点。
 */
export function generateSummary(segments: TranscriptSegment[], maxPoints = 5): string[] {
  if (segments.length === 0) return [];
  const fullText = segments.map((s) => s.text).join('。');
  const keywords = topKeywords(fullText, 12);
  const weight = new Map(keywords.map((word, index) => [word, keywords.length - index]));

  const scored = segments.map((segment, index) => {
    const tokens = tokenize(segment.text);
    let score = tokens.reduce((sum, token) => sum + (weight.get(token) ?? 0), 0);
    score += Math.min(segment.text.length, 60) / 30; // 信息量适中的句子优先
    if (/\d|%|万元|周|月|日/.test(segment.text)) score += 1.5; // 含数字/时间的信息更关键
    if (/(决定|结论|确认|上线|方案|风险|目标|问题|建议)/.test(segment.text)) score += 2;
    if (index < 3) score += 0.8; // 开场通常交代主题
    return { segment, score, index };
  });

  const selected = scored
    .filter((item) => item.segment.text.length >= 8)
    .sort((a, b) => b.score - a.score);

  const picked: typeof selected = [];
  for (const item of selected) {
    if (picked.length >= maxPoints) break;
    const duplicated = picked.some((p) => overlapRatio(p.segment.text, item.segment.text) > 0.72);
    if (!duplicated) picked.push(item);
  }

  return picked
    .sort((a, b) => a.index - b.index)
    .map((item) => item.segment.text.replace(/^[，。；、\s]+/, '').trim());
}

/** 待办意图关键词 */
// F15：收窄泛化词（「要/请」易把「重要」误判为待办），并去掉重复填词分支。
const ACTION_PATTERN = /(需要|务必|记得|请各|请你|请相关|负责|跟进|确认|提交|安排|推进|准备|输出|整理|联系|同步|下周|明天|本周|尽快|落地|修复|上线|复盘|补充|评估|调研|编写|发送|对接|检查)/;
const FILLER_PREFIX = /^(所以|那么|然后|其实|就是说|嗯|呃|对|好的|另外|还有|我觉得的话|我觉得|我们这边|这个|那个)[，,\s]*/;

/** 从转写中抽取待办事项，带责任人和去重 */
export function generateTodos(segments: TranscriptSegment[]): TodoItem[] {
  const todos: TodoItem[] = [];
  const seen = new Set<string>();
  for (const segment of segments) {
    let text = segment.text.replace(FILLER_PREFIX, '').trim();
    if (text.length < 7 || !ACTION_PATTERN.test(text)) continue;
    // 一句话过长时截取到第一个分句，保证待办短句可读
    const clause = text.split(/[。；;]/).find((part) => ACTION_PATTERN.test(part)) ?? text;
    text = clause.replace(/^[，,、\s]+/, '').trim().slice(0, 64);
    const key = text.replace(/\s/g, '').slice(0, 18);
    if (seen.has(key)) continue;
    seen.add(key);
    todos.push({ id: uid('todo'), text, done: false, assignee: segment.speaker });
    if (todos.length >= 8) break;
  }
  // 兜底：没有明显行动句时，取两句最长发言作为待跟进事项
  if (todos.length === 0 && segments.length > 0) {
    const fallback = [...segments]
      .sort((a, b) => b.text.length - a.text.length)
      .slice(0, 2);
    for (const segment of fallback) {
      todos.push({
        id: uid('todo'),
        text: `跟进：${segment.text.slice(0, 56)}`,
        done: false,
        assignee: segment.speaker,
      });
    }
  }
  return todos;
}

/** 构造思维导图：中心主题 -> 核心议题 / 行动待办 / 参与成员 / 高频关键词 */
export function buildMindMap(
  title: string,
  segments: TranscriptSegment[],
  summary: string[],
  todos: TodoItem[],
): MindMapNode {
  const speakers = Array.from(new Set(segments.map((s) => s.speaker)));
  const keywords = topKeywords(segments.map((s) => s.text).join('。'), 6);

  const branch = (label: string, leaves: string[]): MindMapNode => ({
    id: uid('branch'),
    label,
    children: leaves.map((leaf) => ({ id: uid('leaf'), label: leaf, children: [] })),
  });

  return {
    id: uid('root'),
    label: title,
    children: [
      branch(`核心议题 (${summary.length})`, summary.map((s) => s.slice(0, 38))),
      branch(`行动待办 (${todos.length})`, todos.map((t) => t.text.slice(0, 38))),
      branch(`参与成员 (${speakers.length})`, speakers),
      branch('高频关键词', keywords),
    ].filter((node) => node.children.length > 0),
  };
}

/**
 * 知识库问答式检索：问题分词后对每条转写片段做加权匹配，
 * 同时考虑所在记录标题的相关性，返回带分数的原话片段。
 */
export function searchKnowledge(records: Recording[], query: string, limit = 12): SearchHit[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const rawTokens = tokenize(trimmed);
  const keywords = Array.from(new Set(rawTokens));
  // 极短查询（如单字）也允许直接匹配
  const terms = keywords.length > 0 ? keywords : [trimmed];
  const hits: SearchHit[] = [];

  for (const record of records) {
    const titleLower = record.title.toLowerCase();
    for (const segment of record.segments) {
      const text = segment.text.toLowerCase();
      let score = 0;
      const matched: string[] = [];
      for (const term of terms) {
        const lower = term.toLowerCase();
        if (text.includes(lower)) {
          score += lower.length >= 2 ? 3 : 1.5;
          matched.push(term);
        } else if (titleLower.includes(lower)) {
          score += 0.5;
        }
      }
      if (score <= 0) continue;
      // 短句命中权重略高，避免长句霸榜
      score *= 1 + Math.max(0, 40 - segment.text.length) / 200;
      hits.push({
        recordId: record.id,
        recordTitle: record.title,
        createdAt: record.createdAt,
        segment,
        score,
        keywords: matched,
      });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** 将一条记录导出为 Markdown */
export function toMarkdown(record: Recording): string {
  const lines: string[] = [
    `# ${record.title}`,
    '',
    `> 记录时间：${new Date(record.createdAt).toLocaleString('zh-CN')}  `,
    `> 时长：${Math.floor(record.duration / 60)} 分 ${Math.floor(record.duration % 60)} 秒  `,
    `> 来源：${record.source === 'demo' ? '演示数据' : '本机实时听记'}`,
    '',
    '## AI 会议纪要',
    '',
    ...(record.summary.length > 0 ? record.summary.map((item) => `- ${item}`) : ['- 暂无小结']),
    '',
    '## 待办事项',
    '',
    ...(record.todos.length > 0
      ? record.todos.map((todo) => `- [${todo.done ? 'x' : ' '}] ${todo.text}（${todo.assignee}）`)
      : ['- 暂无待办']),
    '',
    '## 完整转写',
    '',
    ...record.segments.map((segment) => `**${segment.time} ${segment.speaker}**：${segment.text}`),
    '',
    '---',
    '',
    '*由 听记 ListenRecord 生成 · 数据仅保存在本机*',
  ];
  return lines.join('\n');
}
