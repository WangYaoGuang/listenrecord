import { useMemo, useState } from 'react';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  FileText,
  ListChecks,
  Mic,
  Sparkles,
} from 'lucide-react';
import type { Recording, UserTask } from '../types';
import {
  addDays,
  collectTasks,
  dateKey,
  formatChineseDate,
  formatDueLabel,
  formatHours,
  isTaskOverdue,
  parseDateKey,
  PRIORITY_LABEL,
  startOfWeek,
  todayKey,
  type TaskItem,
} from '../lib/tasks';
import { formatTime } from '../lib/utils';

interface ScheduleProps {
  records: Recording[];
  customTasks: UserTask[];
  onToggleTask: (task: TaskItem) => void;
  onOpenDetail: (recordId: string) => void;
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
type ViewMode = 'year' | 'month' | 'day';

/** 日程：由本地听记的 createdAt 与任务截止时间聚合出的月历视图（参考听记 v1.5 日程页） */
export default function Schedule({ records, customTasks, onToggleTask, onOpenDetail }: ScheduleProps) {
  const now = new Date();
  const today = todayKey();
  const [cursor, setCursor] = useState(() => new Date(now.getFullYear(), now.getMonth(), 1));
  const [selectedKey, setSelectedKey] = useState(today);
  const [viewMode, setViewMode] = useState<ViewMode>('month');

  const allTasks = useMemo(() => collectTasks(records, customTasks), [records, customTasks]);
  const recordsByDay = useMemo(() => {
    const map = new Map<string, Recording[]>();
    for (const record of records) {
      const key = dateKey(record.createdAt);
      if (!key) continue;
      const list = map.get(key);
      if (list) list.push(record);
      else map.set(key, [record]);
    }
    return map;
  }, [records]);
  const tasksByDay = useMemo(() => {
    const map = new Map<string, TaskItem[]>();
    for (const task of allTasks) {
      if (!task.dueDate) continue;
      const key = dateKey(task.dueDate);
      if (!key) continue;
      const list = map.get(key);
      if (list) list.push(task);
      else map.set(key, [task]);
    }
    return map;
  }, [allTasks]);

  const cells = useMemo(() => {
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const start = addDays(first, -first.getDay());
    return Array.from({ length: 42 }, (_, index) => {
      const date = addDays(start, index);
      return {
        date,
        key: dateKey(date),
        inMonth: date.getMonth() === cursor.getMonth(),
      };
    });
  }, [cursor]);

  const pendingCount = allTasks.filter((task) => !task.done).length;
  const weekStart = startOfWeek(now);
  const weekEnd = addDays(weekStart, 7);
  const weekSeconds = records.reduce((sum, record) => {
    const time = new Date(record.createdAt).getTime();
    return time >= weekStart.getTime() && time < weekEnd.getTime() ? sum + record.duration : sum;
  }, 0);
  const summaryCount = records.filter((record) => record.summary.length > 0).length;
  const todaySeconds = records
    .filter((record) => dateKey(record.createdAt) === today)
    .reduce((sum, record) => sum + record.duration, 0);

  const selectedRecords = recordsByDay.get(selectedKey) ?? [];
  const selectedTasks = tasksByDay.get(selectedKey) ?? [];
  const selectedSummaryCount = selectedRecords.filter((record) => record.summary.length > 0).length;

  const moveMonth = (delta: number) => {
    const next = new Date(cursor.getFullYear(), cursor.getMonth() + delta, 1);
    setCursor(next);
    setSelectedKey(dateKey(next));
  };
  const movePeriod = (delta: number) => {
    if (viewMode === 'year') {
      setCursor(new Date(cursor.getFullYear() + delta, cursor.getMonth(), 1));
    } else if (viewMode === 'day') {
      const next = addDays(parseDateKey(selectedKey), delta);
      setSelectedKey(dateKey(next));
      setCursor(new Date(next.getFullYear(), next.getMonth(), 1));
    } else {
      moveMonth(delta);
    }
  };
  const goToday = () => {
    const current = new Date();
    setCursor(new Date(current.getFullYear(), current.getMonth(), 1));
    setSelectedKey(todayKey());
  };

  // 年视图：12 个月，每格按任务/录音/总结打点
  const yearCells = useMemo(() => Array.from({ length: 12 }, (_, month) => {
    const prefix = `${cursor.getFullYear()}-${String(month + 1).padStart(2, '0')}`;
    let taskCount = 0;
    let recordCount = 0;
    let summaryCount = 0;
    for (const [key, items] of tasksByDay) if (key.startsWith(prefix)) taskCount += items.length;
    for (const [key, items] of recordsByDay) {
      if (!key.startsWith(prefix)) continue;
      recordCount += items.length;
      summaryCount += items.filter((record) => record.summary.length > 0).length;
    }
    return { month, taskCount, recordCount, summaryCount };
  }), [cursor, tasksByDay, recordsByDay]);

  // 日视图：08:00–20:00 时间轴
  const timeline = useMemo(() => Array.from({ length: 13 }, (_, index) => 8 + index), []);

  const greeting = now.getHours() < 12 ? '上午好' : now.getHours() < 18 ? '下午好' : '晚上好';

  const statCards = [
    { label: '听记总数', value: records.length, unit: '条', icon: Mic, className: 'bg-rose-50 text-rose-500 dark:bg-rose-900/20 dark:text-rose-300' },
    { label: '待完成任务', value: pendingCount, unit: '个', icon: ListChecks, className: 'bg-emerald-50 text-emerald-500 dark:bg-emerald-900/20 dark:text-emerald-300' },
    { label: '本周听记时长', value: formatHours(weekSeconds), unit: '', icon: Clock3, className: 'bg-violet-50 text-violet-500 dark:bg-violet-900/20 dark:text-violet-300' },
    { label: 'AI 纪要数量', value: summaryCount, unit: '篇', icon: FileText, className: 'bg-amber-50 text-amber-500 dark:bg-amber-900/20 dark:text-amber-300' },
    { label: '今日听记时长', value: formatHours(todaySeconds), unit: '', icon: Sparkles, className: 'bg-sky-50 text-sky-500 dark:bg-sky-900/20 dark:text-sky-300' },
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white sm:text-3xl">{greeting}，朋友</h1>
          <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
            今天是 {formatChineseDate(now)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => movePeriod(-1)} className="btn-outline !px-3" aria-label="上一周期">
            <ChevronLeft size={17} />
          </button>
          <button onClick={goToday} className="btn-outline !px-4">今天</button>
          <button onClick={() => movePeriod(1)} className="btn-outline !px-3" aria-label="下一周期">
            <ChevronRight size={17} />
          </button>
          <div className="ml-1 flex gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
            {([['year', '年'], ['month', '月'], ['day', '日']] as Array<[ViewMode, string]>).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setViewMode(key)}
                className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                  viewMode === key
                    ? 'bg-white text-brand-600 shadow-sm dark:bg-slate-900 dark:text-brand-300'
                    : 'text-slate-500 hover:text-slate-700 dark:text-slate-400'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {statCards.map((stat) => {
          const Icon = stat.icon;
          return (
            <div key={stat.label} className="card p-4">
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className={`flex h-8 w-8 items-center justify-center rounded-xl ${stat.className}`}>
                  <Icon size={16} />
                </span>
                {stat.label}
              </div>
              <div className="mt-3 text-2xl font-bold text-slate-900 dark:text-white">
                {stat.value}
                {stat.unit && <span className="ml-1 text-xs font-normal text-slate-400">{stat.unit}</span>}
              </div>
            </div>
          );
        })}
      </section>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
              {viewMode === 'year'
                ? `${cursor.getFullYear()}年`
                : viewMode === 'day'
                  ? formatChineseDate(parseDateKey(selectedKey))
                  : `${cursor.getFullYear()}年${cursor.getMonth() + 1}月`}
            </h2>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-violet-400" /> 任务</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-orange-400" /> 录音</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-emerald-400" /> 总结</span>
            </div>
          </div>

          {viewMode === 'year' && (
            <div className="mt-4 grid grid-cols-3 gap-3 sm:grid-cols-4">
              {yearCells.map((cell) => (
                <button
                  key={cell.month}
                  onClick={() => {
                    setCursor(new Date(cursor.getFullYear(), cell.month, 1));
                    setSelectedKey(dateKey(new Date(cursor.getFullYear(), cell.month, 1)));
                    setViewMode('month');
                  }}
                  className="rounded-xl border border-slate-100 p-4 text-left transition hover:border-brand-300 dark:border-slate-800"
                >
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{cell.month + 1}月</p>
                  <div className="mt-2 flex flex-wrap gap-1.5 text-[10px] text-slate-400">
                    {cell.taskCount > 0 && <span className="rounded-full bg-violet-100 px-1.5 py-0.5 text-violet-600 dark:bg-violet-900/30 dark:text-violet-300">任务 {cell.taskCount}</span>}
                    {cell.recordCount > 0 && <span className="rounded-full bg-orange-100 px-1.5 py-0.5 text-orange-600 dark:bg-orange-900/30 dark:text-orange-300">录音 {cell.recordCount}</span>}
                    {cell.summaryCount > 0 && <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-300">总结 {cell.summaryCount}</span>}
                  </div>
                </button>
              ))}
            </div>
          )}

          {viewMode === 'day' && (
            <div className="mt-4 space-y-3">
              <p className="text-xs text-slate-400">时间轴 08:00–20:00 · 点击任务可切换完成状态</p>
              <div className="space-y-1">
                {timeline.map((hour) => {
                  const hourLabel = `${String(hour).padStart(2, '0')}:00`;
                  const hourTasks = selectedTasks.filter((task) => task.dueDate && new Date(task.dueDate).getHours() === hour);
                  const hourRecords = selectedRecords.filter((record) => new Date(record.createdAt).getHours() === hour);
                  if (hourTasks.length === 0 && hourRecords.length === 0) return null;
                  return (
                    <div key={hour} className="flex gap-3 rounded-lg border border-slate-100 p-3 dark:border-slate-800">
                      <span className="w-12 shrink-0 font-mono text-xs text-slate-400">{hourLabel}</span>
                      <div className="min-w-0 flex-1 space-y-1.5">
                        {hourTasks.map((task) => (
                          <div key={task.key} className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                            <input type="checkbox" checked={task.done} onChange={() => onToggleTask(task)} className="h-3.5 w-3.5 accent-brand-600" />
                            <span className={task.done ? 'line-through text-slate-400' : ''}>{task.title}</span>
                            <span className="text-[10px] text-slate-400">{PRIORITY_LABEL[task.priority]}</span>
                          </div>
                        ))}
                        {hourRecords.map((record) => (
                          <button key={record.id} onClick={() => onOpenDetail(record.id)} className="block text-xs text-brand-600 hover:underline dark:text-brand-300">
                            🎙 {record.title} · {formatTime(record.duration)}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
              {selectedTasks.length === 0 && selectedRecords.length === 0 && (
                <div className="rounded-xl bg-slate-50 px-4 py-8 text-center text-xs text-slate-400 dark:bg-slate-800/50">当天暂无安排。</div>
              )}
              <div className="rounded-xl bg-emerald-50/60 p-4 dark:bg-emerald-900/10">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                  <Sparkles size={14} /> AI 洞察
                </p>
                <p className="mt-2 text-xs leading-relaxed text-emerald-700/70 dark:text-emerald-300/70">
                  当天有 {selectedRecords.length} 条听记、{selectedTasks.length} 项到期任务、{selectedSummaryCount} 篇纪要。
                </p>
              </div>
            </div>
          )}

          {viewMode === 'month' && (
          <>
          <div className="mt-4 grid grid-cols-7 text-center text-xs font-medium text-slate-400">
            {WEEKDAYS.map((weekday) => <div key={weekday} className="py-2">{weekday}</div>)}
          </div>
          <div className="grid grid-cols-7 gap-1.5">
            {cells.map((cell) => {
              const dayRecords = recordsByDay.get(cell.key) ?? [];
              const dayTasks = tasksByDay.get(cell.key) ?? [];
              const daySummary = dayRecords.some((record) => record.summary.length > 0);
              const selected = cell.key === selectedKey;
              const isToday = cell.key === today;
              return (
                <button
                  key={cell.key}
                  onClick={() => setSelectedKey(cell.key)}
                  className={`flex min-h-[78px] flex-col rounded-xl border p-2 text-left align-top transition ${
                    selected
                      ? 'border-brand-500 bg-brand-50/70 shadow-sm dark:border-brand-500 dark:bg-brand-900/30'
                      : 'border-slate-100 hover:border-brand-200 dark:border-slate-800 dark:hover:border-brand-800'
                  } ${cell.inMonth ? '' : 'opacity-40'}`}
                >
                  <span className="flex items-center gap-1">
                    <span
                      className={`flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs font-semibold ${
                        isToday ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {cell.date.getDate()}
                    </span>
                    {isToday && <span className="text-[9px] text-slate-400">今天</span>}
                  </span>
                  <span className="mt-1.5 flex flex-wrap gap-1">
                    {dayTasks.length > 0 && (
                      <span className="rounded-full bg-violet-100 px-1.5 py-0.5 text-[9px] font-medium text-violet-600 dark:bg-violet-900/30 dark:text-violet-300">
                        任务 {dayTasks.length}
                      </span>
                    )}
                    {dayRecords.length > 0 && (
                      <span className="rounded-full bg-orange-100 px-1.5 py-0.5 text-[9px] font-medium text-orange-600 dark:bg-orange-900/30 dark:text-orange-300">
                        录音 {dayRecords.length}
                      </span>
                    )}
                    {daySummary && (
                      <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[9px] font-medium text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-300">
                        总结
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
          </>
          )}
        </section>

        <aside className="space-y-4">
          <section className="card p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                {formatChineseDate(parseDateKey(selectedKey))}
              </h2>
              <span className="chip">{selectedRecords.length} 条录音</span>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              任务 {selectedTasks.length} · 含 AI 纪要 {selectedSummaryCount} 篇
            </p>

            <h3 className="mt-5 flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
              <Mic size={13} /> 当日听记
            </h3>
            <div className="mt-2 space-y-2">
              {selectedRecords.length === 0 && (
                <p className="rounded-xl bg-slate-50 px-3 py-3 text-xs text-slate-400 dark:bg-slate-800/50">当天还没有听记。</p>
              )}
              {selectedRecords.map((record) => (
                <button
                  key={record.id}
                  onClick={() => onOpenDetail(record.id)}
                  className="block w-full rounded-xl border border-slate-100 p-3 text-left transition hover:border-brand-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:border-brand-800 dark:hover:bg-slate-800/40"
                >
                  <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{record.title}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                    <span>{new Date(record.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}</span>
                    <span>·</span>
                    <span>{formatTime(record.duration)}</span>
                    <span>·</span>
                    <span>{record.segments.length} 句</span>
                    {record.summary.length > 0 && <span className="chip !py-0.5">纪要 {record.summary.length}</span>}
                  </p>
                  {record.summary[0] && (
                    <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-slate-500 dark:text-slate-400">{record.summary[0]}</p>
                  )}
                </button>
              ))}
            </div>

            <h3 className="mt-5 flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
              <ListChecks size={13} /> 当日到期任务
            </h3>
            <div className="mt-2 space-y-2">
              {selectedTasks.length === 0 && (
                <p className="rounded-xl bg-slate-50 px-3 py-3 text-xs text-slate-400 dark:bg-slate-800/50">当天没有到期任务。</p>
              )}
              {selectedTasks.map((task) => {
                const overdue = isTaskOverdue(task);
                return (
                  <div key={task.key} className="flex items-start gap-2.5 rounded-xl border border-slate-100 p-3 dark:border-slate-800">
                    <input
                      type="checkbox"
                      checked={task.done}
                      onChange={() => onToggleTask(task)}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-brand-600"
                      aria-label={task.done ? `取消完成：${task.title}` : `完成任务：${task.title}`}
                    />
                    <div className="min-w-0 flex-1">
                      <p className={`text-xs leading-relaxed ${task.done ? 'text-slate-400 line-through' : 'text-slate-700 dark:text-slate-200'}`}>
                        {task.title}
                      </p>
                      <p className="mt-1 flex flex-wrap gap-1.5 text-[10px] text-slate-400">
                        <span className={overdue ? 'text-rose-500' : ''}>
                          <Clock3 size={10} className="mr-0.5 inline" />
                          {formatDueLabel(task.dueDate)}{overdue ? ' · 已逾期' : ''}
                        </span>
                        <span>· {PRIORITY_LABEL[task.priority]}</span>
                        {task.kind === 'record' && task.sourceRecordId && (
                          <button
                            onClick={() => onOpenDetail(task.sourceRecordId!)}
                            className="text-brand-600 hover:underline dark:text-brand-300"
                          >
                            · 来自听记
                          </button>
                        )}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
