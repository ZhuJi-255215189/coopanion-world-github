import { describeTools, type WorldDefinition } from 'cortico/world.ts';
import { GITHUB_DEFAULTS, GITHUB_ID, type GithubConfigSection } from './config.ts';
import { GithubWorld, GITHUB_EVENTS, GITHUB_TOOL_SPECS } from './world.ts';

/**
 * 「GitHub」World 的定义。
 *
 * 只做一件事：把「替我看着 GitHub」放进 World 层。Core 仍是那个接收事件的主 session，
 * Persona 与 Memory 一行都不用改。
 */
export const GITHUB: WorldDefinition<GithubConfigSection> = {
  id: GITHUB_ID,
  label: 'GitHub',
  defaults: () => ({ ...GITHUB_DEFAULTS }),
  create: (ctx) => new GithubWorld({
    cfg: ctx.cfg,
    botDir: ctx.botDir,
    dataDir: ctx.dataDir,
    timezone: ctx.timezone,
    botName: ctx.botName,
    secret: (name) => ctx.secret(name),
    storeSecret: (name, value) => ctx.storeSecret(name, value),
    persist: (patch) => ctx.persist(patch),
  }),
  describe: {
    tools: describeTools(GITHUB_TOOL_SPECS, {
      github_brief: {
        zh: '看一眼最近的 GitHub 动态和反馈，可以按小时数回看。',
        en: 'Reads recent GitHub activity and feedback, looking back a number of hours.',
      },
      github_check: {
        zh: '立刻查一次有没有新的动态或反馈。',
        en: 'Checks right now whether there is new activity or feedback.',
      },
      github_watch: {
        zh: '查看、暂停或恢复 GitHub 监视。',
        en: 'Shows, pauses or resumes the GitHub watch.',
      },
      github_upload: {
        zh: '把本地文件或项目传到 GitHub，先给计划，确认后才写。',
        en: 'Uploads local files or a project to GitHub: plan first, write only after confirmation.',
      },
    }),
    events: GITHUB_EVENTS,
  },
};

export default GITHUB;
