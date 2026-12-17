import { useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  ArrowRight,
  Bot,
  Clock3,
  FileAudio,
  FolderSearch,
  Headphones,
  ListChecks,
  Mic,
  Network,
  PencilLine,
  Play,
  Radio,
  ShieldCheck,
  Sparkles,
  Star,
  Upload,
  X,
  Bold,
  Italic,
  Underline,
  List,
  ListOrdered,
  Link,
  Undo2,
  Redo2,
} from 'lucide-react';
import type { Recording, ViewName } from '../types';
import { formatDate, formatTime } from '../lib/utils';
import { createTextRecord } from '../lib/quick';

interface DashboardProps {
  records: Recording[];
  onStart: () => void;
  onOpenDetail: (id: string) => void;
  onNavigate: (view: ViewName) => void;
  favoriteIds: string[];
  onQuickRecord: (record: Recording) => void;
}

const FEATURES = [
  {
    icon: Radio,
    title: '边听边转写',
    desc: '麦克风与系统声音一起录，实时预览，结束后由本地模型转写终稿。',
    color: 'from-sky-500 to-blue-600',
  },
  {
    icon: ListChecks,
    title: '散会即有纪要',
    desc: '说完一段总结一段，会议纪要、待办与思维导图自动生成。',
    color: 'from-indigo-500 to-violet-600',
  },
  {
    icon: FolderSearch,
    title: '问一句找回原话',
    desc: '历史听记进入本地知识库，输入问题即可定位当时的原话与时间戳。',
    color: 'from-cyan-500 to-teal-600',
  },
];

/** 首页工作台：Hero + 核心功能 + 数据概览 + 最近记录 */
export default function Dashboard({
  records,
  onStart,
  onOpenDetail,
  onNavigate,
  favoriteIds,
  onQuickRecord,
}: DashboardProps) {
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickTitle, setQuickTitle] = useState('');
  const [quickText, setQuickText] = useState('');
  const QUICK_MAX = 5000;
  const textAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const textFileRef = useRef<HTMLInputElement | null>(null);
  const totalMinutes = Math.round(records.reduce((sum, r) => sum + r.duration, 0) / 60);
  const totalTodos = records.reduce((sum, r) => sum + r.todos.length, 0);
  const recent = [...records].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt)).slice(0, 5);
  const favorites = favoriteIds
    .map((id) => records.find((record) => record.id === id))
    .filter((record): record is Recording => Boolean(record))
    .slice(0, 8);

  const openQuick = () => {
    setQuickTitle('');
    setQuickText('');
    setQuickOpen(true);
  };

  const submitQuick = () => {
    const record = createTextRecord(quickTitle, quickText);
    if (!record) return;
    onQuickRecord(record);
    setQuickOpen(false);
  };

  const insertMarkdown = (before: string, after = '') => {
    const el = textAreaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = quickText.slice(start, end);
    const next = `${quickText.slice(0, start)}${before}${selected}${after}${quickText.slice(end)}`.slice(0, QUICK_MAX);
    setQuickText(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + before.length, start + before.length + selected.length);
    });
  };

  const TOOLBAR = [
    { icon: Bold, label: '粗体', before: '**', after: '**' },
    { icon: Italic, label: '斜体', before: '*', after: '*' },
    { icon: Underline, label: '下划线', before: '<u>', after: '</u>' },
    { icon: List, label: '无序列表', before: '- ', after: '' },
    { icon: ListOrdered, label: '有序列表', before: '1. ', after: '' },
    { icon: Link, label: '链接', before: '[', after: '](url)' },
  ];

  const handleTextFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      setQuickText(text);
      setQuickTitle((current) => current.trim() || file.name.replace(/\.[^.]+$/, ''));
    } catch (error) {
      console.warn('[ListenRecord] 读取文本文件失败：', error);
    }
  };

  return (
    <div className="space-y-8">
      {/* Hero */}
      <motion.section
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5 }}
        className="relative overflow-hidden rounded-3xl bg-slate-950 px-6 py-10 text-white shadow-soft sm:px-12 sm:py-14"
      >
        <div className="pointer-events-none absolute -right-20 -top-24 h-80 w-80 rounded-full bg-brand-500/25 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-32 left-1/3 h-72 w-72 rounded-full bg-cyan-400/15 blur-3xl" />
        <div className="relative z-10 max-w-3xl">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-brand-200">
            <Sparkles size={13} /> 你的私人听记助手 · 隐私优先
          </div>
          <h1 className="mt-6 text-4xl font-bold leading-tight tracking-tight sm:text-6xl">边听，边记。</h1>
          <p className="mt-4 max-w-2xl text-base leading-relaxed text-slate-300 sm:text-lg">
            让每一段声音，都留下可以行动的答案。本地模型转写、AI 纪要、待办与知识库问答，
            <span className="text-white">核心处理留在本机。</span>
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <button onClick={onStart} className="btn-primary !bg-white !text-slate-900 !shadow-none hover:!bg-slate-100">
              <Mic size={18} /> 开始听记 <ArrowRight size={16} />
            </button>
            <button
              onClick={openQuick}
              className="btn border border-white/20 text-white hover:bg-white/10"
            >
              <PencilLine size={16} /> 速记
            </button>
            <button
              onClick={() => (recent[0] ? onOpenDetail(recent[0].id) : onNavigate('history'))}
              className="btn border border-white/20 text-white hover:bg-white/10"
            >
              <Play size={16} /> 打开最近记录
            </button>
          </div>
          <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-400">
            <span className="flex items-center gap-1.5"><ShieldCheck size={14} className="text-emerald-400" /> 本地模型离线转写</span>
            <span className="flex items-center gap-1.5"><Headphones size={14} /> 麦克风 + 系统声音</span>
            <span className="flex items-center gap-1.5"><Bot size={14} /> 本地规则生成纪要</span>
          </div>
        </div>
      </motion.section>

      {/* 数据概览 */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: '听记总数', value: records.length, unit: '场', icon: FileAudio },
          { label: '累计时长', value: totalMinutes, unit: '分钟', icon: Clock3 },
          { label: '生成待办', value: totalTodos, unit: '项', icon: ListChecks },
          { label: '知识片段', value: records.reduce((s, r) => s + r.segments.length, 0), unit: '句', icon: Network },
        ].map((stat) => {
          const Icon = stat.icon;
          return (
            <div key={stat.label} className="card p-4 sm:p-5">
              <div className="flex items-center justify-between text-slate-400">
                <span className="text-xs">{stat.label}</span>
                <Icon size={16} />
              </div>
              <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">
                {stat.value}<span className="ml-1 text-xs font-normal text-slate-400">{stat.unit}</span>
              </div>
            </div>
          );
        })}
      </section>

      {/* 精选听记（参考听记 v1.5 首页「精选」） */}
      <section>
        <div className="mb-4 flex items-end justify-between gap-3">
          <div>
            <h2 className="section-title">精选听记</h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              在纪要详情点「设为精选」，重要内容会固定在这里（{favorites.length} / 8）。
            </p>
          </div>
          <button onClick={() => onNavigate('history')} className="btn-ghost text-sm">
            管理精选 <ArrowRight size={15} />
          </button>
        </div>
        {favorites.length === 0 ? (
          <div className="card flex flex-col items-center justify-center px-6 py-8 text-center">
            <Star size={24} className="text-amber-400" />
            <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">还没有精选听记</p>
            <p className="mt-1 text-xs text-slate-400">打开任意一条听记，点「设为精选」即可固定到首页。</p>
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            {favorites.map((record) => (
              <button
                key={record.id}
                onClick={() => onOpenDetail(record.id)}
                className="card group flex flex-col p-4 text-left transition hover:-translate-y-0.5 hover:border-brand-200 dark:hover:border-brand-800"
              >
                <span className="flex items-center gap-2 text-[11px] text-slate-400">
                  <Star size={12} fill="currentColor" className="text-amber-400" />
                  {formatDate(record.createdAt)}
                </span>
                <span className="mt-2 line-clamp-2 text-sm font-semibold text-slate-800 group-hover:text-brand-600 dark:text-slate-100 dark:group-hover:text-brand-300">
                  {record.title}
                </span>
                <span className="mt-2 line-clamp-2 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                  {record.summary[0] ?? record.segments[0]?.text ?? '暂无纪要内容'}
                </span>
                <span className="mt-3 flex items-center gap-2 text-[11px] text-slate-400">
                  <Clock3 size={12} /> {formatTime(record.duration)}
                  <span>·</span>
                  {record.segments.length} 句
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* 核心功能卡片 */}
      <section>
        <div className="mb-4 flex items-end justify-between">
          <div>
            <h2 className="section-title">把声音变成行动</h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">从听到记，再到找回来，一步不少。</p>
          </div>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          {FEATURES.map((feature, index) => {
            const Icon = feature.icon;
            return (
              <motion.div
                key={feature.title}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, delay: 0.08 * index }}
                className="card group p-6 hover:-translate-y-1 hover:border-brand-200 dark:hover:border-brand-800"
              >
                <div className={`inline-flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br ${feature.color} text-white shadow-lg`}>
                  <Icon size={20} />
                </div>
                <h3 className="mt-4 text-base font-semibold text-slate-900 dark:text-white">{feature.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-500 dark:text-slate-400">{feature.desc}</p>
              </motion.div>
            );
          })}
        </div>
      </section>

      {/* 最近听记 */}
      <section>
        <div className="mb-4 flex items-end justify-between">
          <div>
            <h2 className="section-title">最近听记</h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">每一次会议，都留下可行动的答案。</p>
          </div>
          <button onClick={() => onNavigate('history')} className="btn-ghost text-sm">
            查看全部 <ArrowRight size={15} />
          </button>
        </div>
        <div className="card divide-y divide-slate-100 dark:divide-slate-800">
          {recent.length === 0 && (
            <div className="px-6 py-12 text-center text-sm text-slate-400">还没有记录，点击「开始听记」创建第一条吧。</div>
          )}
          {recent.map((record) => (
            <button
              key={record.id}
              onClick={() => onOpenDetail(record.id)}
              className="flex w-full items-center gap-4 px-5 py-4 text-left transition hover:bg-slate-50 dark:hover:bg-slate-800/50 sm:px-6"
            >
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600 dark:bg-brand-900/30 dark:text-brand-300">
                <FileAudio size={18} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-slate-800 dark:text-slate-100">{record.title}</span>
                <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  <span>{formatDate(record.createdAt)}</span>
                  <span>·</span>
                  <span>{formatTime(record.duration)}</span>
                  <span>·</span>
                  <span>{record.segments.length} 句转写</span>
                </span>
              </span>
              <span className="hidden gap-1.5 sm:flex">
                {record.tags.slice(0, 2).map((tag) => <span key={tag} className="chip">{tag}</span>)}
              </span>
              <ArrowRight size={16} className="shrink-0 text-slate-300 transition group-hover:text-brand-500" />
            </button>
          ))}
        </div>
      </section>

      {quickOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-sm"
          onClick={() => setQuickOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="速记"
            className="card w-full max-w-2xl p-6"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-900 dark:text-white">
                  <PencilLine size={18} className="text-brand-500" /> 速记 · 快速生成纪要
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  粘贴会议文字、聊天记录或导入 .txt / .md 文件，本机规则引擎会生成片段、纪要、待办与思维导图；不联网。
                </p>
              </div>
              <button
                onClick={() => setQuickOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="关闭速记"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-5 space-y-3">
              <input
                value={quickTitle}
                onChange={(event) => setQuickTitle(event.target.value)}
                placeholder="标题（可选，默认取正文前 20 字）"
                className="input"
              />
              <textarea
                autoFocus
                ref={textAreaRef}
                value={quickText}
                onChange={(event) => setQuickText(event.target.value.slice(0, QUICK_MAX))}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault();
                    submitQuick();
                  }
                }}
                rows={11}
                placeholder={'把会议纪要草稿或对话粘贴到这里…\n例如：\n今天评审了上线方案。\n张三负责周三前完成灰度检查清单。\n下周一全量发布。'}
                className="input resize-y font-mono text-[13px] leading-relaxed"
              />
              <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-50 p-1.5 dark:bg-slate-800/50">
                <button onClick={() => { const el = textAreaRef.current; if (el) { const start = el.selectionStart; setQuickText((v) => v.slice(0, start) + v.slice(start + 1)); } }} title="撤销（重新聚焦后使用系统 Ctrl+Z）" className="rounded p-1.5 text-slate-500 hover:bg-white dark:hover:bg-slate-700"><Undo2 size={14} /></button>
                <button onClick={() => textAreaRef.current?.focus()} title="重做（重新聚焦后使用系统 Ctrl+Y）" className="rounded p-1.5 text-slate-500 hover:bg-white dark:hover:bg-slate-700"><Redo2 size={14} /></button>
                <span className="mx-1 h-4 w-px bg-slate-200 dark:bg-slate-700" />
                {TOOLBAR.map(({ icon: Icon, label, before, after }) => (
                  <button key={label} onClick={() => insertMarkdown(before, after)} title={label} className="rounded p-1.5 text-slate-500 hover:bg-white dark:hover:bg-slate-700"><Icon size={14} /></button>
                ))}
                <span className="ml-auto text-[10px] text-slate-400">支持 Markdown · Ctrl+Enter 提交</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                <span className={quickText.length >= QUICK_MAX ? 'text-amber-500' : ''}>
                  {quickText.length} / {QUICK_MAX} 字
                </span>
                <input
                  ref={textFileRef}
                  type="file"
                  accept=".txt,.md,.markdown,text/plain"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void handleTextFile(file);
                    event.target.value = '';
                  }}
                />
                <button
                  onClick={() => textFileRef.current?.click()}
                  className="btn-outline !px-3 !py-1.5 !text-xs"
                >
                  <Upload size={14} /> 导入文本文件
                </button>
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button onClick={() => setQuickOpen(false)} className="btn-outline">取消</button>
              <button
                onClick={submitQuick}
                disabled={!quickText.trim()}
                className="btn-primary disabled:opacity-50"
              >
                <Sparkles size={15} /> 生成听记
              </button>
            </div>
          </div>
        </div>
      )}

      <footer className="pb-4 text-center text-xs text-slate-400">
        听记 ListenRecord · 边听，边记。 · 录音 / 本地转写 / 说话人标记 / 知识库检索留在本机（实时预览可能联网）
      </footer>
    </div>
  );
}
