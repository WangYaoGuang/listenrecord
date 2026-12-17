import { useState, type ReactNode } from 'react';
import {
  AudioLines,
  BookOpenText,
  CalendarDays,
  History,
  LayoutDashboard,
  ListChecks,
  Menu,
  Mic,
  Moon,
  Settings as SettingsIcon,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react';
import type { ViewName } from '../types';

interface LayoutProps {
  view: ViewName;
  navigate: (view: ViewName) => void;
  theme: 'system' | 'light' | 'dark';
  onToggleTheme: () => void;
  children: ReactNode;
}

const NAV_ITEMS: Array<{ key: ViewName; label: string; icon: typeof LayoutDashboard }> = [
  { key: 'dashboard', label: '工作台', icon: LayoutDashboard },
  { key: 'recorder', label: '开始听记', icon: Mic },
  { key: 'knowledge', label: '知识库问答', icon: BookOpenText },
  { key: 'history', label: '历史记录', icon: History },
  { key: 'tasks', label: '任务', icon: ListChecks },
  { key: 'schedule', label: '日程', icon: CalendarDays },
  { key: 'settings', label: '设置', icon: SettingsIcon },
];

/** 全局布局：深色侧边栏 + 浅色内容区，移动端使用抽屉导航 */
export default function Layout({ view, navigate, theme, onToggleTheme, children }: LayoutProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const current = NAV_ITEMS.find((item) => item.key === view);
  const activeView: ViewName = view === 'detail' ? 'history' : view;

  const go = (next: ViewName) => {
    navigate(next);
    setDrawerOpen(false);
  };

  const sidebar = (
    <div className="flex h-full flex-col bg-slate-950 text-slate-300">
      <button
        onClick={() => go('dashboard')}
        className="flex items-center gap-3 px-6 py-6 text-left transition hover:opacity-90"
      >
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-brand-400 to-brand-700 text-white shadow-lg shadow-brand-900/40">
          <AudioLines size={22} strokeWidth={2.2} />
        </span>
        <span>
          <span className="block text-lg font-bold tracking-tight text-white">听记</span>
          <span className="block text-[10px] uppercase tracking-[0.2em] text-slate-500">ListenRecord</span>
        </span>
      </button>

      <nav className="mt-2 flex-1 space-y-1 px-3">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeView === item.key;
          return (
            <button
              key={item.key}
              onClick={() => go(item.key)}
              className={`group flex w-full items-center gap-3 rounded-xl px-3.5 py-3 text-sm font-medium transition-all ${
                active
                  ? 'bg-brand-600/15 text-brand-300'
                  : 'text-slate-400 hover:bg-white/5 hover:text-white'
              }`}
            >
              <Icon size={18} className={active ? 'text-brand-400' : 'text-slate-500 group-hover:text-slate-300'} />
              {item.label}
              {active && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-brand-400" />}
            </button>
          );
        })}
      </nav>

      <div className="px-4 pb-5">
        <div className="rounded-xl border border-white/5 bg-white/[0.04] p-3.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
            <ShieldCheck size={15} /> 本机优先 · 隐私保护
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
            录音、本地转写、说话人标记与检索均在本机完成；Web Speech 实时预览可能联网，可在设置中关闭。
          </p>
        </div>
        <div className="mt-4 flex items-center justify-between px-1 text-[11px] text-slate-600">
          <span>© 2026 ListenRecord</span>
          <span>v1.0</span>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 transition-colors duration-300 dark:bg-slate-950">
      {/* 桌面侧边栏 */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 lg:block">{sidebar}</aside>

      {/* 移动端抽屉 */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm"
            onClick={() => setDrawerOpen(false)}
            aria-label="关闭导航"
          />
          <aside className="absolute inset-y-0 left-0 w-72 shadow-2xl">
            <button
              onClick={() => setDrawerOpen(false)}
              className="absolute right-3 top-5 z-10 rounded-lg p-2 text-slate-400 hover:bg-white/10 hover:text-white"
              aria-label="关闭"
            >
              <X size={18} />
            </button>
            {sidebar}
          </aside>
        </div>
      )}

      <div className="lg:pl-64">
        {/* 顶栏 */}
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-slate-200/80 bg-white/80 px-4 backdrop-blur-xl transition-colors duration-300 dark:border-slate-800 dark:bg-slate-950/80 sm:px-8">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setDrawerOpen(true)}
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 lg:hidden"
              aria-label="打开导航"
            >
              <Menu size={20} />
            </button>
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white sm:text-base">
                {view === 'detail' ? '听记详情' : current?.label ?? '工作台'}
              </h2>
              <p className="hidden text-[11px] text-slate-400 sm:block">边听，边记。让每一段声音，都留下可以行动的答案。</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={onToggleTheme}
              className="rounded-xl p-2.5 text-slate-500 transition hover:bg-slate-100 hover:text-brand-600 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-brand-300"
              title={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
              aria-label="切换主题"
            >
              {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            <button onClick={() => go('recorder')} className="btn-primary !px-3.5 !py-2 sm:!px-4">
              <Mic size={16} />
              <span className="hidden sm:inline">开始听记</span>
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-8 sm:py-8">{children}</main>
      </div>

      {/* FR-G02：全局浮动录音入口，所有页面右下角可见 */}
      {view !== 'recorder' && (
        <button
          onClick={() => go('recorder')}
          className="fixed bottom-6 right-6 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-brand-600 text-white shadow-lg shadow-brand-600/30 transition hover:scale-105 hover:bg-brand-700 active:scale-95"
          title="开始听记"
          aria-label="开始听记"
        >
          <Mic size={22} />
        </button>
      )}
    </div>
  );
}
