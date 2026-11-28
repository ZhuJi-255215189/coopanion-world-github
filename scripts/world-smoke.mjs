/**
 * 不装进 Coopanion，直接在本机把 GithubWorld 跑起来：起 World → 等第一次检查 → 调工具 → 停。
 * 用真 GitHub API，不写 Coopanion 的状态。
 *
 *   node --experimental-strip-types scripts/world-smoke.mjs [login]
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GithubWorld } from '../src/world.ts';

const username = (process.argv[2] ?? process.env.GITHUB_USER ?? '').trim();
if (!username) {
  console.error('用法：node --experimental-strip-types scripts/world-smoke.mjs <github-login>');
  process.exit(2);
}

const dataDir = mkdtempSync(join(tmpdir(), 'gh-world-'));
const events = [];
const logs = [];
const host = {
  pushEvent: async (event, opts) => {
    events.push({ event, opts });
    return { ...event, cursor: events.length, origin: 'external' };
  },
  log: {
    info: (...args) => logs.push(['info', ...args]),
    warn: (...args) => logs.push(['warn', ...args]),
    error: (...args) => logs.push(['error', ...args]),
    debug: () => {},
  },
  reportUsage() {},
  modelFacts: {},
  blob: () => null,
  store: {},
};

const cfg = {
  enabled: true,
  username,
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
};

const world = new GithubWorld({
  cfg,
  botDir: dataDir,
  dataDir,
  timezone: 'Asia/Shanghai',
  botName: '大肥鱼',
  secret: () => '',
  storeSecret: () => {},
  persist: () => {},
});

console.log('tools:', world.tools().map((tool) => tool.name).join(', '));
console.log('envPromptVars:', world.envPromptVars());
await world.start(host);
await new Promise((resolve) => setTimeout(resolve, 5000));

console.log('\n--- pushed events ---');
for (const { event, opts } of events) console.log(`${event.type} (${opts?.trigger}):\n${event.text}\n`);

const tool = (name) => world.tools().find((item) => item.name === name);
console.log('--- github_check ---');
console.log(await tool('github_check').handler({}));
console.log('\n--- github_watch status ---');
console.log(await tool('github_watch').handler({ action: 'status' }));
console.log('\n--- github_brief ---');
console.log(await tool('github_brief').handler({ hours: 72 }));

await world.stop();
console.log('\n--- state.json ---');
console.log(readFileSync(join(dataDir, 'github', 'state.json'), 'utf8'));
console.log('\n--- logs ---');
for (const line of logs) console.log(...line);
rmSync(dataDir, { recursive: true, force: true });
