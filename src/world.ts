/**
 * 「GitHub」World：让桌宠看得见你在 GitHub 上做了什么、别人对你做了什么。
 *
 * 只读：用 GitHub REST 读公开动态、自己的仓库，以及（配了 Token 时）未读通知；
 * 不写评论、不点 star、不改任何东西。看到的事整理成一条 `github.report` 事件交给
 * 主 session，由桌宠用自己的口吻转述——World 不直接对用户说话。
 *
 * 为什么放在 World 层：Cortico 的 Core 只有一个常驻 session，World 正好能定时干活、
 * 推事件、给工具、挂面板，又不用改 Persona。
 */
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ToolDef, World, WorldHost, WorldWebUiDecl } from 'cortico/core/types.ts';
import type { Language } from 'cortico/core/language.ts';
import {
  GITHUB_ID, configGroups, readGithubConfig, type GithubConfigSection,
} from './config.ts';
import { GithubApi, type Item, type Snapshot } from './github.ts';
import {
  clock, dailyDue, inQuietHours, relative, renderBaseline, renderError, renderReport, renderStatus, windowLabel,
} from './digest.ts';
import { diffSnapshot, emptyState, loadState, saveState, statOf, type GithubState } from './state.ts';
import {
  inspectRepo, planUpload, renderPlan, renderResult, scanPath, uploadToGithub, UploadError,
} from './upload.ts';

export const GITHUB_REPORT = 'github.report';
export const GITHUB_ERROR = 'github.error';

const ENV_PROMPT_FILE = fileURLToPath(new URL('./ENV_PROMPT.md', import.meta.url));
/** 后台轮询的心跳；真正的间隔由配置决定。 */
const TICK_MS = 30_000;
/** 工具与面板复用同一份快照的时间。 */
const CACHE_MS = 60_000;
/** 单条事件正文的上限：够说清楚，又不至于把上下文塞满。 */
const REPORT_MAX = 6_000;

/** 交给模型的工具声明；describe.json 与运行时共用这一份。 */
export const GITHUB_TOOL_SPECS: ReadonlyArray<Omit<ToolDef, 'handler'>> = [
  {
    name: 'github_brief',
    description:
      '看一眼对方的 GitHub：最近自己做了什么（提交、PR、issue、release、新建仓库），'
      + '以及别人给了什么反馈（评论、review、提及、指派、星标、fork）。'
      + '对方问「我 GitHub 最近怎么样」「有人回我吗」「我那个 PR 呢」时用它。'
      + 'hours 是回看多少小时，默认 24，最多 720。不要凭记忆编数字，以回执为准。',
    tags: ['read'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hours: { type: 'integer', description: '回看多少小时，默认 24。', minimum: 1, maximum: 720 },
      },
    },
  },
  {
    name: 'github_check',
    description:
      '立刻检查一次有没有新的 GitHub 动态或反馈，马上把结果给你。'
      + '对方问「现在有新的吗」时用；有新东西就用自己的话告诉对方，没有就直说没有。'
      + '这个工具不会另外再推一条汇报。',
    tags: ['read', 'snapshot'],
    parameters: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'github_watch',
    description:
      '看 GitHub 监视的状态，或者暂停/继续后台检查。'
      + '对方说「先别盯着了」「继续看我的 GitHub」时用 pause / resume；'
      + '问「你现在在看我的 GitHub 吗」时用 status。暂停只停定时检查，别的工具照常能用。',
    tags: ['write'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['status', 'pause', 'resume'], description: '要做什么。' },
      },
      required: ['action'],
    },
  },
  {
    name: 'github_upload',
    description:
      '把本机的一个文件或整个项目目录传到对方的 GitHub。这是写操作，必须分两步：'
      + '先不带 confirm 调一次，把返回的计划原样告诉对方——多少文件、多大、传到哪个仓库、公开还是私有、会覆盖什么、跳过了什么——等对方明确同意；'
      + '对方同意后再带 confirm=true 调一次。不要自己替对方决定，也不要跳过计划。'
      + '默认传到仓库根、默认私有；要公开必须对方明说。'
      + '路径可以是绝对路径，也可以是 mem: 开头的 workspace 相对路径。'
      + '.env、密钥这类文件会被工具直接跳过，不要绕过。',
    tags: ['write', 'act'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', description: '本机文件或目录；支持 mem: 开头的 workspace 路径。' },
        repo: { type: 'string', description: 'owner/name；只写 name 时传到对方名下。' },
        target: { type: 'string', description: '仓库里的目录前缀；省略就是仓库根。' },
        branch: { type: 'string', description: '分支，默认 main。' },
        message: { type: 'string', description: '提交说明；省略时用「上传 <名字>」。' },
        visibility: { type: 'string', enum: ['private', 'public'], description: '新建仓库时用；默认 private。已有仓库忽略。' },
        confirm: { type: 'boolean', description: '必须为 true 才真的上传；第一次调用不要带。' },
      },
      required: ['path', 'repo'],
    },
  },
];

export const GITHUB_EVENTS = [
  {
    type: GITHUB_REPORT,
    description: {
      zh: 'GitHub 上有新的动态或反馈（也可能是每日汇总、刚开始监视）：带一份整理好的短报，让桌宠用自己的口吻转述。',
      en: 'New GitHub activity or feedback (or a daily digest / a just-started notice): a short brief for the pet to relay in its own voice.',
    },
    trigger: 'flush' as const,
  },
  {
    type: GITHUB_ERROR,
    description: {
      zh: 'GitHub 这轮没看成（网络、Token、限额）：带原因，让桌宠决定怎么说明。',
      en: 'A GitHub check failed (network, token, rate limit): the reason, for the pet to explain.',
    },
    trigger: 'flush' as const,
  },
];

export interface GithubWorldOptions {
  /** worlds.github 的活引用。 */
  cfg: GithubConfigSection;
  botDir: string;
  dataDir: string;
  timezone: string;
  botName: string;
  secret(name: string): string;
  storeSecret(name: string, value: string): void;
  persist(patch: Partial<GithubConfigSection>): void;
}

const nowIso = (date = new Date()): string => {
  const pad = (n: number) => String(n).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, '0')}`
    + `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
};

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n（后略）` : text);

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

interface PanelItem {
  at: string;
  when: string;
  text: string;
  detail?: string;
  url?: string;
  repo: string;
}

export class GithubWorld implements World {
  readonly id = GITHUB_ID;
  private readonly rawCfg: GithubConfigSection;
  private readonly botDir: string;
  private readonly dataDir: string;
  private readonly timezone: string;
  private readonly botName: string;
  private readonly secretOf: (name: string) => string;
  private readonly storeSecret: (name: string, value: string) => void;
  private readonly persistCfg: (patch: Partial<GithubConfigSection>) => void;
  private readonly stateFile: string;

  private host: WorldHost | null = null;
  private state: GithubState;
  private cache: { at: number; snapshot: Snapshot } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private nextDue = 0;
  private inFlight: Promise<{ text: string; fresh: number; error: string | null }> | null = null;
  private pending: string[] = [];
  private lastErrorNotified = '';
  private ready = false;
  private detected = '';
  private detectedAt = 0;
  private generation = 0;

  constructor(opts: GithubWorldOptions) {
    this.rawCfg = opts.cfg;
    this.botDir = opts.botDir;
    this.dataDir = opts.dataDir;
    this.timezone = opts.timezone || 'Asia/Shanghai';
    this.botName = opts.botName || 'Coopanion';
    this.secretOf = opts.secret;
    this.storeSecret = opts.storeSecret;
    this.persistCfg = opts.persist;
    this.stateFile = join(opts.dataDir, 'github', 'state.json');
    this.state = loadState(this.stateFile) ?? emptyState();
  }

  private get config(): GithubConfigSection {
    return readGithubConfig(this.rawCfg);
  }

  // ── World 契约 ──────────────────────────────────────────────────────────

  envPromptVars(): Record<string, string> {
    try {
      return { 'github.status': this.statusText() };
    } catch (error) {
      this.host?.log.warn('GitHub：读取状态失败', { error: errorText(error) });
      return { 'github.status': 'GitHub 监视状态暂时读不出来。' };
    }
  }

  tools(): ToolDef[] {
    const [brief, check, watch, upload] = GITHUB_TOOL_SPECS;
    const guard = (name: string, fn: (args: Record<string, unknown>) => Promise<string> | string): ToolDef['handler'] =>
      async (args) => {
        try {
          return await fn(args);
        } catch (error) {
          const detail = errorText(error);
          this.host?.log.error(`GitHub：工具 ${name} 出错`, { error: detail });
          return { text: `GitHub ${name} 出错：${detail}`, failed: true };
        }
      };
    return [
      { ...brief, handler: guard('github_brief', (args) => this.toolBrief(args)) },
      { ...check, handler: guard('github_check', () => this.toolCheck()) },
      { ...watch, handler: guard('github_watch', (args) => this.toolWatch(args)) },
      { ...upload, handler: guard('github_upload', (args) => this.toolUpload(args)) },
    ];
  }

  webUi(language: Language = 'zh'): WorldWebUiDecl {
    const zh = language === 'zh' || language === 'zh-Hant';
    const cfg = this.config;
    const lamp = this.lampState();
    return {
      label: 'GitHub',
      lamps: [{ label: 'GitHub', state: lamp.state, hint: lamp.hint }],
      badges: [
        { label: zh ? '间隔' : 'every', value: `${cfg.intervalMinutes}m` },
        { label: zh ? '已报' : 'reports', value: this.state.reports },
      ],
      config: configGroups(language),
      panels: [
        {
          id: 'live',
          title: zh ? 'GitHub · 监视' : 'GitHub · watch',
          description: zh
            ? '最近一次看到的动态和反馈、API 余量，以及配置 Token（只读，不会替你发任何东西）。'
            : 'The latest activity and feedback, API headroom, and the token (read-only; nothing is ever posted).',
          getMethods: ['state'],
        },
      ],
      invoke: async (panel, method, args) => {
        if (panel !== 'live') throw new Error(zh ? `未知面板：${panel}` : `Unknown panel: ${panel}`);
        const arg = (index: number): string => (typeof args?.[index] === 'string' ? String(args[index]) : '');
        switch (method) {
          case 'state': return this.panelView();
          case 'check': return this.panelCheck();
          case 'testToken': return this.panelTestToken(arg(0));
          case 'saveToken': return this.panelSaveToken(arg(0));
          case 'pause': return this.panelPause(true);
          case 'resume': return this.panelPause(false);
          default: throw new Error(zh ? `未知方法：${method}` : `Unknown method: ${method}`);
        }
      },
      promptDocs: [
        {
          key: 'worlds.github.envPrompt',
          title: zh ? 'GitHub · 环境提示词' : 'GitHub · environment prompt',
          description: zh
            ? '告诉她什么时候该看一眼 GitHub、汇报来了怎么转述、什么不要编。'
            : 'When to look at GitHub, how to relay a report, and what not to invent.',
          path: ENV_PROMPT_FILE,
          role: 'envPrompt',
          vars: [
            {
              name: 'github.status',
              description: zh ? '此刻的监视状态：用户名、间隔、上次检查、Token 与 API 余量。' : 'The watch right now: username, interval, last check, token and API headroom.',
            },
          ],
        },
      ],
    };
  }

  async start(host: WorldHost): Promise<void> {
    this.host = host;
    const generation = ++this.generation;
    this.ready = false;
    this.pending = [];
    this.lastErrorNotified = '';
    try {
      host.log.info('GitHub：World 启动', { state: this.stateFile });
    } catch {
      /* 日志失败不影响启动 */
    }
    this.nextDue = Date.now();
    this.ready = true;
    // 第一次检查稍等一下：让 core 把前缀和会话装好，别在启动瞬间往里推东西。
    this.first = setTimeout(() => {
      if (generation !== this.generation) return;
      void this.tick(true);
    }, 2_500);
    this.first.unref?.();
    this.timer = setInterval(() => {
      if (generation !== this.generation) return;
      void this.tick(false);
    }, TICK_MS);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.generation++;
    this.ready = false;
    if (this.timer) clearInterval(this.timer);
    if (this.first) clearTimeout(this.first);
    this.timer = null;
    this.first = null;
    try {
      this.state.lastCheckAt = this.state.lastCheckAt ?? null;
      saveState(this.stateFile, this.state);
    } catch (error) {
      this.host?.log.warn('GitHub：停止时存档失败', { error: errorText(error) });
    }
    try {
      this.host?.log.info('GitHub：World 停止');
    } catch {
      /* ignore */
    }
    this.host = null;
  }

  // ── 账号与 Token ────────────────────────────────────────────────────────

  /** 优先级：配置 > 环境变量 > git 配置 > 本机仓库 remote。结果缓存十分钟。 */
  private username(): string {
    const cfg = this.config;
    if (cfg.username) return cfg.username;
    if (this.detected && Date.now() - this.detectedAt < 600_000) return this.detected;
    this.detected = this.detectUsername();
    this.detectedAt = Date.now();
    if (this.detected) this.host?.log.info('GitHub：从本机猜到的用户名', { username: this.detected });
    return this.detected;
  }

  private detectUsername(): string {
    for (const name of ['GITHUB_USER', 'GH_USER']) {
      const value = process.env[name]?.trim().replace(/^@+/, '');
      if (value && /^[A-Za-z0-9-]{1,39}$/.test(value)) return value;
    }
    try {
      const out = execFileSync('git', ['config', '--global', '--get', 'github.user'], { encoding: 'utf8', timeout: 1500, windowsHide: true });
      const value = out.trim().replace(/^@+/, '');
      if (value && /^[A-Za-z0-9-]{1,39}$/.test(value)) return value;
    } catch {
      /* 没有 git 或没配，继续猜 */
    }
    for (const file of [join(this.botDir, 'workspace', '.git', 'config')]) {
      try {
        if (!existsSync(file)) continue;
        const text = readFileSync(file, 'utf8');
        const match = /github\.com[:/]([A-Za-z0-9-]+)\//.exec(text);
        if (match && !/^(Pal-AI-Lab|deepseek-ai)$/i.test(match[1])) return match[1];
      } catch {
        /* 读不了就算了 */
      }
    }
    return '';
  }

  private tokenName(): string {
    return this.config.tokenSecret || 'GITHUB_TOKEN';
  }

  private token(): string {
    const name = this.tokenName();
    let value = '';
    try {
      value = this.secretOf(name)?.trim() ?? '';
    } catch {
      value = '';
    }
    if (!value) value = (process.env[name] ?? '').trim();
    if (!value) value = (process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? '').trim();
    return value;
  }

  private api(username = this.username()): GithubApi {
    return new GithubApi({ username, token: this.token(), timeoutMs: 15_000 });
  }

  private get configured(): boolean {
    return this.username().length > 0;
  }

  // ── 定时检查 ────────────────────────────────────────────────────────────

  private async tick(first: boolean): Promise<void> {
    if (!this.ready || !this.host) return;
    const cfg = this.config;
    if (cfg.paused) return;
    if (!this.configured) return;
    const now = Date.now();
    if (!first && now < this.nextDue) return;
    if (inQuietHours(clock(this.timezone).hour(nowIso()), cfg.quietFrom, cfg.quietTo)) {
      // 免打扰期间不查：既不吵人，也省 API 次数。恢复后的第一次检查会把积压一起报。
      this.nextDue = now + 5 * 60_000;
      return;
    }
    this.nextDue = now + cfg.intervalMinutes * 60_000;
    await this.check({ push: true }).catch((error: unknown) => {
      this.host?.log.warn('GitHub：定时检查失败', { error: errorText(error) });
    });
  }

  private async check(opts: { push: boolean; force?: boolean }): Promise<{ text: string; fresh: number; error: string | null }> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.runCheck(opts).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async runCheck(opts: { push: boolean; force?: boolean }): Promise<{ text: string; fresh: number; error: string | null }> {
    const username = this.username();
    if (!username) {
      return { text: '还没设置 GitHub 用户名。在 GitHub 页签填上，或设环境变量 GITHUB_USER。', fresh: 0, error: null };
    }
    const now = new Date();
    const cfg = this.config;
    const wasBaselined = this.state.baselined && this.state.username === username;
    if (this.state.username && this.state.username !== username) {
      this.host?.log.info('GitHub：用户名变了，重新开始记', { from: this.state.username, to: username });
      this.state = emptyState(username);
      this.cache = null;
    }

    let snapshot: Snapshot;
    try {
      snapshot = this.cache && !opts.force && Date.now() - this.cache.at < CACHE_MS
        ? this.cache.snapshot
        : await this.api(username).snapshot(now);
      this.cache = { at: Date.now(), snapshot };
    } catch (error) {
      const message = errorText(error);
      this.state.lastError = message;
      this.state.lastCheckAt = nowIso(now);
      this.save();
      if (opts.push && this.lastErrorNotified !== message) {
        this.lastErrorNotified = message;
        await this.push(GITHUB_ERROR, renderError(message), { kind: 'error', error: message }, cfg.wake);
      }
      return { text: renderError(message), fresh: 0, error: message };
    }

    const wasFirst = !wasBaselined;
    const diff = diffSnapshot(this.state, snapshot);
    this.state = diff.next;
    this.state.lastError = null;
    this.state.username = username;

    // Token 坏了不该装没事：说一次，等它自己好了就不再提。
    const authNote = snapshot.notes.find((note) => /Token 无效|Token 已过期|401/.test(note));
    if (authNote) {
      if (opts.push && this.lastErrorNotified !== authNote) {
        this.lastErrorNotified = authNote;
        await this.push(GITHUB_ERROR, renderError(authNote), { kind: 'error', error: authNote }, cfg.wake);
      }
    } else {
      this.lastErrorNotified = '';
    }

    if (wasFirst) {
      const text = renderBaseline(snapshot, this.timezone);
      this.state.reports += 1;
      this.state.lastReportAt = nowIso(now);
      this.save();
      if (opts.push) await this.push(GITHUB_REPORT, clip(this.compose(text, snapshot), REPORT_MAX), { kind: 'baseline', ...this.metaOf(snapshot) }, cfg.wake);
      return { text, fresh: 0, error: null };
    }

    const c = clock(this.timezone, now);
    const daily = cfg.dailyAt && dailyDue(c.minutes(nowIso(now)), cfg.dailyAt, this.state.lastDaily, c.date(nowIso(now)));

    let activity = cfg.notifyActivity ? diff.activity : [];
    let feedback = [...diff.feedback];
    if (!cfg.notifyStars) feedback = feedback.filter((item) => !/^(stars|forks):/.test(item.id));

    let text: string;
    let kind: string;
    if (daily) {
      // 到点的汇总看最近 24 小时的全量，而不是只看这一轮差出来的几条。
      const since = new Date(now.getTime() - 24 * 60 * 60_000).toISOString();
      const recent = (items: Item[]): Item[] => items.filter((item) => item.at >= since);
      activity = cfg.notifyActivity ? recent(snapshot.activity) : [];
      feedback = cfg.notifyFeedback ? recent(snapshot.feedback) : [];
      if (cfg.notifyStars) {
        // 星标/fork 变化只存在于两轮之差里，全量快照里没有，补进来。
        feedback = [...feedback, ...diff.feedback.filter((item) => /^(stars|forks):/.test(item.id))];
      } else {
        feedback = feedback.filter((item) => !/^(stars|forks):/.test(item.id));
      }
      this.state.lastDaily = c.date(nowIso(now));
      kind = 'daily';
      text = renderReport({
        username, at: nowIso(now), since: null, activity, feedback, maxItems: cfg.maxItems,
        notes: snapshot.notes, timezone: this.timezone, label: '每日汇总', hours: 24,
      });
    } else {
      if (!activity.length && !feedback.length) {
        this.save();
        this.host?.log.debug('GitHub：这轮没有新东西', { activity: snapshot.activity.length, feedback: snapshot.feedback.length });
        return { text: '', fresh: 0, error: null };
      }
      kind = 'new';
      // 标题分「反馈」和「动态」：反馈是别人给的，值得开口；动态是他自己做的，可以一句带过。
      const label = feedback.length && activity.length ? '反馈+动态' : feedback.length ? '反馈' : '动态';
      text = renderReport({
        username, at: nowIso(now), since: this.state.lastReportAt, activity, feedback, maxItems: cfg.maxItems,
        notes: snapshot.notes, timezone: this.timezone, label,
      });
    }

    const full = clip(this.compose(text, snapshot), REPORT_MAX);
    const fresh = activity.length + feedback.length;
    this.state.reports += 1;
    this.state.lastReportAt = nowIso(now);
    this.save();
    if (opts.push) {
      const delivered = await this.push(GITHUB_REPORT, full, { kind, fresh, ...this.metaOf(snapshot) }, cfg.wake);
      if (!delivered) this.host?.log.warn('GitHub：这轮汇报没送出去，等下一轮一起送');
    }
    return { text: full, fresh, error: null };
  }

  /** 之前没送出去的汇报，接在这一条前面；最多留三段。 */
  private compose(text: string, _snapshot: Snapshot): string {
    if (!this.pending.length) return text;
    const earlier = this.pending.join('\n\n');
    this.pending = [];
    return `${earlier}\n\n${text}`;
  }

  private metaOf(snapshot: Snapshot): Record<string, unknown> {
    return {
      username: snapshot.username,
      repos: snapshot.repos.length,
      activity: snapshot.activity.length,
      feedback: snapshot.feedback.length,
      rate: snapshot.rate,
    };
  }

  private async push(type: string, text: string, meta: Record<string, unknown>, wake: boolean): Promise<boolean> {
    const host = this.host;
    if (!host) return false;
    try {
      await host.pushEvent({
        type,
        source: GITHUB_ID,
        senderKey: 'github',
        ts: nowIso(),
        text,
        meta,
      }, { trigger: wake ? 'flush' : 'debounce' });
      return true;
    } catch (error) {
      this.host?.log.warn('GitHub：事件没推出去', { error: errorText(error) });
      this.pending = [...this.pending.slice(-2), text];
      return false;
    }
  }

  private save(): void {
    try {
      saveState(this.stateFile, this.state);
    } catch (error) {
      this.host?.log.warn('GitHub：状态没写出去', { error: errorText(error) });
    }
  }

  // ── 工具 ────────────────────────────────────────────────────────────────

  private async toolBrief(args: Record<string, unknown>): Promise<string> {
    const raw = Number(args.hours);
    const hours = Number.isFinite(raw) && raw > 0 ? Math.min(720, Math.max(1, Math.round(raw))) : 24;
    if (!this.configured) return '还没设置 GitHub 用户名。告诉对方在「GitHub」页签填一下，或设环境变量 GITHUB_USER。';
    const snapshot = await this.freshSnapshot();
    const since = new Date(Date.now() - hours * 60 * 60_000).toISOString();
    const cfg = this.config;
    const activity = snapshot.activity.filter((item) => item.at >= since).slice(0, cfg.maxItems);
    const feedback = snapshot.feedback.filter((item) => item.at >= since).slice(0, cfg.maxItems);
    // 简报说出口的东西也算报过，免得几分钟后又主动重说一遍。
    const seen = new Set(this.state.seen);
    for (const item of [...snapshot.activity, ...snapshot.feedback]) if (item.at >= since) seen.add(item.id);
    this.state.seen = [...seen].slice(-600);
    this.state.lastCheckAt = snapshot.at;
    this.save();
    if (!activity.length && !feedback.length) {
      return `${windowLabel(hours)}里没有新的 GitHub 动态或反馈。\n${this.shortStatus()}`;
    }
    return renderReport({
      username: snapshot.username, at: nowIso(), since: null, activity, feedback,
      maxItems: cfg.maxItems, notes: snapshot.notes, timezone: this.timezone, label: '简报', hours,
    });
  }

  private async toolCheck(): Promise<string> {
    if (!this.configured) return '还没设置 GitHub 用户名。告诉对方在「GitHub」页签填一下。';
    const result = await this.check({ push: false, force: true });
    if (result.error) return result.text;
    if (!result.text) return '刚看过，没有新的动态或反馈。';
    return result.text;
  }

  private toolWatch(args: Record<string, unknown>): string {
    const action = typeof args.action === 'string' ? args.action : 'status';
    if (action === 'pause') {
      this.persistCfg({ paused: true });
      return '已暂停定时检查。工具和面板还能用；说一声 resume 就恢复。';
    }
    if (action === 'resume') {
      this.persistCfg({ paused: false });
      this.nextDue = Date.now();
      return '已恢复定时检查，接下来有新的动态或反馈会汇报。';
    }
    return this.statusText();
  }

  /**
   * 上传：不带 confirm 只给计划，带 confirm 才写。
   * 计划与执行各扫一次路径——中间文件变了，按新的算，而不是按旧计划写。
   */
  private async toolUpload(args: Record<string, unknown>): Promise<string> {
    const cfg = this.config;
    if (!cfg.allowUpload) return '上传已经关掉了：把 GitHub 页签里的「允许上传文件/项目」打开再试。';
    if (!this.token()) {
      return '上传需要 Token，而且要有写权限（classic 的 repo；fine-grained 的 Contents 读写，建新仓库还要 Administration 写）。在 GitHub 页签存一个再回来。';
    }
    const pathArg = typeof args.path === 'string' ? args.path.trim() : '';
    if (!pathArg) return 'github_upload 需要 path：要传的文件或目录。';
    const repoArg = typeof args.repo === 'string' ? args.repo.trim() : '';
    if (!repoArg) return 'github_upload 需要 repo：owner/name，或只写仓库名。';
    const parsed = this.parseRepo(repoArg);
    if ('error' in parsed) return parsed.error;
    const branch = this.normalizeBranch(args.branch);
    if ('error' in branch) return branch.error;
    const target = this.normalizeTarget(args.target);
    if ('error' in target) return target.error;

    let scan;
    try {
      scan = scanPath(this.resolveLocal(pathArg));
    } catch (error) {
      if (error instanceof UploadError) return error.message;
      throw error;
    }
    const visibility: 'private' | 'public' = args.visibility === 'public' ? 'public' : 'private';
    const message = typeof args.message === 'string' && args.message.trim()
      ? args.message.trim().slice(0, 200)
      : `上传 ${basename(scan.root)}`;
    const api = this.api();
    const state = await inspectRepo(api, parsed.owner, parsed.repo, branch.value);
    if (args.confirm !== true) {
      return renderPlan(planUpload(scan, state, {
        target: target.value, owner: parsed.owner, repo: parsed.repo, branch: branch.value, visibility,
      }));
    }
    this.host?.log.info('GitHub：开始上传', {
      repo: `${parsed.owner}/${parsed.repo}`, files: scan.files.length, bytes: scan.bytes, branch: branch.value,
    });
    try {
      const result = await uploadToGithub(api, scan, {
        owner: parsed.owner,
        repo: parsed.repo,
        branch: branch.value,
        message,
        visibility,
        target: target.value,
        authorName: this.botName,
        authorEmail: `${parsed.owner}@users.noreply.github.com`,
      });
      this.host?.log.info('GitHub：上传完成', {
        repo: `${parsed.owner}/${parsed.repo}`, files: result.uploaded, bytes: result.bytes, branch: result.branch,
      });
      return renderResult(result, target.value);
    } catch (error) {
      if (error instanceof UploadError) return `[GitHub 上传失败] ${error.message}`;
      throw error;
    }
  }

  /** `mem:` → bot 的 workspace；`~` → 主目录；其余按路径。 */
  private resolveLocal(input: string): string {
    const value = input.trim();
    if (value.startsWith('mem:')) {
      const rel = value.slice(4).replace(/^[/\\]+/, '');
      return join(this.botDir, 'workspace', ...rel.split(/[/\\]/).filter(Boolean));
    }
    if (value === '~' || value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2));
    return value;
  }

  private parseRepo(raw: string): { owner: string; repo: string } | { error: string } {
    const value = raw.replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
    const parts = value.split('/').filter(Boolean);
    if (!parts.length || parts.length > 2) return { error: 'repo 写成 owner/name，或者只写仓库名。' };
    const owner = parts.length === 2 ? parts[0] : this.username();
    const repo = parts.length === 2 ? parts[1] : parts[0];
    if (!owner) return { error: '还不知道你的 GitHub 用户名，repo 请写成 owner/name。' };
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) return { error: `owner「${owner}」不像 GitHub 用户名。` };
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(repo)) return { error: `仓库名「${repo}」不合法。` };
    return { owner, repo };
  }

  private normalizeBranch(value: unknown): { value: string } | { error: string } {
    const branch = typeof value === 'string' && value.trim() ? value.trim() : 'main';
    if (branch.length > 100 || !/^[A-Za-z0-9._/-]+$/.test(branch) || branch.includes('..') || branch.startsWith('/') || branch.endsWith('/')) {
      return { error: `分支名「${branch}」不合法。` };
    }
    return { value: branch };
  }

  private normalizeTarget(value: unknown): { value: string } | { error: string } {
    const raw = typeof value === 'string' ? value.trim().replace(/^\/+|\/+$/g, '') : '';
    if (!raw) return { value: '' };
    if (!/^[A-Za-z0-9._/-]+$/.test(raw) || raw.split('/').some((seg) => seg === '.' || seg === '..' || seg === '')) {
      return { error: `target「${raw}」不合法：只能是有字母数字和 . _ - 的相对目录。` };
    }
    return { value: raw };
  }

  private async freshSnapshot(): Promise<Snapshot> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.snapshot;
    const snapshot = await this.api().snapshot();
    this.cache = { at: Date.now(), snapshot };
    return snapshot;
  }

  // ── 状态与面板 ──────────────────────────────────────────────────────────

  private lampState(): { state: 'online' | 'loading' | 'error' | 'offline'; hint: string } {
    if (!this.configured) return { state: 'offline', hint: '还没设置 GitHub 用户名' };
    const cfg = this.config;
    if (cfg.paused) return { state: 'offline', hint: '主动检查已暂停' };
    if (this.state.lastError) return { state: 'error', hint: this.state.lastError };
    if (!this.state.lastCheckAt) return { state: 'loading', hint: '还没检查过' };
    return { state: 'online', hint: `上次检查 ${relative(this.state.lastCheckAt)}` };
  }

  private statusText(): string {
    const cfg = this.config;
    return renderStatus({
      username: this.username(),
      configured: this.configured,
      paused: cfg.paused,
      intervalMinutes: cfg.intervalMinutes,
      timezone: this.timezone,
      lastCheckAt: this.state.lastCheckAt,
      lastReportAt: this.state.lastReportAt,
      reports: this.state.reports,
      rate: this.cache ? { limit: this.cache.snapshot.rate.limit, remaining: this.cache.snapshot.rate.remaining } : null,
      token: this.token().length > 0,
      repos: this.cache?.snapshot.repos ?? [],
      error: this.state.lastError,
    });
  }

  /** 给环境提示词的一行版：完整状态太长。 */
  private shortStatus(): string {
    if (!this.configured) return 'GitHub 监视还没开始：缺用户名。';
    const cfg = this.config;
    return `GitHub @${this.username()}：${cfg.paused ? '已暂停' : `每 ${cfg.intervalMinutes} 分钟看一眼`}，上次检查 ${relative(this.state.lastCheckAt)}，已汇报 ${this.state.reports} 次，Token ${this.token() ? '已配置' : '未配置'}。`;
  }

  private panelView(): Record<string, unknown> {
    const cfg = this.config;
    const snapshot = this.cache?.snapshot ?? null;
    const c = clock(this.timezone);
    const item = (entry: Item): PanelItem => ({
      at: entry.at,
      when: c.format(entry.at),
      text: entry.text,
      ...(entry.detail ? { detail: entry.detail } : {}),
      ...(entry.url ? { url: entry.url } : {}),
      repo: entry.repo,
    });
    const items = snapshot ? [...snapshot.activity, ...snapshot.feedback]
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .slice(0, 30)
      .map(item) : [];
    return {
      username: this.username(),
      configured: this.configured,
      paused: cfg.paused,
      intervalMinutes: cfg.intervalMinutes,
      dailyAt: cfg.dailyAt,
      quiet: { from: cfg.quietFrom, to: cfg.quietTo },
      token: { configured: this.token().length > 0, name: this.tokenName() },
      lastCheckAt: this.state.lastCheckAt,
      lastCheckLabel: relative(this.state.lastCheckAt),
      lastReportAt: this.state.lastReportAt,
      reports: this.state.reports,
      rate: snapshot ? snapshot.rate : null,
      stats: snapshot ? statOf(snapshot.repos) : null,
      repos: snapshot ? snapshot.repos.map((repo) => ({ name: repo.fullName, stars: repo.stars, forks: repo.forks, openIssues: repo.openIssues, url: repo.htmlUrl })) : [],
      items,
      notes: snapshot ? snapshot.notes : [],
      error: this.state.lastError,
      profileUrl: this.username() ? `https://github.com/${this.username()}` : '',
    };
  }

  private async panelCheck(): Promise<Record<string, unknown>> {
    const result = await this.check({ push: false, force: true });
    return { ...this.panelView(), message: result.text || '没有新的动态或反馈。', error: result.error };
  }

  private async panelTestToken(token: string): Promise<Record<string, unknown>> {
    const value = token.trim();
    if (!value) throw new Error('先粘贴 Token');
    if (/\s/.test(value)) throw new Error('Token 里不能有空白');
    const api = new GithubApi({ username: this.username() || 'x', token: value });
    const me = await api.testToken(value);
    return { ok: true, login: me.login, name: me.name };
  }

  private async panelSaveToken(token: string): Promise<Record<string, unknown>> {
    const value = token.trim();
    if (!value) throw new Error('先粘贴 Token');
    if (/\s/.test(value)) throw new Error('Token 里不能有空白');
    // 先认一次，认不出就不写进 .env：坏 Token 比没有 Token 更难查。
    const api = new GithubApi({ username: this.username() || 'x', token: value });
    const me = await api.testToken(value);
    if (!me.login) throw new Error('Token 认不出身份，没保存');
    this.storeSecret(this.tokenName(), value);
    this.cache = null;
    this.nextDue = Date.now();
    this.host?.log.info('GitHub：Token 已保存', { login: me.login, name: this.tokenName() });
    return { ...this.panelView(), message: `Token 属于 @${me.login}，已保存；下一轮就能读通知了。` };
  }

  private panelPause(paused: boolean): Record<string, unknown> {
    this.persistCfg({ paused });
    if (!paused) this.nextDue = Date.now();
    return this.panelView();
  }
}
