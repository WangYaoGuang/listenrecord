import { useState } from 'react';
import {
  ArrowLeft,
  Check,
  Clipboard,
  Clock3,
  Download,
  FileText,
  ListChecks,
  Network,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import type { Recording } from '../types';
import { copyText, downloadText, formatDate, formatTime, sourceLabel } from '../lib/utils';
import { exportRecordingMarkdown, isDesktop } from '../lib/ipc';
import { toMarkdown } from '../lib/nlp';
import MindMap from './MindMap';

interface RecordDetailProps {
  record: Recording;
  onBack: () => void;
  onToggleTodo: (todoId: string) => void;
  isFavorite: boolean;
  onToggleFavorite: (id: string) => void;
  onDelete: (id: string) => void;
  showToast: (message: string) => void;
}

type Tab = 'summary' | 'transcript' | 'mindmap';

const TABS: Array<{ key: Tab; label: string; icon: typeof FileText }> = [
  { key: 'summary', label: '纪要与待办', icon: FileText },
  { key: 'transcript', label: '完整转写', icon: Clipboard },
  { key: 'mindmap', label: '思维导图', icon: Network },
];

/** 纪要详情页：摘要、待办、逐句转写、思维导图、复制与导出 */
export default function RecordDetail({
  record,
  onBack,
  onToggleTodo,
  isFavorite,
  onToggleFavorite,
  onDelete,
  showToast,
}: RecordDetailProps) {
  const [tab, setTab] = useState<Tab>('summary');
  const [filter, setFilter] = useState('');
  const [copied, setCopied] = useState(false);

  const filteredSegments = record.segments.filter((segment) =>
    `${segment.speaker}${segment.text}`.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const doneCount = record.todos.filter((todo) => todo.done).length;

  const handleCopy = async () => {
    const ok = await copyText(toMarkdown(record));
    if (ok) {
      setCopied(true);
      showToast('Markdown 已复制到剪贴板');
      window.setTimeout(() => setCopied(false), 2000);
    } else {
      showToast('复制失败，请手动选择文本');
    }
  };

  const handleExport = async () => {
    // 桌面端：系统保存对话框 + Rust 命令写入用户指定路径；错误由 ipc 层统一转中文 toast
    if (isDesktop()) {
      const path = await exportRecordingMarkdown(record, showToast);
      if (path) showToast(`已导出到 ${path}`);
      return;
    }
    // 浏览器端保持原有下载行为
    const safeName = record.title.replace(/[\\/:*?"<>|\r\n]/g, '_').trim().slice(0, 40) || '未命名';
    downloadText(`听记-${safeName}.md`, toMarkdown(record));
    showToast('Markdown 文件已导出');
  };

  const handleDelete = () => {
    if (window.confirm('确定删除这条听记吗？删除后无法恢复。')) onDelete(record.id);
  };

  return (
    <div className="space-y-6">
      {/* 顶部信息 */}
      <section className="card p-6">
        <button onClick={onBack} className="btn-ghost mb-4 !px-2 !py-1 text-xs">
          <ArrowLeft size={15} /> 返回历史
        </button>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl font-bold leading-snug text-slate-900 dark:text-white sm:text-3xl">{record.title}</h1>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span className="chip"><Clock3 size={12} /> {formatDate(record.createdAt)}</span>
              <span className="chip">时长 {formatTime(record.duration)}</span>
              <span className="chip">{record.segments.length} 句转写</span>
              {record.tags.map((tag) => <span key={tag} className="chip">{tag}</span>)}
              <span className="chip">{sourceLabel(record.source)}</span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button onClick={handleCopy} className="btn-outline">
              {copied ? <Check size={16} className="text-emerald-500" /> : <Clipboard size={16} />}
              {copied ? '已复制' : '复制 Markdown'}
            </button>
            <button onClick={handleExport} className="btn-outline">
              <Download size={16} /> 导出
            </button>
            <button
              onClick={() => onToggleFavorite(record.id)}
              className={`btn-outline ${isFavorite ? '!border-amber-300 !text-amber-600 dark:!border-amber-700 dark:!text-amber-300' : ''}`}
              title={isFavorite ? '从首页精选移除' : '在首页精选展示（最多 8 条）'}
            >
              <Star size={16} fill={isFavorite ? 'currentColor' : 'none'} />
              {isFavorite ? '已精选' : '设为精选'}
            </button>
            <button
              onClick={handleDelete}
              className="btn border border-rose-200 text-rose-500 hover:bg-rose-50 dark:border-rose-900 dark:hover:bg-rose-900/20"
            >
              <Trash2 size={16} /> 删除
            </button>
          </div>
        </div>
      </section>

      {/* Tab 切换 */}
      <div className="flex gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1 dark:bg-slate-900">
        {TABS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.key}
              onClick={() => setTab(item.key)}
              className={`flex items-center gap-2 whitespace-nowrap rounded-lg px-4 py-2 text-sm font-medium transition ${
                tab === item.key
                  ? 'bg-white text-brand-600 shadow-sm dark:bg-slate-800 dark:text-brand-300'
                  : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Icon size={16} /> {item.label}
            </button>
          );
        })}
      </div>

      {/* 纪要与待办 */}
      {tab === 'summary' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="card p-6">
            <div className="flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-500 dark:bg-indigo-900/30">
                <FileText size={16} />
              </span>
              <h2 className="section-title">AI 会议纪要</h2>
            </div>
            <div className="mt-5 space-y-3">
              {record.summary.map((point, index) => (
                <div key={index} className="flex gap-3 rounded-xl bg-slate-50 p-3.5 dark:bg-slate-800/50">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-[10px] font-bold text-indigo-600 dark:bg-indigo-900/40 dark:text-indigo-300">
                    {index + 1}
                  </span>
                  <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-300">{point}</p>
                </div>
              ))}
              {record.summary.length === 0 && <p className="text-sm text-slate-400">暂无小结内容。</p>}
            </div>
          </section>

          <section className="card p-6">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-500 dark:bg-emerald-900/30">
                  <ListChecks size={16} />
                </span>
                <h2 className="section-title">待办清单</h2>
              </div>
              <span className="chip">{doneCount}/{record.todos.length} 已完成</span>
            </div>
            <div className="mt-5 space-y-2">
              {record.todos.map((todo) => (
                <label
                  key={todo.id}
                  className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition ${
                    todo.done
                      ? 'border-emerald-100 bg-emerald-50/50 dark:border-emerald-900/30 dark:bg-emerald-900/10'
                      : 'border-slate-100 hover:border-brand-200 dark:border-slate-800 dark:hover:border-brand-800'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={todo.done}
                    onChange={() => onToggleTodo(todo.id)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-brand-600"
                  />
                  <span className="flex-1">
                    <span className={`block text-sm leading-relaxed ${todo.done ? 'text-slate-400 line-through' : 'text-slate-700 dark:text-slate-300'}`}>
                      {todo.text}
                    </span>
                    <span className="mt-1 block text-[11px] text-slate-400">责任人：{todo.assignee}</span>
                  </span>
                </label>
              ))}
              {record.todos.length === 0 && <p className="text-sm text-slate-400">本次听记没有识别到待办事项。</p>}
            </div>
          </section>
        </div>
      )}

      {/* 完整转写 */}
      {tab === 'transcript' && (
        <section className="card p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="section-title">完整转写</h2>
            <div className="relative w-full sm:w-72">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="在转写中搜索…"
                className="input !py-2 !pl-9"
              />
            </div>
          </div>
          <div className="mt-5 space-y-1">
            {filteredSegments.map((segment) => (
              <div key={segment.id} className="flex gap-3 rounded-xl px-2 py-3 transition hover:bg-slate-50 dark:hover:bg-slate-800/50">
                <span className="shrink-0 font-mono text-xs text-slate-400">{segment.time}</span>
                <span className="shrink-0 rounded-md bg-brand-50 px-2 py-0.5 text-[11px] font-medium text-brand-600 dark:bg-brand-900/30 dark:text-brand-300">
                  {segment.speaker}
                </span>
                <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-300">{segment.text}</p>
              </div>
            ))}
            {filteredSegments.length === 0 && (
              <p className="py-12 text-center text-sm text-slate-400">没有找到匹配的转写内容。</p>
            )}
          </div>
        </section>
      )}

      {/* 思维导图 */}
      {tab === 'mindmap' && (
        <section className="card p-6">
          <div className="mb-5 flex items-center justify-between">
            <div>
              <h2 className="section-title">思维导图</h2>
              <p className="mt-1 text-xs text-slate-400">点击分支可折叠 / 展开</p>
            </div>
            <Network size={20} className="text-brand-500" />
          </div>
          <MindMap root={record.mindmap} />
        </section>
      )}
    </div>
  );
}
