import { useState, type ReactNode } from 'react';
import { BookOpenText, CornerDownRight, Search, Sparkles } from 'lucide-react';
import type { Recording, SearchHit } from '../types';
import { searchKnowledge } from '../lib/nlp';
import { formatDate } from '../lib/utils';

interface KnowledgeProps {
  records: Recording[];
  onOpenDetail: (id: string) => void;
}

const EXAMPLES = ['上线节奏', '隐私问题', '待办责任人', '灰度', '知识库检索', '方言'];

/** 高亮命中的关键词 */
function highlight(text: string, keywords: string[]): ReactNode {
  const terms = Array.from(new Set(keywords)).filter(Boolean);
  if (terms.length === 0) return text;
  const escaped = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  return text.split(regex).map((part, index) =>
    terms.some((term) => term.toLowerCase() === part.toLowerCase()) ? (
      <mark key={index} className="rounded bg-amber-200/70 px-0.5 text-inherit dark:bg-amber-500/30">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

/** 知识库问答：从历史转写中检索原话片段 */
export default function Knowledge({ records, onOpenDetail }: KnowledgeProps) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searched, setSearched] = useState(false);

  const doSearch = (value: string) => {
    setQuery(value);
    setHits(searchKnowledge(records, value));
    setSearched(true);
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <section className="card overflow-hidden">
        <div className="bg-gradient-to-br from-slate-900 to-brand-900 px-6 py-8 text-white sm:px-10">
          <div className="flex items-center gap-2 text-xs text-brand-200">
            <BookOpenText size={15} /> 本地知识库
          </div>
          <h1 className="mt-3 text-2xl font-bold sm:text-3xl">问一句，找回说过的原话。</h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-300">
            在所有历史听记中检索相关片段，返回原话、说话人与时间戳。检索全程在本机完成，问题不上传。
          </p>
          <div className="mt-6 flex gap-2">
            <div className="relative flex-1">
              <Search size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') doSearch(query);
                }}
                placeholder="例如：上线节奏是怎么安排的？"
                className="w-full rounded-xl border border-white/10 bg-white/10 py-3.5 pl-11 pr-4 text-sm text-white placeholder:text-slate-400 outline-none focus:border-brand-400 focus:bg-white/15"
              />
            </div>
            <button
              onClick={() => doSearch(query)}
              className="btn shrink-0 !bg-white !px-5 !text-slate-900 hover:!bg-slate-100"
            >
              <Sparkles size={16} /> 搜索
            </button>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-400">试试：</span>
            {EXAMPLES.map((example) => (
              <button
                key={example}
                onClick={() => doSearch(example)}
                className="rounded-full border border-white/15 px-3 py-1 text-slate-300 transition hover:border-brand-400 hover:text-white"
              >
                {example}
              </button>
            ))}
          </div>
        </div>
      </section>

      {searched && (
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="section-title">
              {hits.length > 0 ? `找到 ${hits.length} 条相关原话` : '没有找到相关内容'}
            </h2>
            {hits.length > 0 && <span className="text-xs text-slate-400">按相关度排序</span>}
          </div>
          <div className="space-y-3">
            {hits.map((hit, index) => (
              <button
                key={`${hit.recordId}-${hit.segment.id}-${index}`}
                onClick={() => onOpenDetail(hit.recordId)}
                className="card w-full p-5 text-left transition hover:-translate-y-0.5 hover:border-brand-300 dark:hover:border-brand-700"
              >
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  <span className="font-medium text-brand-600 dark:text-brand-300">{hit.recordTitle}</span>
                  <span>·</span>
                  <span>{formatDate(hit.createdAt)}</span>
                  <span>·</span>
                  <span className="font-mono">{hit.segment.time}</span>
                  <span className="chip !py-0.5">{hit.segment.speaker}</span>
                  <span className="ml-auto text-[11px]">相关度 {Math.round(hit.score * 10)}</span>
                </div>
                <p className="mt-3 text-sm leading-relaxed text-slate-700 dark:text-slate-200">
                  <CornerDownRight size={14} className="mr-1 inline text-slate-400" />
                  {highlight(hit.segment.text, hit.keywords)}
                </p>
                <p className="mt-2 text-[11px] text-slate-400">点击查看完整听记 →</p>
              </button>
            ))}
            {hits.length === 0 && (
              <div className="card px-6 py-14 text-center">
                <Search size={28} className="mx-auto text-slate-300" />
                <p className="mt-3 text-sm text-slate-500">换个关键词试试，比如「待办」「灰度」「隐私」。</p>
              </div>
            )}
          </div>
        </section>
      )}

      {!searched && (
        <section className="card px-6 py-14 text-center">
          <BookOpenText size={30} className="mx-auto text-brand-400" />
          <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">
            已有 {records.reduce((sum, record) => sum + record.segments.length, 0)} 条本机知识片段，等待你的提问。
          </p>
        </section>
      )}
    </div>
  );
}
