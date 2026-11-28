import test from 'node:test';
import assert from 'node:assert/strict';

import { configGroups, readGithubConfig } from '../src/config.ts';

test('坏配置退回默认，越界值被夹住', () => {
  const cfg = readGithubConfig({ intervalMinutes: 1, quietFrom: 99, maxItems: 0 });
  assert.equal(cfg.intervalMinutes, 5);
  assert.equal(cfg.quietFrom, 23);
  assert.equal(cfg.maxItems, 1);
  assert.equal(readGithubConfig({ intervalMinutes: 9999 }).intervalMinutes, 360);
});

test('用户名去掉 @，汇总时刻补零，非法时刻关掉', () => {
  assert.equal(readGithubConfig({ username: '@ZhuJi-255215189' }).username, 'ZhuJi-255215189');
  assert.equal(readGithubConfig({ dailyAt: '9:05' }).dailyAt, '09:05');
  assert.equal(readGithubConfig({ dailyAt: '25:00' }).dailyAt, '');
  assert.equal(readGithubConfig({ dailyAt: '09:00' }).dailyAt, '09:00');
});

test('Token 变量名不合法的退回 GITHUB_TOKEN', () => {
  assert.equal(readGithubConfig({ tokenSecret: 'bad name' }).tokenSecret, 'GITHUB_TOKEN');
  assert.equal(readGithubConfig({ tokenSecret: 'GH_PAT' }).tokenSecret, 'GH_PAT');
});

test('配置页声明了用户名、间隔与 Token 变量', () => {
  const [group] = configGroups('zh');
  assert.equal(group.id, 'world:github');
  assert.equal(group.owner, 'world:github');
  const keys = Object.keys(group.schema.properties);
  assert.ok(keys.includes('worlds.github.username'));
  assert.ok(keys.includes('worlds.github.intervalMinutes'));
  assert.ok(keys.includes('worlds.github.tokenSecret'));
});
