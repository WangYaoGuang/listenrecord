import { useMemo, useState } from 'react';
import { CalendarDays, Clock3, Flag, PencilLine, Plus, Search, Sparkles, Trash2, X } from 'lucide-react';
import type { Recording, TaskPriority, TaskStatus, UserTask } from '../types';
import {
  collectTasks,
  filterTasks,
  formatDueLabel,
  isTaskOverdue,
  PRIORITY_LABEL,
  STATUS_LABEL,
  toDateTimeLocalValue,
  type TaskFilter,
  type TaskItem,
} from '../lib/tasks';
import { uid } from '../lib/utils';

interface TasksProps {
  records: Recording[];
  customTasks: UserTask[];
  onToggleTask: (task: TaskItem) => void;
  onAddTask: (task: UserTask) => void;
  onUpdateTask: (task: UserTask) => void;
  onDeleteTask: (taskId: string) => void;
  onOpenDetail: (recordId: string) => void;
  showToast: (message: string) => void;
}

const TABS: Array<{ key: TaskFilter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'today', label: '今天' },
  { key: 'upcoming', label: '即将到来' },
  { key: 'done', label: '已完成' },
  { key: 'in_progress', label: '进行中' },
];

const STATUS_CLASS: Record<TaskStatus, string> = {
  todo: '!bg-slate-100 !text-slate-600 dark:!bg-slate-800 dark:!text-slate-300',
  in_progress: '!bg-blue-50 !text-blue-600 dark:!bg-blue-900/20 dark:!text-blue-300',
  done: '!bg-emerald-50 !text-emerald-600 dark:!bg-emerald-900/20 dark:!text-emerald-300',
};

const PRIORITY_CLASS: Record<TaskPriority, string> = {
  high: '!bg-rose-50 !text-rose-600 dark:!bg-rose-900/20 dark:!text-rose-300',
  medium: '!bg-amber-50 !text-amber-600 dark:!bg-amber-900/20 dark:!text-amber-300',
  low: '!bg-emerald-50 !text-emerald-600 dark:!bg-emerald-900/20 dark:!text-emerald-300',
};

/** 任务中心：汇总所有听记待办 + 用户手工任务（参考听记 v1.5 任务页） */
export default function Tasks({
  records,
  customTasks,
  onToggleTask,
  onAddTask,
  onUpdateTask,
  onDeleteTask,
  onOpenDetail,
  showToast,
}: TasksProps) {
  const [filter, setFilter] = useState<TaskFilter>('all');
  const [query, setQuery] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [status, setStatus] = useState<TaskStatus>('todo');
  const [editingId, setEditingId] = useState<string | null>(null);

  const allTasks = useMemo(() => collectTasks(records, customTasks), [records, customTasks]);
  const visible = useMemo(() => filterTasks(allTasks, filter, query), [allTasks, filter, query]);
  const counts = useMemo(() => ({
    all: allTasks.length,
    today: filterTasks(allTasks, 'today', '').length,
    upcoming: filterTasks(allTasks, 'upcoming', '').length,
    done: filterTasks(allTasks, 'done', '').length,
    in_progress: filterTasks(allTasks, 'in_progress', '').length,
  }), [allTasks]);

  const openCreate = () => {
    setTitle('');
    setDescription('');
    setPriority('medium');
    setStatus('todo');
    setEditingId(null);
    setDueDate(toDateTimeLocalValue(new Date(Date.now() + 60 * 60 * 1000)));
    setModalOpen(true);
  };

  const openEdit = (customTask: UserTask) => {
    setTitle(customTask.title);
    setDescription(customTask.description ?? '');
    setDueDate(customTask.dueDate ? toDateTimeLocalValue(new Date(customTask.dueDate)) : '');
    setPriority(customTask.priority);
    setStatus(customTask.status ?? (customTask.done ? 'done' : 'todo'));
    setEditingId(customTask.id);
    setModalOpen(true);
  };

  const submit = () => {
    const trimmed = title.trim();
    if (!trimmed) {
      setTitleError('任务标题不能为空');
      return;
    }
    setTitleError('');
    const due = dueDate ? new Date(dueDate) : null;
    const task: UserTask = {
      id: editingId ?? uid('task'),
      title: trimmed,
      description: description.trim() || undefined,
      dueDate: due && !Number.isNaN(due.getTime()) ? due.toISOString() : undefined,
      priority,
      status,
      done: status === 'done',
      createdAt: new Date().toISOString(),
    };
    if (editingId) {
      const original = customTasks.find((item) => item.id === editingId);
      onUpdateTask({ ...task, createdAt: original?.createdAt ?? task.createdAt });
    } else {
      onAddTask(task);
    }
    setModalOpen(false);
    showToast(editingId ? '任务已更新' : '任务已创建');
  };

  const [titleError, setTitleError] = useState('');

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white sm:text-3xl">任务</h1>
          <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
            把会议待办和个人事项集中在这里
          </p>
        </div>
        <button onClick={openCreate} className="btn-primary">
          <Plus size={16} /> 添加任务
        </button>
      </div>

      <section className="card p-4 sm:p-5">
        <div className="relative">
          <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索任务…"
            className="input !pl-10"
          />
        </div>
        <div className="mt-3 flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800 sm:w-fit">
          {TABS.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setFilter(tab.key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                filter === tab.key
                  ? 'bg-white text-brand-600 shadow-sm dark:bg-slate-900 dark:text-brand-300'
                  : 'text-slate-500 hover:text-slate-700 dark:text-slate-400'
              }`}
            >
              {tab.label}
              <span className="ml-1 opacity-60">{counts[tab.key]}</span>
            </button>
          ))}
        </div>
      </section>

      <section>
        {visible.length === 0 && (
          <div className="card px-6 py-16 text-center">
            <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-50 text-brand-500 dark:bg-brand-900/30 dark:text-brand-300">
              <CalendarDays size={28} />
            </span>
            <p className="mt-4 text-sm font-medium text-slate-600 dark:text-slate-300">
              {allTasks.length === 0 ? '还没有任务' : '没有符合条件的任务'}
            </p>
            <p className="mx-auto mt-2 max-w-md text-xs leading-relaxed text-slate-400">
              {allTasks.length === 0
                ? '可以在录音详情中提取待办事项，或通过右上角「添加任务」创建个人任务。'
                : '试试切换筛选条件或修改搜索关键词。'}
            </p>
          </div>
        )}
        <div className="space-y-2.5">
          {visible.map((task) => {
            const overdue = isTaskOverdue(task);
            return (
              <div
                key={task.key}
                className={`card flex items-start gap-3 p-4 transition ${
                  task.done ? 'opacity-70' : 'hover:border-brand-200 dark:hover:border-brand-800'
                }`}
              >
                <input
                  type="checkbox"
                  checked={task.done}
                  onChange={() => onToggleTask(task)}
                  aria-label={task.done ? `取消完成：${task.title}` : `完成任务：${task.title}`}
                  className="mt-1 h-4 w-4 shrink-0 accent-brand-600"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`text-sm font-medium ${
                        task.done
                          ? 'text-slate-400 line-through'
                          : 'text-slate-800 dark:text-slate-100'
                      }`}
                    >
                      {task.title}
                    </span>
                    <span className={`chip !py-0.5 ${PRIORITY_CLASS[task.priority]}`}>
                      <Flag size={11} /> {PRIORITY_LABEL[task.priority]}
                    </span>
                    <span className={`chip !py-0.5 ${STATUS_CLASS[task.status]}`}>
                      {STATUS_LABEL[task.status]}
                    </span>
                    <span
                      className={`chip !py-0.5 ${
                        overdue
                          ? '!bg-rose-50 !text-rose-600 dark:!bg-rose-900/20 dark:!text-rose-300'
                          : ''
                      }`}
                    >
                      <Clock3 size={11} /> {formatDueLabel(task.dueDate)}
                      {overdue ? ' · 已逾期' : ''}
                    </span>
                  </div>
                  {task.description && (
                    <p className="mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                      {task.description}
                    </p>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                    {task.kind === 'record' && task.sourceRecordId && (
                      <button
                        onClick={() => onOpenDetail(task.sourceRecordId!)}
                        className="text-brand-600 hover:underline dark:text-brand-300"
                      >
                        来自：{task.sourceTitle}
                      </button>
                    )}
                    {task.kind === 'custom' && <span>个人任务</span>}
                    {task.assignee && <span>责任人：{task.assignee}</span>}
                  </div>
                </div>
                {task.kind === 'custom' && (
                  <div className="flex shrink-0 gap-1">
                    <button
                      onClick={() => openEdit(customTasks.find((item) => item.id === task.id)!)}
                      className="rounded-lg p-1.5 text-slate-400 transition hover:bg-brand-50 hover:text-brand-600 dark:hover:bg-brand-900/20"
                      title="编辑任务"
                      aria-label="编辑任务"
                    >
                      <PencilLine size={15} />
                    </button>
                    <button
                      onClick={() => {
                        if (window.confirm(`删除任务「${task.title}」？`)) onDeleteTask(task.id);
                      }}
                      className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-500 dark:hover:bg-rose-900/20"
                      title="删除任务"
                      aria-label="删除任务"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-sm"
          onClick={() => setModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="新建任务"
            className="card w-full max-w-lg p-6"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-slate-900 dark:text-white">{editingId ? '编辑任务' : '新建任务'}</h2>
                <p className="mt-1 text-xs text-slate-400">记录一个需要跟进的事项</p>
              </div>
              <button
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="关闭"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-5 space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">任务标题</label>
                <input
                  autoFocus
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') submit();
                  }}
                  placeholder="输入任务名称…"
                  className="input"
                />
                {titleError && <p className="mt-1 text-xs text-rose-500">{titleError}</p>}
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">描述（可选）</label>
                <textarea
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  rows={3}
                  placeholder="添加备注…"
                  className="input resize-none"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">截止日期</label>
                <input
                  type="datetime-local"
                  value={dueDate}
                  onChange={(event) => setDueDate(event.target.value)}
                  className="input"
                />
              </div>
              <div>
                <span className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">优先级</span>
                <div className="grid grid-cols-3 gap-2">
                  {(['high', 'medium', 'low'] as const).map((level) => (
                    <button
                      key={level}
                      onClick={() => setPriority(level)}
                      className={`rounded-xl border px-3 py-2 text-xs font-medium transition ${
                        priority === level
                          ? 'border-brand-400 bg-brand-50 text-brand-700 dark:border-brand-700 dark:bg-brand-900/30 dark:text-brand-200'
                          : 'border-slate-200 text-slate-500 hover:border-brand-300 dark:border-slate-700 dark:text-slate-400'
                      }`}
                    >
                      {PRIORITY_LABEL[level]}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <span className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">状态</span>
                <div className="grid grid-cols-3 gap-2">
                  {(['todo', 'in_progress', 'done'] as const).map((value) => (
                    <button
                      key={value}
                      onClick={() => setStatus(value)}
                      className={`rounded-xl border px-3 py-2 text-xs font-medium transition ${
                        status === value
                          ? 'border-brand-400 bg-brand-50 text-brand-700 dark:border-brand-700 dark:bg-brand-900/30 dark:text-brand-200'
                          : 'border-slate-200 text-slate-500 hover:border-brand-300 dark:border-slate-700 dark:text-slate-400'
                      }`}
                    >
                      {STATUS_LABEL[value]}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="mt-6 flex items-center justify-end gap-2">
              <button onClick={() => setModalOpen(false)} className="btn-outline">取消</button>
              <button onClick={submit} className="btn-primary">
                <Sparkles size={15} /> {editingId ? '保存修改' : '创建任务'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
