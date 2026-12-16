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
  Play,
  Radio,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { Recording, ViewName } from '../types';
import { formatDate, formatTime } from '../lib/utils';

interface DashboardProps {
  records: Recording[];
  onStart: () => void;
  onOpenDetail: (id: string) => void;
  onNavigate: (view: ViewName) => void;
}

const FEATURES = [
  {
    icon: Radio,
    title: '边听边转写',
    desc: '麦克风与系统声音一起录，说的话实时变成文字，全程本机完成。',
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
export default function Dashboard({ records, onStart, onOpenDetail, onNavigate }: DashboardProps) {
  const totalMinutes = Math.round(records.reduce((sum, r) => sum + r.duration, 0) / 60);
  const totalTodos = records.reduce((sum, r) => sum + r.todos.length, 0);
  const recent = [...records].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt)).slice(0, 5);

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
            让每一段声音，都留下可以行动的答案。实时转写、AI 纪要、待办与知识库问答，
            <span className="text-white">全都留在本机。</span>
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <button onClick={onStart} className="btn-primary !bg-white !text-slate-900 !shadow-none hover:!bg-slate-100">
              <Mic size={18} /> 开始听记 <ArrowRight size={16} />
            </button>
            <button
              onClick={() => (recent[0] ? onOpenDetail(recent[0].id) : onNavigate('history'))}
              className="btn border border-white/20 text-white hover:bg-white/10"
            >
              <Play size={16} /> 打开最近记录
            </button>
          </div>
          <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-400">
            <span className="flex items-center gap-1.5"><ShieldCheck size={14} className="text-emerald-400" /> 全程本机处理</span>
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

      <footer className="pb-4 text-center text-xs text-slate-400">
        听记 ListenRecord · 边听，边记。 · 录音 / 转写 / 说话人分离 / 知识库检索全部留在本机
      </footer>
    </div>
  );
}
