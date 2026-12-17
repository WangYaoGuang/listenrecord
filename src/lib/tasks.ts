/**
 * 任务中心与日程共用的本地任务聚合：
 * - 从每一条听记记录的 todos 派生任务（不复制数据，切换状态直接改回原记录）；
 * - 合并用户手工创建的任务（保存在 settings.tasks）；
 * - 提供日期 key、截止日推断、优先级推断、筛选与展示文案。
 */
import type { Recording, TaskPriority, TaskStatus, UserTask } from '../types';

export type TaskFilter = 'all' | 'today' | 'upcoming' | 'done' | 'in_progress';

export interface TaskItem {
  /** 跨来源唯一 key：`record:<recordId>:<todoId>` 或 `custom:<taskId>` */
  key: string;
  kind: 'custom' | 'record';
  /** 记录待办的 todoId 或自定义任务 id */
  id: string;
  title: string;
  description?: string;
  dueDate?: string;
  priority: TaskPriority;
  status: TaskStatus;
  done: boolean;
  sourceRecordId?: string;
  sourceTitle?: string;
  assignee?: string;
  createdAt: string;
}

export const PRIORITY_LABEL: Record<TaskPriority, string> = {
  high: '高优先级',
  medium: '中优先级',
  low: '低优先级',
};

export const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: '待办',
  in_progress: '进行中',
  done: '已完成',
};

const PRIORITY_ORDER: Record<TaskPriority, number> = { high: 0, medium: 1, low: 2 };
const WEEKDAY_INDEX: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** 本地日期 → YYYY-MM-DD（用于日历分组，不经过 UTC 偏移） */
export function dateKey(input: string | Date): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function parseDateKey(key: string): Date {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year || 1970, (month || 1) - 1, day || 1);
}

export function todayKey(): string {
  return dateKey(new Date());
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export function startOfWeek(date: Date): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const offset = (next.getDay() + 6) % 7; // 周一为一周起点
  next.setDate(next.getDate() - offset);
  next.setHours(0, 0, 0, 0);
  return next;
}

/** Date → datetime-local 输入框可用的本地时间字符串 */
export function toDateTimeLocalValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 结束于当天 20:00 的本地时间，用于从文本推断出的截止日（只关心日期） */
function endOfLocalDay(date: Date): string {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 20, 0, 0, 0);
  return next.toISOString();
}

/** 从待办文本推断截止日（以记录创建时间为基准），无法判断时返回 undefined。 */
export function inferDueDate(text: string, baseIso: string): string | undefined {
  const base = new Date(baseIso);
  const anchor = Number.isNaN(base.getTime()) ? new Date() : base;
  const day = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());

  if (/今天|今晚|今日/.test(text)) return endOfLocalDay(day);
  if (/明天|明日/.test(text)) return endOfLocalDay(addDays(day, 1));
  if (/后天/.test(text)) return endOfLocalDay(addDays(day, 2));

  const weekMatch = text.match(/(下下周|下周|本周|这周)([一二三四五六日天])/);
  if (weekMatch) {
    const prefix = weekMatch[1];
    const targetWeekday = WEEKDAY_INDEX[weekMatch[2]];
    // 以周一为一周起点计算，避免「下周三」被多算一周。
    const currentIndex = (day.getDay() + 6) % 7;
    const targetIndex = (targetWeekday + 6) % 7;
    if (prefix === '下周') {
      return endOfLocalDay(addDays(day, 7 - currentIndex + targetIndex));
    }
    if (prefix === '下下周') {
      return endOfLocalDay(addDays(day, 14 - currentIndex + targetIndex));
    }
    let diff = targetIndex - currentIndex;
    if (diff < 0) diff += 7;
    return endOfLocalDay(addDays(day, diff));
  }
  if (/下周/.test(text)) return endOfLocalDay(addDays(day, 7));
  if (/本周|这周/.test(text)) {
    const daysToSunday = (7 - day.getDay()) % 7;
    return endOfLocalDay(addDays(day, daysToSunday));
  }
  if (/月底/.test(text)) {
    return endOfLocalDay(new Date(day.getFullYear(), day.getMonth() + 1, 0));
  }
  const monthDay = text.match(/(\d{1,2})月(\d{1,2})[日号]/);
  if (monthDay) {
    const target = new Date(day.getFullYear(), Number(monthDay[1]) - 1, Number(monthDay[2]));
    if (target.getTime() < day.getTime()) target.setFullYear(target.getFullYear() + 1);
    return endOfLocalDay(target);
  }
  return undefined;
}

function inferPriority(text: string): TaskPriority {
  if (/紧急|马上|立刻|务必|尽快|今天|今晚|最高|重要/.test(text)) return 'high';
  if (/有空|以后|下月|不着急|低优先|不急/.test(text)) return 'low';
  return 'medium';
}

/** 归一化状态：兼容只有 done 字段的旧数据 */
export function normalizeStatus(status: TaskStatus | undefined, done: boolean): TaskStatus {
  if (status === 'todo' || status === 'in_progress' || status === 'done') return status;
  return done ? 'done' : 'todo';
}

/** 把记录待办 + 用户任务合并为统一的 TaskItem 列表。 */
export function collectTasks(records: Recording[], customTasks: UserTask[] | undefined): TaskItem[] {
  const items: TaskItem[] = [];
  for (const record of records) {
    for (const todo of record.todos) {
      items.push({
        key: `record:${record.id}:${todo.id}`,
        kind: 'record',
        id: todo.id,
        title: todo.text,
        description: record.title,
        dueDate: inferDueDate(todo.text, record.createdAt),
        priority: inferPriority(todo.text),
        status: todo.done ? 'done' : 'todo',
        done: todo.done,
        sourceRecordId: record.id,
        sourceTitle: record.title,
        assignee: todo.assignee,
        createdAt: record.createdAt,
      });
    }
  }
  for (const task of customTasks ?? []) {
    const status = normalizeStatus(task.status, task.done);
    items.push({
      key: `custom:${task.id}`,
      kind: 'custom',
      id: task.id,
      title: task.title,
      description: task.description,
      dueDate: task.dueDate,
      priority: task.priority,
      status,
      done: status === 'done',
      createdAt: task.createdAt,
    });
  }
  return items;
}

export function filterTasks(items: TaskItem[], filter: TaskFilter, query: string): TaskItem[] {
  const keyword = query.trim().toLowerCase();
  const today = todayKey();
  const filtered = items.filter((item) => {
    if (filter === 'today' && !(item.dueDate && !item.done && dateKey(item.dueDate) === today)) return false;
    if (filter === 'upcoming' && !(item.dueDate && !item.done && dateKey(item.dueDate) > today)) return false;
    if (filter === 'done' && !item.done) return false;
    if (filter === 'in_progress' && item.status !== 'in_progress') return false;
    if (!keyword) return true;
    return `${item.title} ${item.description ?? ''} ${item.sourceTitle ?? ''} ${item.assignee ?? ''}`
      .toLowerCase()
      .includes(keyword);
  });
  return filtered.sort((a, b) => {
    const doneA = a.status === 'done' ? 1 : 0;
    const doneB = b.status === 'done' ? 1 : 0;
    if (doneA !== doneB) return doneA - doneB;
    const dueA = a.dueDate ? new Date(a.dueDate).getTime() : Number.POSITIVE_INFINITY;
    const dueB = b.dueDate ? new Date(b.dueDate).getTime() : Number.POSITIVE_INFINITY;
    if (dueA !== dueB) return dueA - dueB;
    if (a.priority !== b.priority) return PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });
}

/** 截止时间展示：今天/明天带时间，跨年显示年份。 */
export function formatDueLabel(dueDate?: string): string {
  if (!dueDate) return '未设置截止时间';
  const due = new Date(dueDate);
  if (Number.isNaN(due.getTime())) return '未设置截止时间';
  const time = `${pad(due.getHours())}:${pad(due.getMinutes())}`;
  const key = dateKey(due);
  const today = new Date();
  if (key === todayKey()) return `今天 ${time}`;
  if (key === dateKey(addDays(today, 1))) return `明天 ${time}`;
  if (key === dateKey(addDays(today, -1))) return `昨天 ${time}`;
  const year = due.getFullYear() !== today.getFullYear() ? `${due.getFullYear()}年` : '';
  return `${year}${due.getMonth() + 1}月${due.getDate()}日 ${time}`;
}

export function isTaskOverdue(task: TaskItem): boolean {
  if (task.done || !task.dueDate) return false;
  const due = new Date(task.dueDate);
  return !Number.isNaN(due.getTime()) && due.getTime() < Date.now();
}

export function formatHours(seconds: number): string {
  const hours = Math.max(0, seconds) / 3600;
  if (hours === 0) return '0 h';
  return `${hours >= 10 ? hours.toFixed(0) : hours.toFixed(1)} h`;
}

export function formatChineseDate(date: Date): string {
  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 · ${weekdays[date.getDay()]}`;
}
