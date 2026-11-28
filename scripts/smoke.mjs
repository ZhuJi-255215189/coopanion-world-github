/**
 * 真打一次 GitHub API，把两份汇报打出来，方便肉眼检查措辞。
 *
 *   node --experimental-strip-types scripts/smoke.mjs [login]
 *
 * Token 从 GITHUB_TOKEN / GH_TOKEN 读；没有就走公开端点。不写任何状态。
 */
import { GithubApi } from '../src/github.ts';
import { renderBaseline, renderReport } from '../src/digest.ts';

const username = (process.argv[2] ?? process.env.GITHUB_USER ?? '').trim();
if (!username) {
  console.error('用法：node --experimental-strip-types scripts/smoke.mjs <github-login>');
  process.exit(2);
}
const token = (process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? '').trim() || null;
const timezone = process.env.TZ || 'Asia/Shanghai';

const api = new GithubApi({ username, token });
const snapshot = await api.snapshot();
const fresh = await api.snapshot();

console.log(renderBaseline(snapshot, timezone));
console.log('\n---\n');
console.log(renderReport({
  username,
  at: fresh.at,
  since: null,
  activity: fresh.activity.slice(0, 8),
  feedback: fresh.feedback.slice(0, 8),
  maxItems: 8,
  notes: fresh.notes,
  timezone,
  label: '简报',
  hours: 24,
}));
console.log('\n---');
console.log(`rate: ${JSON.stringify(fresh.rate)} · events: ${fresh.activity.length} · feedback: ${fresh.feedback.length}`);
