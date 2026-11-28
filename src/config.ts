/**
 * 「GitHub」World 的配置段与配置页声明。
 *
 * 配置写在 config.json 的 `worlds.github` 下；Token 不在这里——它进部署根的 `.env`
 * （默认变量名 `GITHUB_TOKEN`），只在面板里测试通过后写一次。
 */
import type { ConfigGroup } from 'cortico/core/types.ts';
import type { Language } from 'cortico/core/language.ts';

export const GITHUB_ID = 'github';

/** config.json 的 `worlds.github` 段。 */
export interface GithubConfigSection {
  enabled: boolean;
  /** GitHub 登录名，不带 @。空字符串时尝试从环境变量与 git 配置里找。 */
  username: string;
  /** Token 在部署 `.env` 里的变量名。 */
  tokenSecret: string;
  /** 每隔多少分钟主动看一次。 */
  intervalMinutes: number;
  /** 主动汇报里要不要带自己的动态（提交、PR、issue、release）。 */
  notifyActivity: boolean;
  /** 主动汇报里要不要带别人给的反馈（评论、review、提及、指派）。 */
  notifyFeedback: boolean;
  /** 主动汇报里要不要带星标/fork 的变化。 */
  notifyStars: boolean;
  /** 免打扰开始小时（0–23）；与 quietTo 相等表示不启用。 */
  quietFrom: number;
  /** 免打扰结束小时（0–23，不含）。 */
  quietTo: number;
  /** 每天固定时刻的汇总（本地 "HH:MM"）；空字符串表示关闭。 */
  dailyAt: string;
  /** 单条汇报里每类最多列几条。 */
  maxItems: number;
  /** true：有新东西就叫醒 bot 说；false：随下一批事件送达。 */
  wake: boolean;
  /** 临时停掉主动检查；工具与面板仍可用。 */
  paused: boolean;
  /** 允许把本地文件/项目传到 GitHub（写操作，仍需每次确认）。 */
  allowUpload: boolean;
}

export const GITHUB_DEFAULTS: GithubConfigSection = {
  enabled: false,
  username: '',
  tokenSecret: 'GITHUB_TOKEN',
  intervalMinutes: 15,
  notifyActivity: true,
  notifyFeedback: true,
  notifyStars: true,
  quietFrom: 0,
  quietTo: 0,
  dailyAt: '',
  maxItems: 8,
  wake: true,
  paused: false,
  allowUpload: true,
};

const integer = (value: unknown, fallback: number, min: number, max: number): number => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

const boolean = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);

const text = (value: unknown, fallback: string): string => (typeof value === 'string' ? value.trim() : fallback);

/** 读配置：越界值夹到合法区间，坏值退回默认，绝不因为一段脏配置让 World 起不来。 */
export function readGithubConfig(raw: Partial<GithubConfigSection> | undefined | null): GithubConfigSection {
  const cfg = raw ?? {};
  const daily = text(cfg.dailyAt, '');
  const login = text(cfg.username, '').replace(/^@+/, '');
  return {
    enabled: boolean(cfg.enabled, GITHUB_DEFAULTS.enabled),
    username: login,
    tokenSecret: /^[A-Za-z_][A-Za-z0-9_]*$/.test(text(cfg.tokenSecret, ''))
      ? text(cfg.tokenSecret, '')
      : GITHUB_DEFAULTS.tokenSecret,
    intervalMinutes: integer(cfg.intervalMinutes, GITHUB_DEFAULTS.intervalMinutes, 5, 360),
    notifyActivity: boolean(cfg.notifyActivity, true),
    notifyFeedback: boolean(cfg.notifyFeedback, true),
    notifyStars: boolean(cfg.notifyStars, true),
    quietFrom: integer(cfg.quietFrom, 0, 0, 23),
    quietTo: integer(cfg.quietTo, 0, 0, 23),
    dailyAt: /^([01]?\d|2[0-3]):[0-5]\d$/.test(daily) ? daily.padStart(5, '0') : '',
    maxItems: integer(cfg.maxItems, GITHUB_DEFAULTS.maxItems, 1, 20),
    wake: boolean(cfg.wake, true),
    paused: boolean(cfg.paused, false),
    allowUpload: boolean(cfg.allowUpload, true),
  };
}

const TEXT = {
  zh: {
    title: 'GitHub',
    username: { title: 'GitHub 用户名', description: '不带 @。留空时尝试用环境变量 GITHUB_USER 或 git 的 github.user。' },
    interval: { title: '检查间隔', description: '每隔这么久主动看一次；只在有新的动态或反馈时才汇报。' },
    activity: { title: '汇报我的动态', description: '提交、PR、issue、release、新建仓库这类自己做的事。' },
    feedback: { title: '汇报别人的反馈', description: '评论、review、提及、指派、安全提醒。Token 权限不足时只看得到公开部分。' },
    stars: { title: '汇报星标和 fork', description: '仓库的星标、fork、open issue 数变化。' },
    quietFrom: { title: '免打扰从', description: '本地时间整点；与下一项相同表示不启用。免打扰期间不检查，恢复后补报。' },
    quietTo: { title: '免打扰到', description: '本地时间整点，不含该点。' },
    dailyAt: { title: '每日汇总时刻', description: '本地 HH:MM，例如 09:00；留空关闭。到点把最近 24 小时汇总成一条。' },
    maxItems: { title: '每类最多几条', description: '汇报里动态与反馈各自最多列几条，其余只给数量。' },
    wake: { title: '有新东西就叫醒', description: '关闭时随下一批事件送达，不打断正在进行的对话。' },
    paused: { title: '暂停主动检查', description: '暂停后不再定时查看；工具和面板仍然能用。' },
    upload: { title: '允许上传文件/项目', description: '允许她把本地文件传到 GitHub。每次上传仍会先给计划、等你确认；关掉后上传工具只会拒绝。' },
    tokenSecret: { title: 'Token 变量名', description: 'Token 在部署 .env 里的变量名。一般不用改。' },
    hours: '小时', min: '分钟', items: '条',
  },
  en: {
    title: 'GitHub',
    username: { title: 'GitHub username', description: 'Without @. Leave empty to try GITHUB_USER or git config github.user.' },
    interval: { title: 'Check interval', description: 'How often to look. Only new activity or feedback is reported.' },
    activity: { title: 'Report my activity', description: 'Commits, PRs, issues, releases, repositories you created.' },
    feedback: { title: 'Report feedback', description: 'Comments, reviews, mentions, assignments, security alerts. Public parts only without a token.' },
    stars: { title: 'Report stars and forks', description: 'Changes in stargazers, forks and open issues of your repositories.' },
    quietFrom: { title: 'Quiet hours from', description: 'Local full hour; equal to the next field disables quiet hours. Nothing is checked meanwhile; backlog is reported after.' },
    quietTo: { title: 'Quiet hours to', description: 'Local full hour, exclusive.' },
    dailyAt: { title: 'Daily summary time', description: 'Local HH:MM, e.g. 09:00; empty disables it. A 24-hour digest is sent at that time.' },
    maxItems: { title: 'Items per section', description: 'At most this many lines for activity and for feedback; the rest is only counted.' },
    wake: { title: 'Wake me for new items', description: 'When off, reports ride with the next batch instead of interrupting a conversation.' },
    paused: { title: 'Pause checks', description: 'Timed checks stop; tools and the panel still work.' },
    upload: { title: 'Allow file/project uploads', description: 'Lets her upload local files to GitHub. Every upload still asks first with a plan; turning this off refuses them outright.' },
    tokenSecret: { title: 'Token variable', description: 'Name of the variable in the deployment .env. Usually unchanged.' },
    hours: 'h', min: 'min', items: 'items',
  },
};

export function configGroups(language: Language = 'zh'): ConfigGroup[] {
  const t = TEXT[language === 'zh' || language === 'zh-Hant' ? 'zh' : 'en'];
  const K = `worlds.${GITHUB_ID}`;
  return [{
    id: `world:${GITHUB_ID}`,
    owner: `world:${GITHUB_ID}`,
    schema: {
      type: 'object',
      title: t.title,
      properties: {
        [`${K}.username`]: { type: 'string', ...t.username, 'x-hot': true },
        [`${K}.intervalMinutes`]: { type: 'integer', ...t.interval, minimum: 5, maximum: 360, 'x-suffix': t.min, 'x-hot': true },
        [`${K}.notifyActivity`]: { type: 'boolean', ...t.activity, 'x-hot': true },
        [`${K}.notifyFeedback`]: { type: 'boolean', ...t.feedback, 'x-hot': true },
        [`${K}.notifyStars`]: { type: 'boolean', ...t.stars, 'x-hot': true },
        [`${K}.quietFrom`]: { type: 'integer', ...t.quietFrom, minimum: 0, maximum: 23, 'x-suffix': t.hours, 'x-hot': true },
        [`${K}.quietTo`]: { type: 'integer', ...t.quietTo, minimum: 0, maximum: 23, 'x-suffix': t.hours, 'x-hot': true },
        [`${K}.dailyAt`]: { type: 'string', ...t.dailyAt, 'x-hot': true },
        [`${K}.maxItems`]: { type: 'integer', ...t.maxItems, minimum: 1, maximum: 20, 'x-suffix': t.items, 'x-hot': true },
        [`${K}.wake`]: { type: 'boolean', ...t.wake, 'x-hot': true },
        [`${K}.paused`]: { type: 'boolean', ...t.paused, 'x-hot': true },
        [`${K}.allowUpload`]: { type: 'boolean', ...t.upload, 'x-hot': true },
        [`${K}.tokenSecret`]: { type: 'string', ...t.tokenSecret, 'x-hot': true },
      },
    },
  }];
}
