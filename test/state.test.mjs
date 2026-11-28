import test from 'node:test';
import assert from 'node:assert/strict';

import { diffSnapshot, emptyState, loadState, saveState } from '../src/state.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repo = (patch = {}) => ({
  fullName: 'ZhuJi-255215189/coopanion-world-threads',
  stars: 0,
  forks: 0,
  openIssues: 0,
  pushedAt: '',
  htmlUrl: '',
  ...patch,
});

const snapshot = (patch = {}) => ({
  at: '2026-11-07T02:00:00+08:00',
  username: 'ZhuJi-255215189',
  profile: null,
  repos: [repo()],
  activity: [],
  feedback: [],
  notes: [],
  rate: { limit: 60, remaining: 59, resetAt: null },
  ...patch,
});

const event = (id, patch = {}) => ({
  id,
  kind: 'activity',
  at: '2026-11-06T17:34:01Z',
  repo: 'ZhuJi-255215189/coopanion-world-threads',
  actor: 'ZhuJi-255215189',
  text: '发布了 v0.1.2',
  ...patch,
});

test('第一次只记基线，不倒历史', () => {
  const state = emptyState();
  const diff = diffSnapshot(state, snapshot({ activity: [event('evt:1'), event('evt:2')] }));
  assert.equal(diff.activity.length, 0);
  assert.equal(diff.feedback.length, 0);
  assert.equal(diff.next.baselined, true);
  assert.equal(diff.next.seen.length, 2);
});

test('第二次只差出新条目，旧的不重复', () => {
  const first = diffSnapshot(emptyState(), snapshot({ activity: [event('evt:1')] })).next;
  const diff = diffSnapshot(first, snapshot({
    at: '2026-11-07T02:15:00+08:00',
    activity: [event('evt:1'), event('evt:2')],
  }));
  assert.deepEqual(diff.activity.map((item) => item.id), ['evt:2']);
  assert.equal(diff.next.reports, first.reports);
});

test('星标和 fork 的增量算反馈', () => {
  const first = diffSnapshot(emptyState(), snapshot({ repos: [repo({ stars: 1 })] })).next;
  const diff = diffSnapshot(first, snapshot({ at: '2026-11-07T02:15:00+08:00', repos: [repo({ stars: 3, forks: 1 })] }));
  const texts = diff.feedback.map((item) => item.text);
  assert.ok(texts.some((text) => text.includes('新星标 +2')));
  assert.ok(texts.some((text) => text.includes('新 fork +1')));
});

test('账本有上限，最旧的会被挤掉', () => {
  let state = diffSnapshot(emptyState(), snapshot({ activity: [event('evt:1')] })).next;
  for (let i = 2; i < 12; i++) {
    state = diffSnapshot(state, snapshot({ activity: [event(`evt:${i}`)] }), 5).next;
  }
  assert.equal(state.seen.length, 5);
  assert.equal(state.seen.at(-1), 'evt:11');
});

test('状态文件能原样读回', () => {
  const dir = mkdtempSync(join(tmpdir(), 'github-state-'));
  try {
    const file = join(dir, 'github', 'state.json');
    const state = diffSnapshot(emptyState(), snapshot({ activity: [event('evt:1')] })).next;
    state.reports = 2;
    state.lastDaily = '2026-11-07';
    saveState(file, state);
    const back = loadState(file);
    assert.equal(back.reports, 2);
    assert.equal(back.lastDaily, '2026-11-07');
    assert.deepEqual(back.seen, state.seen);
    assert.equal(back.repoStats['ZhuJi-255215189/coopanion-world-threads'].stars, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
