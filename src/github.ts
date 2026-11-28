/**
 * GitHub REST 的最小客户端：只读，只要「我做了什么」和「别人对我做了什么」两类事实。
 *
 * 没有 Token 时走公开端点：60 次/小时，只看得到公开事件与仓库计数。
 * 有 Token 时多一条 `/notifications`（未读通知），并顺带确认 Token 属于谁。
 * 这里不写任何东西回 GitHub，也不发评论。
 */

export interface GithubProfile {
  login: string;
  name: string;
  publicRepos: number;
  followers: number;
  htmlUrl: string;
}

export interface RepoInfo {
  fullName: string;
  stars: number;
  forks: number;
  openIssues: number;
  pushedAt: string;
  htmlUrl: string;
}

export type ItemKind = 'activity' | 'feedback';

/** 一条可以直接排进汇报的事实。`id` 是去重键。 */
export interface Item {
  id: string;
  kind: ItemKind;
  at: string;
  repo: string;
  actor: string;
  text: string;
  detail?: string;
  url?: string;
}

export interface RateInfo {
  limit: number;
  remaining: number;
  resetAt: string | null;
}

export interface Snapshot {
  at: string;
  username: string;
  profile: GithubProfile | null;
  repos: RepoInfo[];
  activity: Item[];
  feedback: Item[];
  /** 这一轮没能取到的东西，原样给 bot 看，由它决定要不要提。 */
  notes: string[];
  rate: RateInfo;
}

export class GithubError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'GithubError';
    this.status = status;
  }
}

const API = 'https://api.github.com';
const VERSION = '0.1.0';
const UA = `coopanion-world-github/${VERSION}`;

const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

/** `refs/heads/main` → `main`；`refs/tags/v1` → `v1`。 */
const shortRef = (ref: string): string => ref.replace(/^refs\/(heads|tags)\//, '');

const repoName = (full: string): string => full.slice(full.lastIndexOf('/') + 1);

/** 通知里的 API 地址换成网页地址：`/pulls/3` 在网页上是 `/pull/3`。 */
const htmlUrl = (apiUrl: string | undefined, repo?: string): string | undefined => {
  if (!apiUrl) return undefined;
  const url = apiUrl
    .replace('https://api.github.com/repos/', 'https://github.com/')
    .replace('/pulls/', '/pull/');
  return url;
};

interface RateCarrier {
  limit: number;
  remaining: number;
  resetAt: string | null;
}

const readRate = (headers: Headers): RateCarrier => {
  const num = (name: string): number => {
    const n = Number(headers.get(name));
    return Number.isFinite(n) ? n : 0;
  };
  const reset = num('x-ratelimit-reset');
  return {
    limit: num('x-ratelimit-limit'),
    remaining: num('x-ratelimit-remaining'),
    resetAt: reset > 0 ? new Date(reset * 1000).toISOString() : null,
  };
};

export interface GithubApiOptions {
  username: string;
  token?: string | null;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class GithubApi {
  readonly username: string;
  private readonly token: string | null;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private rate: RateInfo = { limit: 0, remaining: 0, resetAt: null };

  constructor(opts: GithubApiOptions) {
    this.username = opts.username;
    this.token = opts.token?.trim() || null;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  get hasToken(): boolean {
    return this.token !== null;
  }

  get lastRate(): RateInfo {
    return this.rate;
  }

  /** 通用调用：上传这类需要 POST / PATCH 的地方用，返回解析后的 JSON。 */
  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const { data } = await this.request<T>(path, undefined, { method, body });
    return data;
  }

  private async request<T>(path: string, token?: string | null, init?: { method?: string; body?: unknown }): Promise<{ data: T; rate: RateCarrier }> {
    const auth = token === undefined ? this.token : token;
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      'user-agent': UA,
      'x-github-api-version': '2022-11-28',
    };
    if (auth) headers.authorization = `Bearer ${auth}`;
    const method = init?.method ?? 'GET';
    if (init?.body !== undefined) headers['content-type'] = 'application/json';
    let response: Response;
    try {
      response = await this.fetchImpl(`${API}${path}`, {
        method,
        headers,
        ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new GithubError(`连不上 GitHub：${detail}`);
    }
    const rate = readRate(response.headers);
    // 搜索端点有自己的一套限额（10 次/分钟），别拿它盖掉核心 API 的余量。
    if (rate.limit > 0 && !path.startsWith('/search')) this.rate = { limit: rate.limit, remaining: rate.remaining, resetAt: rate.resetAt };
    const body = await response.text();
    let parsed: unknown = null;
    if (body) {
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const message = (parsed as { message?: unknown } | null)?.message;
      if (response.status === 401) throw new GithubError('Token 无效或已过期', 401);
      if (response.status === 404) throw new GithubError(`GitHub 返回 404：${typeof message === 'string' && message ? message : '找不到'}`, 404);
      if ((response.status === 403 || response.status === 429) && rate.remaining === 0) {
        const when = rate.resetAt ? new Date(rate.resetAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '稍后';
        throw new GithubError(`GitHub API 限额用完了（${rate.limit}/小时），${when} 恢复`, 403);
      }
      throw new GithubError(typeof message === 'string' && message ? `GitHub 返回 ${response.status}：${message}` : `GitHub 返回 ${response.status}`, response.status);
    }
    return { data: parsed as T, rate };
  }

  /** 用一把候选 Token 认一次身份，给面板的「测试」用。 */
  async testToken(token: string): Promise<{ login: string; name: string; scopes: string | null }> {
    const { data } = await this.request<{ login?: string; name?: string }>('/user', token.trim());
    return {
      login: typeof data?.login === 'string' ? data.login : '',
      name: typeof data?.name === 'string' ? data.name : '',
      scopes: null,
    };
  }

  /**
   * 取一份完整快照。各来源并行，单条失败只记进 notes，不让整轮挂掉：
   * 一次网络抖动不该让「今天什么都没发生」变成沉默的假象。
   */
  async snapshot(now = new Date()): Promise<Snapshot> {
    const notes: string[] = [];
    const [profile, repos, events, extra] = await Promise.all([
      this.profile().catch((error: unknown) => {
        notes.push(`读资料失败：${describe(error)}`);
        return null;
      }),
      this.repos().catch((error: unknown) => {
        notes.push(`读仓库列表失败：${describe(error)}`);
        return [] as RepoInfo[];
      }),
      this.events().catch((error: unknown) => {
        notes.push(`读公开动态失败：${describe(error)}`);
        return [] as Item[];
      }),
      this.feedback(notes),
    ]);
    return {
      at: now.toISOString(),
      username: this.username,
      profile,
      repos,
      activity: events,
      feedback: extra,
      notes: this.hasToken ? notes : [...notes, '未配置 Token：只看得到公开动态与仓库计数；通知、提及和私有仓库需要 Token。'],
      rate: { ...this.rate },
    };
  }

  private async profile(): Promise<GithubProfile> {
    const { data } = await this.request<{ login?: string; name?: string | null; public_repos?: number; followers?: number; html_url?: string }>(
      `/users/${encodeURIComponent(this.username)}`,
    );
    return {
      login: data.login ?? this.username,
      name: data.name ?? '',
      publicRepos: Number(data.public_repos) || 0,
      followers: Number(data.followers) || 0,
      htmlUrl: data.html_url ?? `https://github.com/${this.username}`,
    };
  }

  private async repos(): Promise<RepoInfo[]> {
    const { data } = await this.request<Array<Record<string, unknown>>>(`/users/${encodeURIComponent(this.username)}/repos?sort=pushed&per_page=10&type=owner`);
    if (!Array.isArray(data)) return [];
    return data.map((repo) => ({
      fullName: String(repo.full_name ?? ''),
      stars: Number(repo.stargazers_count) || 0,
      forks: Number(repo.forks_count) || 0,
      openIssues: Number(repo.open_issues_count) || 0,
      pushedAt: String(repo.pushed_at ?? ''),
      htmlUrl: String(repo.html_url ?? ''),
    })).filter((repo) => repo.fullName);
  }

  private async events(): Promise<Item[]> {
    const { data } = await this.request<Array<Record<string, unknown>>>(`/users/${encodeURIComponent(this.username)}/events/public?per_page=50`);
    if (!Array.isArray(data)) return [];
    const out: Item[] = [];
    for (const event of data) {
      const item = describeEvent(event, this.username);
      if (item) out.push(item);
    }
    return out;
  }

  /** 别人给我的反馈：有 Token 读未读通知，没有就退回公开搜索。 */
  private async feedback(notes: string[]): Promise<Item[]> {
    const out: Item[] = [];
    if (this.hasToken) {
      try {
        out.push(...await this.notifications());
      } catch (error) {
        notes.push(`读通知失败：${describe(error)}`);
      }
      return out;
    }
    try {
      out.push(...await this.involved());
    } catch (error) {
      notes.push(`读公开反馈失败：${describe(error)}`);
    }
    return out;
  }

  private async notifications(): Promise<Item[]> {
    const { data } = await this.request<Array<Record<string, unknown>>>('/notifications?all=false&per_page=50');
    if (!Array.isArray(data)) return [];
    const out: Item[] = [];
    for (const note of data) {
      const reason = String(note.reason ?? '');
      if (!ATTENTION_REASONS.has(reason)) continue;
      const subject = (note.subject ?? {}) as Record<string, unknown>;
      const repository = (note.repository ?? {}) as Record<string, unknown>;
      const repo = String(repository.full_name ?? '');
      const title = String(subject.title ?? '');
      const url = htmlUrl(typeof subject.url === 'string' ? subject.url : undefined, repo);
      const updated = String(note.updated_at ?? '');
      out.push({
        id: `ntf:${String(note.id ?? url ?? title)}`,
        kind: 'feedback',
        at: updated || new Date().toISOString(),
        repo,
        actor: '',
        text: `${reasonLabel(reason)}：${repo ? `${repoName(repo)} ` : ''}${title}`,
        url,
      });
    }
    return out;
  }

  private async involved(): Promise<Item[]> {
    const query = encodeURIComponent(`involves:${this.username}`);
    const { data } = await this.request<{ items?: Array<Record<string, unknown>> }>(`/search/issues?q=${query}&sort=updated&order=desc&per_page=20`);
    const items = Array.isArray(data?.items) ? data.items : [];
    return items.map((item) => {
      const repo = String(item.repository_url ?? '').replace('https://api.github.com/repos/', '');
      const number = Number(item.number) || 0;
      const title = String(item.title ?? '');
      const state = String(item.state ?? '');
      const comments = Number(item.comments) || 0;
      const isPr = Boolean(item.pull_request);
      return {
        id: `srch:${String(item.html_url ?? `${repo}#${number}`)}:${String(item.updated_at ?? '')}`,
        kind: 'feedback' as const,
        at: String(item.updated_at ?? ''),
        repo,
        actor: String((item.user as Record<string, unknown> | undefined)?.login ?? ''),
        text: `${isPr ? 'PR' : 'issue'} #${number}「${title}」有更新（${state === 'open' ? '开着' : '已关'}${comments ? `，${comments} 条评论` : ''}）`,
        url: String(item.html_url ?? ''),
      };
    });
  }
}

/** 通知里值得告诉人的理由；订阅更新和 CI 噪音不算反馈。 */
const ATTENTION_REASONS = new Set([
  'mention', 'team_mention', 'comment', 'review_requested', 'assign', 'state_change', 'security_alert', 'invitation', 'approval_requested',
]);

export function reasonLabel(reason: string): string {
  switch (reason) {
    case 'mention': return '有人提到了你';
    case 'team_mention': return '有人提到了你的团队';
    case 'comment': return '有新评论';
    case 'review_requested': return '有人请你 review';
    case 'assign': return '有人把任务指派给你';
    case 'state_change': return '状态变了';
    case 'security_alert': return '安全提醒';
    case 'invitation': return '仓库邀请';
    case 'approval_requested': return '有人请你批准';
    default: return '有新动静';
  }
}

const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** 把一条 GitHub 事件变成一句中文。认不出的事件返回 null（宁可不报，不瞎报）。 */
export function describeEvent(event: Record<string, unknown>, me: string): Item | null {
  const type = String(event.type ?? '');
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const repo = String((event.repo as Record<string, unknown> | undefined)?.name ?? '');
  const actor = String((event.actor as Record<string, unknown> | undefined)?.login ?? '');
  const at = String(event.created_at ?? '');
  const id = `evt:${String(event.id ?? '')}`;
  if (!type || !repo) return null;
  const short = repoName(repo);
  const base = { id, kind: 'activity' as const, at, repo, actor };
  const issue = (payload.issue ?? {}) as Record<string, unknown>;
  const pr = (payload.pull_request ?? {}) as Record<string, unknown>;
  const number = (value: unknown): string => (Number(value) ? `#${Number(value)}` : '');

  switch (type) {
    case 'PushEvent': {
      const commits = Array.isArray(payload.commits) ? payload.commits : [];
      const size = Number(payload.size) || commits.length;
      const branch = shortRef(String(payload.ref ?? ''));
      return { ...base, text: `推送了 ${size || '几'} 个提交到 ${short}${branch ? `（${branch}）` : ''}` };
    }
    case 'PullRequestEvent': {
      const action = String(payload.action ?? '');
      const merged = Boolean(pr.merged);
      const title = String(pr.title ?? '');
      const url = typeof pr.html_url === 'string' ? pr.html_url : undefined;
      const label = `PR ${number(payload.number)}${title ? `「${clip(title, 60)}」` : ''}`;
      const verbs: Record<string, string> = {
        opened: '开了',
        closed: merged ? '合并了' : '关了',
        reopened: '重开了',
        ready_for_review: '把 PR 标成可 review',
        review_requested: '请人 review 了',
      };
      const verb = verbs[action];
      if (!verb) return null;
      return { ...base, text: `${verb} ${label}`, url };
    }
    case 'IssuesEvent': {
      const action = String(payload.action ?? '');
      const verb = action === 'opened' ? '开了' : action === 'closed' ? '关了' : action === 'reopened' ? '重开了' : null;
      if (!verb) return null;
      const title = String(issue.title ?? '');
      return { ...base, text: `${verb} issue ${number(issue.number)}${title ? `「${clip(title, 60)}」` : ''}`, url: typeof issue.html_url === 'string' ? issue.html_url : undefined };
    }
    case 'IssueCommentEvent': {
      if (String(payload.action ?? 'created') !== 'created') return null;
      const comment = (payload.comment ?? {}) as Record<string, unknown>;
      const isPr = Boolean(issue.pull_request);
      const title = String(issue.title ?? '');
      return {
        ...base,
        text: `评论了 ${isPr ? 'PR' : 'issue'} ${number(issue.number)}${title ? `「${clip(title, 50)}」` : ''}`,
        detail: typeof comment.body === 'string' ? clip(comment.body, 120) : undefined,
        url: typeof comment.html_url === 'string' ? comment.html_url : undefined,
      };
    }
    case 'PullRequestReviewEvent': {
      const review = (payload.review ?? {}) as Record<string, unknown>;
      const state = String(review.state ?? '');
      const labels: Record<string, string> = { approved: '通过', changes_requested: '要求修改', commented: '留了评论' };
      const label = labels[state] ?? '留了 review';
      return { ...base, text: `review 了 PR ${number(pr.number)}（${label}）`, url: typeof pr.html_url === 'string' ? pr.html_url : undefined };
    }
    case 'PullRequestReviewCommentEvent': {
      const comment = (payload.comment ?? {}) as Record<string, unknown>;
      return {
        ...base,
        text: `在 PR ${number(pr.number)} 留了 review 评论`,
        detail: typeof comment.body === 'string' ? clip(comment.body, 120) : undefined,
        url: typeof comment.html_url === 'string' ? comment.html_url : undefined,
      };
    }
    case 'ReleaseEvent': {
      const release = (payload.release ?? {}) as Record<string, unknown>;
      const tag = String(release.tag_name ?? '');
      const name = String(release.name ?? '');
      return {
        ...base,
        text: `发布了 ${tag || '新版本'}${name && !name.startsWith(tag) ? `「${clip(name, 40)}」` : ''}`,
        url: typeof release.html_url === 'string' ? release.html_url : undefined,
      };
    }
    case 'CreateEvent': {
      const refType = String(payload.ref_type ?? '');
      const ref = String(payload.ref ?? '');
      if (refType === 'repository') return { ...base, text: `新建了仓库 ${short}` };
      if (refType === 'branch') return { ...base, text: `新建了分支 ${ref}` };
      if (refType === 'tag') return { ...base, text: `打了标签 ${ref}` };
      return null;
    }
    case 'DeleteEvent': {
      const refType = String(payload.ref_type ?? '');
      const ref = String(payload.ref ?? '');
      return refType === 'branch' ? { ...base, text: `删了分支 ${ref}` } : null;
    }
    case 'WatchEvent':
      return { ...base, text: `star 了 ${repo}` };
    case 'ForkEvent': {
      const forkee = (payload.forkee ?? {}) as Record<string, unknown>;
      return { ...base, text: `fork 了 ${repo}${forkee.full_name ? ` 到 ${String(forkee.full_name)}` : ''}` };
    }
    case 'PublicEvent':
      return { ...base, text: `把 ${short} 开源了` };
    case 'MemberEvent': {
      const member = String((payload.member as Record<string, unknown> | undefined)?.login ?? '');
      return member ? { ...base, text: `把 @${member} 加进了 ${short}` } : null;
    }
    case 'CommitCommentEvent': {
      const comment = (payload.comment ?? {}) as Record<string, unknown>;
      return {
        ...base,
        text: `评论了 ${short} 的提交`,
        detail: typeof comment.body === 'string' ? clip(comment.body, 120) : undefined,
        url: typeof comment.html_url === 'string' ? comment.html_url : undefined,
      };
    }
    case 'GollumEvent':
      return { ...base, text: `更新了 ${short} 的 wiki` };
    default:
      return null;
  }
}

export { clip as clipText, repoName, shortRef };
