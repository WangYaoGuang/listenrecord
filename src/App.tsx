import { useCallback, useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import Layout from './components/Layout';
import Dashboard from './components/Dashboard';
import Recorder from './components/Recorder';
import RecordDetail from './components/RecordDetail';
import Knowledge from './components/Knowledge';
import History from './components/History';
import Settings from './components/Settings';
import { isDesktop } from './lib/ipc';
import {
  getAdapter,
  hydrateFromDesktop,
  initializeDesktopStorage,
  resetRecords,
} from './lib/storage';
import type { AppSettings, Recording, ViewName } from './types';

/** 单页应用入口：管理视图、记录与设置状态 */
export default function App() {
  const [records, setRecords] = useState<Recording[]>(() => getAdapter().loadRecords());
  const [settings, setSettings] = useState<AppSettings>(() => getAdapter().loadSettings());
  const [view, setView] = useState<ViewName>('dashboard');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  /** F7：桌面端文件 hydration 完成前禁止持久化，避免用 localStorage 快照覆盖较新的文件数据 */
  const [hydrated, setHydrated] = useState(!isDesktop());

  const showToast = useCallback((message: string) => setToast(message), []);

  /** 主题真实生效并持久化（桌面端经适配器双写到文件） */
  useEffect(() => {
    document.documentElement.classList.toggle('dark', settings.theme === 'dark');
    if (!hydrated) return;
    getAdapter().saveSettings(settings);
  }, [settings, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    getAdapter().saveRecords(records);
  }, [records, hydrated]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  /**
   * 桌面端启动流程：先弹窗确认迁移并备份，再从数据文件恢复缓存。
   * Web 版完全跳过，保持原有行为。
   */
  useEffect(() => {
    if (!isDesktop()) return;
    let cancelled = false;
    void (async () => {
      await initializeDesktopStorage(showToast);
      const restored = await hydrateFromDesktop(showToast);
      if (cancelled) return;
      if (restored.records) setRecords(getAdapter().loadRecords());
      if (restored.settings) setSettings(getAdapter().loadSettings());
      if (!cancelled) setHydrated(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  /** 托盘菜单「打开听记工作台」通过事件通知前端切视图 */
  useEffect(() => {
    if (!isDesktop()) return;
    // F23：promise 未 resolve 前卸载时，alive 为 false，直接调用返回的 unlisten 避免泄漏。
    let alive = true;
    let unlisten: (() => void) | undefined;
    void listen<string>('navigate', (event) => {
      if (event.payload === 'recorder') {
        setView('recorder');
        showToast('已从托盘打开听记工作台');
      }
    })
      .then((callback) => {
        if (alive) unlisten = callback;
        else callback();
      })
      .catch((error: unknown) => console.warn('[ListenRecord] 托盘事件监听失败：', error));
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [showToast]);

  const navigate = useCallback((next: ViewName) => {
    setView(next);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const openDetail = useCallback((id: string) => {
    setActiveId(id);
    setView('detail');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleFinish = (record: Recording) => {
    setRecords((previous) => [record, ...previous]);
    setActiveId(record.id);
    setView('detail');
    showToast('听记完成，纪要与待办已自动生成');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const toggleTodo = (todoId: string) => {
    setRecords((previous) =>
      previous.map((record) =>
        record.id === activeId
          ? {
              ...record,
              todos: record.todos.map((todo) => (todo.id === todoId ? { ...todo, done: !todo.done } : todo)),
            }
          : record,
      ),
    );
  };

  const deleteRecord = (id: string) => {
    setRecords((previous) => previous.filter((record) => record.id !== id));
    if (activeId === id) setView('history');
    showToast('记录已删除');
  };

  const activeRecord = records.find((record) => record.id === activeId);

  return (
    <Layout
      view={view}
      navigate={navigate}
      theme={settings.theme}
      onToggleTheme={() =>
        setSettings((previous) => ({ ...previous, theme: previous.theme === 'light' ? 'dark' : 'light' }))
      }
    >
      {view === 'dashboard' && (
        <Dashboard
          records={records}
          onStart={() => navigate('recorder')}
          onOpenDetail={openDetail}
          onNavigate={navigate}
        />
      )}

      {view === 'recorder' && (
        <Recorder
          settings={settings}
          onFinish={handleFinish}
          onCancel={() => navigate('dashboard')}
          showToast={showToast}
          onOpenSettings={() => navigate('settings')}
        />
      )}

      {view === 'detail' &&
        (activeRecord ? (
          <RecordDetail
            record={activeRecord}
            onBack={() => navigate('history')}
            onToggleTodo={toggleTodo}
            onDelete={deleteRecord}
            showToast={showToast}
          />
        ) : (
          <div className="card p-12 text-center text-sm text-slate-500">
            记录不存在或已被删除。
            <button onClick={() => navigate('history')} className="btn-ghost mt-3 block w-full">返回历史记录</button>
          </div>
        ))}

      {view === 'knowledge' && <Knowledge records={records} onOpenDetail={openDetail} />}

      {view === 'history' && (
        <History
          records={records}
          onOpenDetail={openDetail}
          onDelete={deleteRecord}
          onStart={() => navigate('recorder')}
        />
      )}

      {view === 'settings' && (
        <Settings
          settings={settings}
          records={records}
          onUpdateSettings={setSettings}
          onResetData={() => setRecords(resetRecords())}
          showToast={showToast}
        />
      )}

      {/* 全局提示 */}
      {toast && (
        <div className="fixed bottom-6 left-1/2 z-[60] -translate-x-1/2 animate-fade-up rounded-xl bg-slate-900 px-5 py-3 text-sm text-white shadow-2xl dark:bg-white dark:text-slate-900">
          {toast}
        </div>
      )}
    </Layout>
  );
}
