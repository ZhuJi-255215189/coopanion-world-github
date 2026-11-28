import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { GITHUB_EVENTS, GITHUB_TOOL_SPECS } from '../src/world.ts';

const describe = JSON.parse(readFileSync(new URL('../describe.json', import.meta.url), 'utf8'));

test('describe.json 的工具与运行时声明逐字一致', () => {
  assert.deepEqual(describe.tools.map((tool) => tool.name), GITHUB_TOOL_SPECS.map((spec) => spec.name));
  for (const spec of GITHUB_TOOL_SPECS) {
    const entry = describe.tools.find((tool) => tool.name === spec.name);
    assert.ok(entry, `describe.json 缺 ${spec.name}`);
    assert.equal(entry.description, spec.description, `${spec.name} 描述不一致`);
    assert.deepEqual(entry.parameters, spec.parameters, `${spec.name} 参数不一致`);
    assert.deepEqual(entry.tags, [...spec.tags], `${spec.name} 标签不一致`);
    assert.ok(entry.summary?.zh, `${spec.name} 缺中文摘要`);
    assert.ok(entry.summary?.en, `${spec.name} 缺英文摘要`);
  }
});

test('describe.json 的事件与运行时声明一致', () => {
  assert.deepEqual(describe.events.map((event) => event.type), GITHUB_EVENTS.map((event) => event.type));
  for (const event of GITHUB_EVENTS) {
    const entry = describe.events.find((item) => item.type === event.type);
    assert.ok(entry);
    assert.deepEqual(entry.description, event.description);
    assert.equal(entry.trigger, event.trigger);
  }
});
