/**
 * 不上 GitHub，把 `github_upload` 的整条 World 路径跑一遍：无 Token 拒绝 → 计划 → 确认上传。
 * 用假 API 顶掉网络，只验证扫描、文案、两步确认和请求顺序。
 *
 *   node --experimental-strip-types scripts/upload-smoke.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GithubError } from '../src/github.ts';
import { GithubWorld } from '../src/world.ts';

const root = mkdtempSync(join(tmpdir(), 'gh-upload-'));
try {
  const project = join(root, 'project');
  mkdirSync(join(project, 'src'), { recursive: true });
  writeFileSync(join(project, 'README.md'), '# demo\n');
  writeFileSync(join(project, 'src', 'main.ts'), 'console.log(1)\n');
  writeFileSync(join(project, '.env'), 'SECRET=1\n');
  mkdirSync(join(project, 'node_modules'));
  writeFileSync(join(project, 'node_modules', 'x.js'), 'dep');

  const botDir = root;
  mkdirSync(join(botDir, 'workspace', 'memtest'), { recursive: true });
  writeFileSync(join(botDir, 'workspace', 'memtest', 'note.md'), '# from workspace\n');

  const cfg = {
    enabled: true,
    username: 'ZhuJi-255215189',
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

  const world = new GithubWorld({
    cfg,
    botDir,
    dataDir: join(root, 'data'),
    timezone: 'Asia/Shanghai',
    botName: '大肥鱼',
    secret: () => '',
    storeSecret: () => {},
    persist: () => {},
  });
  const upload = world.tools().find((tool) => tool.name === 'github_upload');

  console.log('--- 1. 没有 Token ---');
  console.log(await upload.handler({ path: project, repo: 'demo' }));

  world.token = () => 'test-token';
  let seq = 0;
  const calls = [];
  world.api = () => ({
    username: 'ZhuJi-255215189',
    call: async (method, path, body) => {
      calls.push({ method, path, body });
      if (method === 'GET' && path === '/repos/ZhuJi-255215189/demo') throw new GithubError('GitHub 返回 404', 404);
      if (method === 'POST' && path === '/user/repos') return { ok: true };
      if (path.endsWith('/git/blobs')) return { sha: `blob-${++seq}` };
      if (path.endsWith('/git/trees')) return { sha: 'tree-1' };
      if (path.endsWith('/git/commits')) return { sha: 'commit-1', html_url: 'https://github.com/ZhuJi-255215189/demo/commit/commit-1' };
      if (path.includes('/git/ref/heads/')) throw new GithubError('GitHub 返回 404', 404);
      if (path.endsWith('/git/refs')) return { ok: true };
      throw new Error(`unexpected ${method} ${path}`);
    },
  });

  console.log('\n--- 2. 计划（confirm 未给） ---');
  const plan = await upload.handler({ path: project, repo: 'demo', target: 'demo' });
  console.log(plan);
  assert.match(String(plan), /上传计划/);
  assert.match(String(plan), /2 个文件/);
  assert.match(String(plan), /新.*私有仓库/);
  assert.match(String(plan), /\.env/);
  assert.equal(calls.filter((call) => call.method !== 'GET').length, 0, '计划阶段不应写任何东西');

  console.log('\n--- 3. 确认上传 ---');
  const done = await upload.handler({ path: project, repo: 'demo', target: 'demo', confirm: true });
  console.log(done);
  assert.match(String(done), /上传完成/);
  assert.match(String(done), /commit-1/);
  const created = calls.find((call) => call.path === '/user/repos');
  assert.ok(created, '应当先建仓库');
  assert.equal(created.body.private, true);
  const tree = calls.find((call) => call.path.endsWith('/git/trees'));
  assert.equal(tree.body.tree.length, 2);
  assert.deepEqual(tree.body.tree.map((item) => item.path).sort(), ['demo/README.md', 'demo/src/main.ts']);
  const commit = calls.find((call) => call.path.endsWith('/git/commits'));
  assert.deepEqual(commit.body.parents, []);

  console.log('\n--- 4. mem: 路径也只能出计划 ---');
  calls.length = 0;
  const mem = await upload.handler({ path: 'mem:memtest', repo: 'demo' });
  console.log(mem);
  assert.match(String(mem), /1 个文件/);

  console.log('\n--- 5. 关掉上传开关 ---');
  cfg.allowUpload = false;
  console.log(await upload.handler({ path: project, repo: 'demo', confirm: true }));

  console.log('\nok: 上传路径验证通过');
} finally {
  rmSync(root, { recursive: true, force: true });
}
