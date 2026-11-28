/**
 * 本地状态：记住「哪些已经报过」，下次只差出新东西。
 *
 * 状态存在 `<dataDir>/github/state.json`。它是去重账本，不是内容库：只留 id、计数和时刻，
 * 不复制评论正文——正文进了会话，没必要再存一份。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Item, RepoInfo, Snapshot } from './github.ts';

export interface RepoStat {
  stars: number;
  forks: number;
  openIssues: number;
}

export interface GithubState {
  v: 1;
  username: string;
  /** 已报过的条目 id，最多保留 maxSeen 条。 */
  seen: string[];
  repoStats: Record<string, RepoStat>;
  lastCheckAt: string | null;
  lastReportAt: string | null;
  /** 最近一次每日汇总的本地日期 `YYYY-MM-DD`。 */
  lastDaily: string;
  reports: number;
  baselined: boolean;
  lastError: string | null;
}

export function emptyState(username = ''): GithubState {
  return {
    v: 1,
    username,
    seen: [],
    repoStats: {},
    lastCheckAt: null,
    lastReportAt: null,
    lastDaily: '',
    reports: 0,
    baselined: false,
    lastError: null,
  };
}

export function loadState(file: string): GithubState | null {
  try {
    if (!existsSync(file)) return null;
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<GithubState>;
    if (!raw || raw.v !== 1) return null;
    const state = emptyState(typeof raw.username === 'string' ? raw.username : '');
    state.seen = Array.isArray(raw.seen) ? raw.seen.filter((id): id is string => typeof id === 'string').slice(-600) : [];
    state.repoStats = {};
    if (raw.repoStats && typeof raw.repoStats === 'object') {
      for (const [name, value] of Object.entries(raw.repoStats)) {
        const stat = value as Partial<RepoStat> | null;
        if (!stat || typeof stat !== 'object') continue;
        state.repoStats[name] = {
          stars: Number(stat.stars) || 0,
          forks: Number(stat.forks) || 0,
          openIssues: Number(stat.openIssues) || 0,
        };
      }
    }
    state.lastCheckAt = typeof raw.lastCheckAt === 'string' ? raw.lastCheckAt : null;
    state.lastReportAt = typeof raw.lastReportAt === 'string' ? raw.lastReportAt : null;
    state.lastDaily = typeof raw.lastDaily === 'string' ? raw.lastDaily : '';
    state.reports = Math.max(0, Math.floor(Number(raw.reports) || 0));
    state.baselined = raw.baselined === true;
    state.lastError = typeof raw.lastError === 'string' ? raw.lastError : null;
    return state;
  } catch {
    return null;
  }
}

export function saveState(file: string, state: GithubState): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(state), 'utf8');
  renameSync(tmp, file);
}

export interface Diff {
  /** 这一轮第一次看到、还没报过的动态。 */
  activity: Item[];
  /** 这一轮第一次看到、还没报过的反馈（含星标/fork 变化）。 */
  feedback: Item[];
  /** 写入账本后的新状态；调用方负责落盘。 */
  next: GithubState;
}

const byNewest = (a: Item, b: Item): number => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0);

/**
 * 用一份快照推进账本：返回没见过的事实，并记下这一轮看到的全部 id。
 * 第一次（baselined=false）不返回任何条目——刚装上就把三百条历史倒出来只会吓到人。
 */
export function diffSnapshot(state: GithubState, snapshot: Snapshot, maxSeen = 600): Diff {
  const seen = new Set(state.seen);
  const fresh: Item[] = [];
  for (const item of [...snapshot.activity, ...snapshot.feedback]) {
    if (!item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    fresh.push(item);
  }

  const stats: Record<string, RepoStat> = {};
  const starItems: Item[] = [];
  for (const repo of snapshot.repos) {
    stats[repo.fullName] = { stars: repo.stars, forks: repo.forks, openIssues: repo.openIssues };
    const before = state.repoStats[repo.fullName];
    if (!before || !state.baselined) continue;
    if (repo.stars > before.stars) {
      starItems.push({
        id: `stars:${repo.fullName}:${repo.stars}`,
        kind: 'feedback',
        at: snapshot.at,
        repo: repo.fullName,
        actor: '',
        text: `新星标 +${repo.stars - before.stars}（${repo.fullName}，现在 ${repo.stars} 星）`,
        url: repo.htmlUrl,
      });
    }
    if (repo.forks > before.forks) {
      starItems.push({
        id: `forks:${repo.fullName}:${repo.forks}`,
        kind: 'feedback',
        at: snapshot.at,
        repo: repo.fullName,
        actor: '',
        text: `新 fork +${repo.forks - before.forks}（${repo.fullName}，现在 ${repo.forks} 个）`,
        url: repo.htmlUrl,
      });
    }
  }
  for (const item of starItems) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    fresh.push(item);
  }

  const activity = state.baselined ? fresh.filter((item) => item.kind === 'activity').sort(byNewest) : [];
  const feedback = state.baselined ? fresh.filter((item) => item.kind === 'feedback').sort(byNewest) : [];

  const next: GithubState = {
    ...state,
    username: snapshot.username,
    seen: [...seen].slice(-maxSeen),
    repoStats: stats,
    lastCheckAt: snapshot.at,
    baselined: true,
  };
  return { activity, feedback, next };
}

/** 面板与工具用的仓库摘要。 */
export function statOf(repos: RepoInfo[]): { stars: number; forks: number; openIssues: number } {
  return repos.reduce((sum, repo) => ({
    stars: sum.stars + repo.stars,
    forks: sum.forks + repo.forks,
    openIssues: sum.openIssues + repo.openIssues,
  }), { stars: 0, forks: 0, openIssues: 0 });
}
