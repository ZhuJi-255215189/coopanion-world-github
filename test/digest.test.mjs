import test from 'node:test';
import assert from 'node:assert/strict';

import { clock, dailyDue, inQuietHours, parseClockTime, renderReport, renderStatus } from '../src/digest.ts';

const TZ = 'Asia/Shanghai';
const NOW = new Date('2026-11-07T02:00:00+08:00');

const item = (patch = {}) => ({
  id: 'evt:1',
  kind: 'activity',
  at: '2026-11-06T17:34:01Z',
  repo: 'ZhuJi-255215189/coopanion-world-threads',
  actor: 'ZhuJi-255215189',
  text: '发布了 v0.1.2',
  ...patch,
});

test('clock 把 UTC 换成部署时区，跨天补日期', () => {
  const c = clock(TZ, NOW);
  assert.equal(c.format('2026-11-06T17:34:01Z'), '01:34');
  assert.equal(c.format('2026-11-05T17:00:00Z'), '11-06 01:00');
  assert.equal(c.date('2026-11-06T17:34:01Z'), '2026-11-07');
});

test('免打扰时段支持跨午夜，相等表示关闭', () => {
  assert.equal(inQuietHours(23, 23, 8), true);
  assert.equal(inQuietHours(3, 23, 8), true);
  assert.equal(inQuietHours(8, 23, 8), false);
  assert.equal(inQuietHours(12, 9, 18), true);
  assert.equal(inQuietHours(18, 9, 18), false);
  assert.equal(inQuietHours(12, 0, 0), false);
});

test('每日汇总到点后只发一次', () => {
  assert.equal(parseClockTime('09:00'), 540);
  assert.equal(parseClockTime('9:05'), 545);
  assert.equal(parseClockTime('24:00'), null);
  assert.equal(dailyDue(540, '09:00', '', '2026-11-07'), true);
  assert.equal(dailyDue(539, '09:00', '', '2026-11-07'), false);
  assert.equal(dailyDue(600, '09:00', '2026-11-07', '2026-11-07'), false);
  assert.equal(dailyDue(600, '', '', '2026-11-07'), false);
});

test('汇报按类分组、按上限裁剪、带上说明', () => {
  const activity = Array.from({ length: 9 }, (_, index) => item({ id: `a${index}`, text: `提交 ${index}` }));
  const text = renderReport({
    username: 'ZhuJi-255215189',
    at: '2026-11-07T02:00:00+08:00',
    since: '2026-11-07T01:00:00+08:00',
    activity,
    feedback: [item({ id: 'f1', kind: 'feedback', text: '有人提到了你', detail: '看看这个' })],
    maxItems: 3,
    notes: ['未配置 Token：只看得到公开动态。'],
    timezone: TZ,
  });
  assert.match(text, /^\[GitHub 动态\] @ZhuJi-255215189 · 02:00/);
  assert.match(text, /上次检查：01:00/);
  assert.match(text, /动态 9 条：/);
  assert.match(text, /还有 6 条没列/);
  assert.match(text, /反馈 1 条：/);
  assert.match(text, /有人提到了你：「看看这个」/);
  assert.match(text, /（未配置 Token：只看得到公开动态。）/);
});

test('没有新东西时给出明确的一句', () => {
  const text = renderReport({
    username: 'me', at: '2026-11-07T02:00:00+08:00', since: null,
    activity: [], feedback: [], maxItems: 8, notes: [], timezone: TZ,
  });
  assert.match(text, /没有新的动态或反馈/);
});

test('状态行说清间隔、上次检查和 Token', () => {
  const text = renderStatus({
    username: 'me',
    configured: true,
    paused: false,
    intervalMinutes: 15,
    timezone: TZ,
    lastCheckAt: '2026-11-07T01:55:00+08:00',
    lastReportAt: null,
    reports: 3,
    rate: { limit: 60, remaining: 57 },
    token: false,
    repos: [{ fullName: 'me/x', stars: 2, forks: 0, openIssues: 0, pushedAt: '', htmlUrl: '' }],
    error: null,
  }, NOW);
  assert.match(text, /每 15 分钟检查一次/);
  assert.match(text, /5 分钟前/);
  assert.match(text, /已汇报 3 次/);
  assert.match(text, /Token：未配置/);
  assert.match(text, /API 余量：57\/60/);
});
