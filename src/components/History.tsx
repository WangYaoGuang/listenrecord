import { useMemo, useState } from 'react';
import { ArrowRight, FileAudio, Mic, Search, Sparkles, Trash2 } from 'lucide-react';
import type { Recording } from '../types';
import { formatDate, formatTime } from '../lib/utils';

interface HistoryProps {
  records: Recording[];
  onOpenDetail: (id: string) => void;
  onDelete: (id: string) => void;
  onStart: () => void;
}

type Filter = 'all' | 'live' | 'demo' | 'note';
type SortMode = 'newest' | 'oldest' | 'longest' | 'shortest';

const SORT_LABEL: Record<SortMode, string> = {
  newest: '最新优先',
  oldest: '最早优先',
  longest: '时长最长',
  shortest: '时长最短',
};

/** 历史记录：搜索、筛选、删除与详情入口 */
export default function History({ records, onOpenDetail, onDelete, onStart }: HistoryProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<SortMode>('newest');
  const [tag, setTag] = useState<string>('all');

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const record of records) for (const item of record.tags) set.add(item);
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN')).slice(0, 20);
  }, [records]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return records
      .filter((record) => (filter === 'all' ? true : record.source === filter))
      .filter((record) => tag === 'all' || record.tags.includes(tag))
      .filter((record) =>
        !keyword ||
        `${record.title} ${record.tags.join(' ')} ${record.summary.join(' ')} ${record.segments.map((s) => s.text).join(' ')}`
          .toLowerCase()
          .includes(keyword),
      )
      .sort((a, b) => {
        switch (sort) {
          case 'oldest': return +new Date(a.createdAt) - +new Date(b.createdAt);
          case 'longest': return b.duration - a.duration;
          case 'shortest': return a.duration - b.duration;
          default: return +new Date(b.createdAt) - +new Date(a.createdAt);
        }
      });
  }, [records, query, filter, tag, sort]);

  const handleDelete = (record: Recording) => {
    if (window.confirm(`确定删除「${record.title}」吗？删除后无法恢复。`)) onDelete(record.id);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white sm:text-3xl">历史记录</h1>
          <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">所有听记都保存在本机，共 {records.length} 条。</p>
        </div>
        <button onClick={onStart} className="btn-primary">
          <Mic size={16} /> 新建听记
        </button>
      </div>

      <section className="card p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索标题、纪要或转写内容…"
              className="input !pl-10"
            />
          </div>
          <div className="flex gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
            {([
              ['all', '全部'],
              ['live', '实时听记'],
              ['demo', '演示数据'],
              ['note', '速记文本'],
            ] as Array<[Filter, string]>).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setFilter(key)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  filter === key
                    ? 'bg-white text-brand-600 shadow-sm dark:bg-slate-900 dark:text-brand-300'
                    : 'text-slate-500 hover:text-slate-700 dark:text-slate-400'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {/* FR-R16：标签筛选 + FR-R06：四种排序 */}
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
          <span className="text-[11px] text-slate-400">标签</span>
          <button
            onClick={() => setTag('all')}
            className={`rounded-full px-2.5 py-1 text-[11px] transition ${tag === 'all' ? 'bg-brand-100 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'}`}
          >
            全部
          </button>
          {allTags.map((item) => (
            <button
              key={item}
              onClick={() => setTag(item)}
              className={`rounded-full px-2.5 py-1 text-[11px] transition ${tag === item ? 'bg-brand-100 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'}`}
            >
              {item}
            </button>
          ))}
          <select
            value={sort}
            onChange={(event) => setSort(event.target.value as SortMode)}
            className="ml-auto rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
            aria-label="排序方式"
          >
            {(Object.keys(SORT_LABEL) as SortMode[]).map((key) => (
              <option key={key} value={key}>{SORT_LABEL[key]}</option>
            ))}
          </select>
        </div>
      </section>

      <section className="card divide-y divide-slate-100 dark:divide-slate-800">
        {filtered.length === 0 && (
          <div className="px-6 py-16 text-center">
            <FileAudio size={30} className="mx-auto text-slate-300" />
            <p className="mt-3 text-sm text-slate-500">没有符合条件的记录。</p>
            <button onClick={onStart} className="btn-ghost mt-3 text-sm text-brand-600">
              <Sparkles size={15} /> 开始一次新的听记
            </button>
          </div>
        )}
        {filtered.map((record) => {
          const done = record.todos.filter((todo) => todo.done).length;
          return (
            <div key={record.id} className="group flex flex-col gap-3 px-5 py-4 transition hover:bg-slate-50 dark:hover:bg-slate-800/40 sm:flex-row sm:items-center sm:px-6">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600 dark:bg-brand-900/30 dark:text-brand-300">
                <FileAudio size={19} />
              </span>
              <div className="min-w-0 flex-1">
                <button onClick={() => onOpenDetail(record.id)} className="block max-w-full truncate text-left text-sm font-semibold text-slate-800 hover:text-brand-600 dark:text-slate-100">
                  {record.title}
                </button>
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  <span>{formatDate(record.createdAt)}</span><span>·</span>
                  <span>{formatTime(record.duration)}</span><span>·</span>
                  <span>{record.segments.length} 句</span><span>·</span>
                  <span>{done}/{record.todos.length} 待办完成</span>
                  {record.source === 'demo' && <span className="chip !py-0.5">演示</span>}
                </div>
              </div>
              <div className="flex items-center gap-1.5 self-end sm:self-auto">
                <button onClick={() => onOpenDetail(record.id)} className="btn-ghost !px-3 !py-2 text-xs">
                  查看详情 <ArrowRight size={14} />
                </button>
                <button
                  onClick={() => handleDelete(record)}
                  className="rounded-xl p-2 text-slate-400 transition hover:bg-rose-50 hover:text-rose-500 dark:hover:bg-rose-900/20"
                  title="删除记录"
                  aria-label="删除记录"
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
