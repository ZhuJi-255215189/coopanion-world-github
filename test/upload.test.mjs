import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { GithubError } from '../src/github.ts';
import {
  formatBytes, isSecretFile, planUpload, renderPlan, scanPath, uploadToGithub,
} from '../src/upload.ts';

const withProject = (build) => {
  const dir = mkdtempSync(join(tmpdir(), 'gh-up-'));
  try {
    build(dir);
    return dir;
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
};

/** 按 `方法 路径` 路由的假 API；`next()` 给 blob 递增编号。 */
function fakeApi(routes) {
  let seq = 0;
  const calls = [];
  return {
    username: 'me',
    calls,
    call: async (method, path, body) => {
      calls.push({ method, path, body });
      const handler = routes[`${method} ${path}`];
      if (!handler) throw new Error(`unexpected ${method} ${path}`);
      return handler(body, path, () => ++seq);
    },
  };
}

test('敏感文件与模板分得清', () => {
  assert.equal(isSecretFile('.env'), true);
  assert.equal(isSecretFile('.env.local'), true);
  assert.equal(isSecretFile('.env.example'), false);
  assert.equal(isSecretFile('.env.sample'), false);
  assert.equal(isSecretFile('id_rsa'), true);
  assert.equal(isSecretFile('server.pem'), true);
  assert.equal(isSecretFile('.npmrc'), true);
  assert.equal(isSecretFile('README.md'), false);
});

test('扫目录时跳过依赖、缓存和敏感文件', () => {
  const dir = withProject((root) => {
    writeFileSync(join(root, 'README.md'), '# hi');
    writeFileSync(join(root, '.env'), 'TOKEN=1');
    writeFileSync(join(root, '.env.example'), 'TOKEN=');
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'a.ts'), 'x'.repeat(100));
    mkdirSync(join(root, 'node_modules'));
    writeFileSync(join(root, 'node_modules', 'x.js'), 'dep');
    mkdirSync(join(root, '.git'));
    writeFileSync(join(root, '.git', 'config'), 'remote');
  });
  try {
    const scan = scanPath(dir);
    assert.deepEqual(scan.files.map((file) => file.path), ['.env.example', 'README.md', 'src/a.ts']);
    assert.equal(scan.bytes, 6 + 4 + 100); // 'TOKEN=' + '# hi' + 100
    assert.deepEqual(scan.skipped.map((item) => item.path).sort(), ['.env', '.git/', 'node_modules/']);
    assert.ok(scan.skipped.every((item) => item.reason));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('直接把密钥文件当上传目标会被拒绝', () => {
  const dir = withProject((root) => writeFileSync(join(root, '.env'), 'SECRET=1'));
  try {
    assert.throws(() => scanPath(join(dir, '.env')), /密钥|配置/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('计划列出覆盖项与跳过项', () => {
  const dir = withProject((root) => {
    writeFileSync(join(root, 'a.txt'), 'aaa');
    writeFileSync(join(root, 'b.txt'), 'bbb');
    writeFileSync(join(root, '.env'), 'SECRET=1');
  });
  try {
    const scan = scanPath(dir);
    const state = {
      exists: true,
      defaultBranch: 'main',
      baseSha: 'parent',
      baseTree: 'tree',
      paths: new Set(['project/a.txt', 'other.txt']),
      truncated: false,
    };
    const plan = planUpload(scan, state, { target: 'project', owner: 'me', repo: 'demo', branch: 'main', visibility: 'private' });
    assert.deepEqual(plan.collisions, ['project/a.txt']);
    const text = renderPlan(plan);
    assert.match(text, /2 个文件/);
    assert.match(text, /会覆盖 1 个同名文件：project\/a\.txt/);
    assert.match(text, /已跳过：敏感文件 1 个（\.env）/);
    assert.match(text, /不会删除仓库里已有的其他文件/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('新仓库：建仓后一次提交、建 ref', async () => {
  const dir = withProject((root) => {
    writeFileSync(join(root, 'a.txt'), 'aaa');
    writeFileSync(join(root, 'b.txt'), 'bbb');
  });
  try {
    const scan = scanPath(dir);
    const api = fakeApi({
      'GET /repos/me/demo': () => { throw new GithubError('GitHub 返回 404', 404); },
      'POST /user/repos': () => ({ ok: true }),
      'POST /repos/me/demo/git/blobs': (_body, _path, next) => ({ sha: `blob-${next()}` }),
      'POST /repos/me/demo/git/trees': () => ({ sha: 'tree-1' }),
      'POST /repos/me/demo/git/commits': () => ({ sha: 'commit-1', html_url: 'https://github.com/me/demo/commit/commit-1' }),
      'GET /repos/me/demo/git/ref/heads/main': () => { throw new GithubError('GitHub 返回 404', 404); },
      'POST /repos/me/demo/git/refs': () => ({ ok: true }),
    });
    const result = await uploadToGithub(api, scan, {
      owner: 'me', repo: 'demo', branch: 'main', message: '上传 demo', visibility: 'private', target: '',
      authorName: 'Coo', authorEmail: 'me@users.noreply.github.com',
    });
    assert.equal(result.createdRepo, true);
    assert.equal(result.uploaded, 2);
    assert.equal(result.commitUrl, 'https://github.com/me/demo/commit/commit-1');
    const tree = api.calls.find((call) => call.path.endsWith('/git/trees'));
    assert.equal(tree.body.base_tree, undefined);
    assert.equal(tree.body.tree.length, 2);
    const commit = api.calls.find((call) => call.path.endsWith('/git/commits'));
    assert.deepEqual(commit.body.parents, []);
    assert.equal(commit.body.author.name, 'Coo');
    const ref = api.calls.find((call) => call.method === 'POST' && call.path.endsWith('/git/refs'));
    assert.deepEqual(ref.body, { ref: 'refs/heads/main', sha: 'commit-1' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('已有仓库：以现有分支为父、保留其他文件、快进 ref', async () => {
  const dir = withProject((root) => writeFileSync(join(root, 'a.txt'), 'aaa'));
  try {
    const scan = scanPath(dir);
    const api = fakeApi({
      'GET /repos/me/demo': () => ({ default_branch: 'main' }),
      'GET /repos/me/demo/git/ref/heads/main': () => ({ object: { sha: 'parent-1' } }),
      'GET /repos/me/demo/git/commits/parent-1': () => ({ tree: { sha: 'base-tree' } }),
      'GET /repos/me/demo/git/trees/base-tree?recursive=1': () => ({ tree: [{ path: 'a.txt', type: 'blob' }], truncated: false }),
      'POST /repos/me/demo/git/blobs': () => ({ sha: 'blob-1' }),
      'POST /repos/me/demo/git/trees': () => ({ sha: 'tree-2' }),
      'POST /repos/me/demo/git/commits': () => ({ sha: 'commit-2' }),
      'PATCH /repos/me/demo/git/refs/heads/main': () => ({ ok: true }),
    });
    const result = await uploadToGithub(api, scan, {
      owner: 'me', repo: 'demo', branch: 'main', message: '更新', visibility: 'private', target: 'project',
      authorName: 'Coo', authorEmail: 'me@users.noreply.github.com',
    });
    assert.equal(result.createdRepo, false);
    const tree = api.calls.find((call) => call.path.endsWith('/git/trees'));
    assert.equal(tree.body.base_tree, 'base-tree');
    assert.equal(tree.body.tree[0].path, 'project/a.txt');
    const commit = api.calls.find((call) => call.path.endsWith('/git/commits'));
    assert.deepEqual(commit.body.parents, ['parent-1']);
    const patch = api.calls.find((call) => call.method === 'PATCH');
    assert.deepEqual(patch.body, { sha: 'commit-2', force: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('不能在别人名下新建仓库', async () => {
  const dir = withProject((root) => writeFileSync(join(root, 'a.txt'), 'aaa'));
  try {
    const scan = scanPath(dir);
    const api = fakeApi({
      'GET /repos/someone/demo': () => { throw new GithubError('GitHub 返回 404', 404); },
    });
    await assert.rejects(() => uploadToGithub(api, scan, {
      owner: 'someone', repo: 'demo', branch: 'main', message: 'x', visibility: 'private', target: '',
      authorName: 'Coo', authorEmail: 'me@users.noreply.github.com',
    }), /不能在 someone 名下建仓库/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('最大文件数/体积文案可读', () => {
  assert.equal(formatBytes(999), '999 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(3 * 1024 * 1024), '3.0 MB');
});
