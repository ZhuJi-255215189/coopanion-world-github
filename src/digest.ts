/**
 * 把快照整理成给人（经 bot 转述）看的中文短报。
 *
 * 这里只管措辞与裁剪，不碰网络、不碰状态：同样的输入永远得到同样的文本，
 * 方便测试，也方便以后换一种汇报口径时只改这一个文件。
 */
import type { Item, RepoInfo, Snapshot } from './github.ts';

export interface Clock {
  /** `01:34`；不是今天时是 `11-06 01:34`。 */
  format(iso: string): string;
  /** 本地 `HH:MM`。 */
  time(iso: string): string;
  /** 本地日期 `YYYY-MM-DD`。 */
  date(iso: string): string;
  /** 这一个时刻在本地是几点（0–23）。 */
  hour(iso: string): number;
  /** 本地 `HH:MM` 的分钟数。 */
  minutes(iso: string): number;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** 按时区取年月日时分；时区坏掉时退回进程本地时区，不让格式化把整轮检查炸掉。 */
function partsOf(date: Date, timezone: string): { y: string; m: string; d: string; h: number; min: number } {
  const read = (tz: string | undefined): Record<string, string> => {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const out: Record<string, string> = {};
    for (const part of fmt.formatToParts(date)) out[part.type] = part.value;
    return out;
  };
  let p: Record<string, string>;
  try {
    p = read(timezone || undefined);
  } catch {
    p = read(undefined);
  }
  return { y: p.year ?? '1970', m: p.month ?? '01', d: p.day ?? '01', h: Number(p.hour ?? 0), min: Number(p.minute ?? 0) };
}

export function clock(timezone: string, now = new Date()): Clock {
  const today = partsOf(now, timezone);
  return {
    format(iso: string): string {
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return '';
      const p = partsOf(date, timezone);
      const time = `${pad(p.h)}:${pad(p.min)}`;
      return p.y === today.y && p.m === today.m && p.d === today.d ? time : `${p.m}-${p.d} ${time}`;
    },
    time(iso: string): string {
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return '';
      const p = partsOf(date, timezone);
      return `${pad(p.h)}:${pad(p.min)}`;
    },
    date(iso: string): string {
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return '';
      const p = partsOf(date, timezone);
      return `${p.y}-${p.m}-${p.d}`;
    },
    hour(iso: string): number {
      const date = new Date(iso);
      return Number.isNaN(date.getTime()) ? 0 : partsOf(date, timezone).h;
    },
    minutes(iso: string): number {
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return 0;
      const p = partsOf(date, timezone);
      return p.h * 60 + p.min;
    },
  };
}

/** `HH:MM` → 当天分钟数；格式不对返回 null。 */
export function parseClockTime(value: string): number | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** 免打扰时段；from 与 to 相等表示不启用，from > to 表示跨午夜。 */
export function inQuietHours(hour: number, from: number, to: number): boolean {
  if (from === to) return false;
  return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}

/** 到点后第一次检查时算到期；同一天只发一次。 */
export function dailyDue(minutesNow: number, dailyAt: string, lastDaily: string, localDate: string): boolean {
  const target = parseClockTime(dailyAt);
  if (target === null) return false;
  return minutesNow >= target && lastDaily !== localDate;
}

export function relative(iso: string | null, now = Date.now()): string {
  if (!iso) return '还没检查过';
  const ms = now - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '还没检查过';
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hours = Math.round(min / 60);
  if (hours < 48) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}

export interface ReportInput {
  username: string;
  at: string;
  since: string | null;
  activity: readonly Item[];
  feedback: readonly Item[];
  maxItems: number;
  notes: readonly string[];
  timezone: string;
  /** 标题里的窗口说明；缺省「新动态」。 */
  label?: string;
  /** 简报要显示「近 N 小时」。 */
  hours?: number;
}

export function renderReport(input: ReportInput): string {
  const c = clock(input.timezone, new Date(input.at));
  const lines: string[] = [];
  const title = input.label ?? '动态';
  const window = input.hours && input.hours > 0
    ? ` · 近 ${input.hours >= 48 ? `${Math.round(input.hours / 24)} 天` : `${input.hours} 小时`}`
    : '';
  lines.push(`[GitHub ${title}] @${input.username} · ${c.format(input.at)}${window}`);
  if (input.since) lines.push(`上次检查：${c.format(input.since)}`);

  const section = (heading: string, items: readonly Item[]): void => {
    if (!items.length) return;
    lines.push(`${heading} ${items.length} 条：`);
    for (const item of items.slice(0, input.maxItems)) {
      const when = c.format(item.at);
      const detail = item.detail ? `：「${item.detail}」` : '';
      lines.push(`· ${when ? `${when} ` : ''}${item.text}${detail}`);
    }
    if (items.length > input.maxItems) lines.push(`· 还有 ${items.length - input.maxItems} 条没列。`);
  };

  section('动态', input.activity);
  section('反馈', input.feedback);
  if (!input.activity.length && !input.feedback.length) lines.push('这段时间没有新的动态或反馈。');
  for (const note of input.notes) lines.push(`（${note}）`);
  return lines.join('\n');
}

export function renderBaseline(snapshot: Snapshot, timezone: string): string {
  const c = clock(timezone, new Date(snapshot.at));
  const latest = [...snapshot.activity].sort((a, b) => (a.at < b.at ? 1 : -1))[0];
  const scope = snapshot.profile
    ? `${snapshot.profile.publicRepos} 个公开仓库、${snapshot.profile.followers} 个关注者`
    : `${snapshot.repos.length} 个仓库`;
  const lines = [
    `[GitHub 监视已开始] @${snapshot.username}`,
    `范围：${scope}；看的是最近推送的 ${snapshot.repos.length} 个仓库。`,
  ];
  if (latest) lines.push(`最近一条公开动态：${c.format(latest.at)} ${latest.text}。`);
  for (const note of snapshot.notes) lines.push(`（${note}）`);
  lines.push('之后只汇报新出现的动态和反馈；想立刻看全量就问一声。');
  return lines.join('\n');
}

export function renderEmpty(username: string): string {
  return `[GitHub] @${username} 这段时间没有新的动态或反馈。`;
}

export function renderError(message: string): string {
  return `[GitHub 出错] ${message}`;
}

export interface StatusInput {
  username: string;
  configured: boolean;
  paused: boolean;
  intervalMinutes: number;
  timezone: string;
  lastCheckAt: string | null;
  lastReportAt: string | null;
  reports: number;
  rate: { limit: number; remaining: number } | null;
  token: boolean;
  repos: readonly RepoInfo[];
  error: string | null;
}

export function renderStatus(input: StatusInput, now = new Date()): string {
  const c = clock(input.timezone, now);
  const lines: string[] = [];
  const head = input.configured ? `GitHub @${input.username}：` : 'GitHub：还没设置用户名';
  lines.push(`${head}${input.paused ? '主动检查已暂停' : `每 ${input.intervalMinutes} 分钟检查一次`}。`);
  lines.push(`上次检查：${relative(input.lastCheckAt, now.getTime())}${input.lastCheckAt ? `（${c.format(input.lastCheckAt)}）` : ''}；已汇报 ${input.reports} 次。`);
  if (input.repos.length) {
    const stars = input.repos.reduce((sum, repo) => sum + repo.stars, 0);
    lines.push(`仓库 ${input.repos.length} 个，共 ${stars} 星。`);
  }
  lines.push(`Token：${input.token ? '已配置（能读通知）' : '未配置（只看公开部分）'}。`);
  if (input.rate && input.rate.limit > 0) lines.push(`API 余量：${input.rate.remaining}/${input.rate.limit}。`);
  if (input.error) lines.push(`上次出错：${input.error}`);
  return lines.join('\n');
}

/** 简报标题：`近 24 小时` 这类。 */
export function windowLabel(hours: number): string {
  if (hours >= 48) return `${Math.round(hours / 24)} 天`;
  return `${Math.max(1, Math.round(hours))} 小时`;
}
