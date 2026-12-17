import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import Layout from './components/Layout';
import Dashboard from './components/Dashboard';
import Recorder from './components/Recorder';
import RecordDetail from './components/RecordDetail';
import Knowledge from './components/Knowledge';
import History from './components/History';
import Settings from './components/Settings';
import Tasks from './components/Tasks';
import Schedule from './components/Schedule';
import { isDesktop } from './lib/ipc';
import {
  getAdapter,
  hydrateFromDesktop,
  initializeDesktopStorage,
  resetRecords,
} from './lib/storage';
import type { TaskItem } from './lib/tasks';
import { FONT_SCALE, type AppSettings, type Recording, type UserTask, type ViewName } from './types';

/** 单页应用入口：管理视图、记录与设置状态 */
export default function App() {
  const [records, setRecords] = useState<Recording[]>(() => getAdapter().loadRecords());
  const [settings, setSettings] = useState<AppSettings>(() => getAdapter().loadSettings());
  const [view, setView] = useState<ViewName>('dashboard');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  /** F7：桌面端文件 hydration 完成前禁止持久化，避免用 localStorage 快照覆盖较新的文件数据 */
  const [hydrated, setHydrated] = useState(!isDesktop());
  /** 听记进行中（含正在启动/收尾）时阻止无确认离开工作台，避免音频与转写静默丢失。 */
  const recorderActiveRef = useRef(false);

  const showToast = useCallback((message: string) => setToast(message), []);
  const handleRecorderActive = useCallback((active: boolean) => {
    recorderActiveRef.current = active;
  }, []);

  /** 主题真实生效并持久化（桌面端经适配器双写到文件） */
  useEffect(() => {
    const systemDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    const isDark = settings.theme === 'dark' || (settings.theme === 'system' && systemDark);
    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.style.fontSize = `${FONT_SCALE[settings.fontSize ?? 'normal'] * 100}%`;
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
      try {
        await initializeDesktopStorage(showToast);
        const restored = await hydrateFromDesktop(showToast);
        if (cancelled) return;
        // 直接使用已解析的文件数据，而不是再从 localStorage 读一次：
        // 大文件无法写入缓存时，旧缓存会让首轮持久化 effect 反过来覆盖 records.json。
        if (restored.records) setRecords(restored.records);
        if (restored.settings) setSettings(restored.settings);
      } catch (error) {
        console.warn('[ListenRecord] 桌面数据初始化失败，继续使用本地缓存。', error);
        if (!cancelled) showToast('桌面数据初始化失败，已继续使用本地缓存');
      } finally {
        if (!cancelled) setHydrated(true);
      }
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
    if (recorderActiveRef.current && next !== 'recorder') {
      const leave = window.confirm('正在听记或生成纪要，离开将丢弃本次录音。确定离开吗？');
      if (!leave) return;
      recorderActiveRef.current = false;
    }
    setView(next);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const openDetail = useCallback((id: string) => {
    setActiveId(id);
    setView('detail');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleFinish = (record: Recording) => {
    recorderActiveRef.current = false;
    setRecords((previous) => [record, ...previous]);
    setActiveId(record.id);
    setView('detail');
    showToast('听记完成，纪要与待办已自动生成');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleQuickRecord = (record: Recording) => {
    setRecords((previous) => [record, ...previous]);
    setActiveId(record.id);
    setView('detail');
    showToast('速记已保存，纪要与待办已自动生成');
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
    setSettings((previous) => ({
      ...previous,
      favoriteIds: (previous.favoriteIds ?? []).filter((favoriteId) => favoriteId !== id),
    }));
    if (activeId === id) setView('history');
    showToast('记录已删除');
  };

  const toggleTask = useCallback((task: TaskItem) => {
    if (task.kind === 'custom') {
      setSettings((previous) => ({
        ...previous,
        tasks: (previous.tasks ?? []).map((item) => {
          if (item.id !== task.id) return item;
          const status = item.status ?? (item.done ? 'done' : 'todo');
          const next = status === 'done' ? 'todo' : 'done';
          return { ...item, status: next, done: next === 'done' };
        }),
      }));
      return;
    }
    if (!task.sourceRecordId) return;
    setRecords((previous) => previous.map((record) => (
      record.id === task.sourceRecordId
        ? {
            ...record,
            todos: record.todos.map((todo) => (
              todo.id === task.id ? { ...todo, done: !todo.done } : todo
            )),
          }
        : record
    )));
  }, []);

  const addTask = (task: UserTask) => {
    setSettings((previous) => ({ ...previous, tasks: [task, ...(previous.tasks ?? [])] }));
  };

  const updateTask = (task: UserTask) => {
    setSettings((previous) => ({
      ...previous,
      tasks: (previous.tasks ?? []).map((item) => (item.id === task.id ? task : item)),
    }));
  };

  const deleteTask = (taskId: string) => {
    setSettings((previous) => ({
      ...previous,
      tasks: (previous.tasks ?? []).filter((task) => task.id !== taskId),
    }));
    showToast('任务已删除');
  };

  const toggleFavorite = (id: string) => {
    const current = settings.favoriteIds ?? [];
    if (current.includes(id)) {
      setSettings({ ...settings, favoriteIds: current.filter((favoriteId) => favoriteId !== id) });
      showToast('已从精选移除');
      return;
    }
    if (current.length >= 8) {
      showToast('精选最多保留 8 条，请先移除一条');
      return;
    }
    setSettings({ ...settings, favoriteIds: [...current, id] });
    showToast('已设为精选，将在首页展示');
  };

  const activeRecord = records.find((record) => record.id === activeId);

  return (
    <Layout
      view={view}
      navigate={navigate}
      theme={settings.theme}
      onToggleTheme={() =>
        setSettings((previous) => ({
          ...previous,
          theme: document.documentElement.classList.contains('dark') ? 'light' : 'dark',
        }))
      }
    >
      {view === 'dashboard' && (
        <Dashboard
          records={records}
          onStart={() => navigate('recorder')}
          onOpenDetail={openDetail}
          onNavigate={navigate}
          favoriteIds={settings.favoriteIds ?? []}
          onQuickRecord={handleQuickRecord}
        />
      )}

      {view === 'recorder' && (
        <Recorder
          settings={settings}
          onFinish={handleFinish}
          onCancel={() => navigate('dashboard')}
          onUpdateSettings={setSettings}
          onActiveChange={handleRecorderActive}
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
            isFavorite={(settings.favoriteIds ?? []).includes(activeRecord.id)}
            onToggleFavorite={toggleFavorite}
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

      {view === 'tasks' && (
        <Tasks
          records={records}
          customTasks={settings.tasks ?? []}
          onToggleTask={toggleTask}
          onAddTask={addTask}
          onUpdateTask={updateTask}
          onDeleteTask={deleteTask}
          onOpenDetail={openDetail}
          showToast={showToast}
        />
      )}

      {view === 'schedule' && (
        <Schedule
          records={records}
          customTasks={settings.tasks ?? []}
          onToggleTask={toggleTask}
          onOpenDetail={openDetail}
        />
      )}

      {view === 'settings' && (
        <Settings
          settings={settings}
          records={records}
          onUpdateSettings={setSettings}
          onResetData={() => {
            setRecords(resetRecords());
            setSettings((previous) => ({ ...previous, tasks: [], favoriteIds: [] }));
          }}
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
