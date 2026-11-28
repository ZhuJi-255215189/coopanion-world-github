/**
 * 把本机的一个文件或整个项目传到 GitHub。
 *
 * 走 Git Data API，而不是逐个文件走 Contents API：一次提交、一个 commit，不会给仓库刷出
 * 几十条「Add file」记录，也不用在本机动用户的 git 仓库（不 init、不 remote、不碰 token）。
 *
 * 上传是这套扩展里唯一的写操作，所以默认每一步都要人点头：
 * `github_upload` 不带 confirm 只出计划；带 confirm 才真的写。
 */
import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, parse, resolve, sep } from 'node:path';
import { GithubError, type GithubApi } from './github.ts';

/** 单次上传的硬上限。超过就让人缩小范围，而不是传到一半失败。 */
export const UPLOAD_LIMITS = {
  files: 800,
  fileBytes: 20 * 1024 * 1024,
  totalBytes: 50 * 1024 * 1024,
};

/** 依赖、缓存、版本库自己的目录：不是项目内容。 */
const SKIP_DIRS = new Set([
  '.git', 'node_modules', '.pnpm-store', '.venv', 'venv', '__pycache__',
  '.mypy_cache', '.pytest_cache', '.next', '.nuxt', '.turbo', '.cache', '.idea',
]);

/** 看着像凭据的文件名。连 `confirm: true` 也不放行——这种东西传上去就收不回来。 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /^\.env$/i,
  /^\.env\.(local|development|production|test|staging|prod|dev)$/i,
  /^\.(npmrc|netrc|git-credentials)$/i,
  /^credentials(\.|$)/i,
  /^secrets?(\.|$)/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.|$)/i,
  /\.(pem|key|p12|pfx|keystore|jks)$/i,
];

/** `.env.example` / `.env.sample` / `.env.template` 是模板，不是密钥。 */
const SECRET_TEMPLATE = /^\.env\.(example|sample|template|dist)$/i;

export function isSecretFile(name: string): boolean {
  if (SECRET_TEMPLATE.test(name)) return false;
  return SECRET_PATTERNS.some((pattern) => pattern.test(name));
}

export interface LocalFile {
  /** 相对扫描根，`/` 分隔。 */
  path: string;
  size: number;
}

export interface Skipped {
  path: string;
  reason: string;
}

export interface Scan {
  root: string;
  isDirectory: boolean;
  files: LocalFile[];
  skipped: Skipped[];
  bytes: number;
}

export class UploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UploadError';
  }
}

/** 人读的大小。 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const posix = (value: string): string => value.split(sep).join('/');

/**
 * 扫一个本地路径。目录会递归，跳依赖/缓存和敏感文件；文件只有它自己。
 * 超过上限直接抛错，避免「传了一半」这种最难受的失败。
 */
export function scanPath(input: string): Scan {
  const root = resolve(input);
  let info;
  try {
    info = lstatSync(root);
  } catch {
    throw new UploadError(`找不到这个路径：${root}`);
  }
  if (info.isSymbolicLink()) throw new UploadError('不上传符号链接，先把它换成真实目录吧。');
  if (info.isDirectory()) {
    if (parse(root).root === root) throw new UploadError('不能把整个盘传上去，指定一个项目目录。');
    const files: LocalFile[] = [];
    const skipped: Skipped[] = [];
    let bytes = 0;
    const walk = (dir: string, rel: string): void => {
      const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        const abs = join(dir, entry.name);
        const relPath = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) {
          skipped.push({ path: relPath, reason: '符号链接' });
          continue;
        }
        if (entry.isDirectory()) {
          if (SKIP_DIRS.has(entry.name)) {
            skipped.push({ path: `${relPath}/`, reason: '依赖/缓存目录' });
            continue;
          }
          walk(abs, relPath);
          continue;
        }
        if (!entry.isFile()) continue;
        if (isSecretFile(entry.name)) {
          skipped.push({ path: relPath, reason: '敏感文件' });
          continue;
        }
        const size = statSync(abs).size;
        if (size > UPLOAD_LIMITS.fileBytes) {
          throw new UploadError(`${relPath} 有 ${formatBytes(size)}，超过单文件 ${formatBytes(UPLOAD_LIMITS.fileBytes)} 的上限。`);
        }
        files.push({ path: relPath, size });
        bytes += size;
        if (files.length > UPLOAD_LIMITS.files) throw new UploadError(`文件太多（超过 ${UPLOAD_LIMITS.files} 个），先缩小范围。`);
        if (bytes > UPLOAD_LIMITS.totalBytes) throw new UploadError(`总共超过 ${formatBytes(UPLOAD_LIMITS.totalBytes)}，先缩小范围。`);
      }
    };
    walk(root, '');
    if (!files.length) throw new UploadError('这个目录里没有可上传的文件（可能全是依赖、缓存或敏感文件）。');
    return { root, isDirectory: true, files, skipped, bytes };
  }
  if (!info.isFile()) throw new UploadError('这个路径既不是文件也不是目录。');
  if (isSecretFile(basename(root))) throw new UploadError(`「${basename(root)}」看起来是密钥/配置文件，我不上传它。`);
  const size = info.size;
  if (size > UPLOAD_LIMITS.fileBytes) throw new UploadError(`文件有 ${formatBytes(size)}，超过 ${formatBytes(UPLOAD_LIMITS.fileBytes)} 的上限。`);
  const name = basename(root);
  return { root, isDirectory: false, files: [{ path: name, size }], skipped: [], bytes: size };
}

/** 目标仓库的现状；`paths` 为 null 表示读不到（空仓库、或树被截断）。 */
export interface RepoState {
  exists: boolean;
  defaultBranch: string;
  /** 目标分支（没有就是默认分支）当前指向的 commit。 */
  baseSha: string | null;
  baseTree: string | null;
  paths: Set<string> | null;
  truncated: boolean;
}

export interface UploadOptions {
  owner: string;
  repo: string;
  branch: string;
  message: string;
  visibility: 'private' | 'public';
  /** 仓库里的目录前缀；空字符串 = 仓库根。 */
  target: string;
  authorName: string;
  authorEmail: string;
}

export interface UploadResult {
  repoUrl: string;
  commitUrl: string;
  sha: string;
  branch: string;
  createdRepo: boolean;
  uploaded: number;
  bytes: number;
  skipped: readonly Skipped[];
}

const enc = (value: string): string => value.split('/').map(encodeURIComponent).join('/');

const isNotFound = (error: unknown): boolean => error instanceof GithubError && error.status === 404;

/** 读一次仓库：在不在、默认分支、目标分支的头、以及现有文件列表（用来算覆盖）。 */
export async function inspectRepo(api: GithubApi, owner: string, repo: string, branch: string): Promise<RepoState> {
  const empty: RepoState = { exists: false, defaultBranch: 'main', baseSha: null, baseTree: null, paths: null, truncated: false };
  let info: Record<string, unknown>;
  try {
    info = await api.call<Record<string, unknown>>('GET', `/repos/${owner}/${repo}`);
  } catch (error) {
    if (isNotFound(error)) return empty;
    throw error;
  }
  const defaultBranch = typeof info.default_branch === 'string' && info.default_branch ? info.default_branch : 'main';
  const state: RepoState = { exists: true, defaultBranch, baseSha: null, baseTree: null, paths: null, truncated: false };
  const refOf = async (name: string): Promise<string | null> => {
    try {
      const ref = await api.call<{ object?: { sha?: string } }>('GET', `/repos/${owner}/${repo}/git/ref/heads/${enc(name)}`);
      return typeof ref?.object?.sha === 'string' ? ref.object.sha : null;
    } catch (error) {
      // 空仓库是 409，没有这个分支是 404。
      if (isNotFound(error) || (error instanceof GithubError && error.status === 409)) return null;
      throw error;
    }
  };
  state.baseSha = (await refOf(branch)) ?? (await refOf(defaultBranch));
  if (!state.baseSha) return state;
  const commit = await api.call<{ tree?: { sha?: string } }>('GET', `/repos/${owner}/${repo}/git/commits/${state.baseSha}`);
  state.baseTree = typeof commit?.tree?.sha === 'string' ? commit.tree.sha : null;
  if (state.baseTree) {
    const tree = await api.call<{ tree?: Array<{ path?: string; type?: string }>; truncated?: boolean }>(
      'GET',
      `/repos/${owner}/${repo}/git/trees/${state.baseTree}?recursive=1`,
    );
    state.paths = new Set((tree?.tree ?? []).filter((item) => item.type === 'blob' && typeof item.path === 'string').map((item) => String(item.path)));
    state.truncated = tree?.truncated === true;
  }
  return state;
}

export interface UploadPlan {
  scan: Scan;
  state: RepoState;
  target: string;
  owner: string;
  repo: string;
  branch: string;
  visibility: 'private' | 'public';
  /** 会被同名覆盖的远端文件。 */
  collisions: string[];
}

export function planUpload(scan: Scan, state: RepoState, opts: Pick<UploadPlan, 'target' | 'owner' | 'repo' | 'branch' | 'visibility'>): UploadPlan {
  const prefix = opts.target ? `${opts.target}/` : '';
  const collisions = state.paths
    ? scan.files.map((file) => `${prefix}${file.path}`).filter((path) => state.paths!.has(path))
    : [];
  return { scan, state, target: opts.target, owner: opts.owner, repo: opts.repo, branch: opts.branch, visibility: opts.visibility, collisions };
}

const skipSummary = (skipped: readonly Skipped[]): string => {
  if (!skipped.length) return '';
  const groups = new Map<string, string[]>();
  for (const item of skipped) {
    const list = groups.get(item.reason) ?? [];
    list.push(item.path);
    groups.set(item.reason, list);
  }
  return [...groups.entries()].map(([reason, paths]) => {
    const shown = paths.slice(0, 4).join('、');
    return `${reason} ${paths.length} 个（${shown}${paths.length > 4 ? '…' : ''}）`;
  }).join('；');
};

export function renderPlan(plan: UploadPlan): string {
  const { scan, state } = plan;
  const where = `${plan.owner}/${plan.repo}`;
  const repoState = state.exists
    ? `已有仓库（默认分支 ${state.defaultBranch}）`
    : `新建${plan.visibility === 'public' ? '公开' : '私有'}仓库`;
  const place = plan.target ? `目录 ${plan.target}/` : '仓库根目录';
  const lines = [
    '[GitHub 上传计划] 还没写，等你确认',
    `本地：${scan.root}（${scan.files.length} 个文件，${formatBytes(scan.bytes)}）`,
    `目标：${where} · 分支 ${plan.branch} · ${place} · ${repoState}`,
  ];
  if (plan.collisions.length) {
    const shown = plan.collisions.slice(0, 6).join('、');
    lines.push(`会覆盖 ${plan.collisions.length} 个同名文件：${shown}${plan.collisions.length > 6 ? '…' : ''}`);
  } else if (state.exists && state.paths) {
    lines.push('不会覆盖任何已有文件。');
  }
  const skipped = skipSummary(scan.skipped);
  if (skipped) lines.push(`已跳过：${skipped}`);
  lines.push('不会删除仓库里已有的其他文件。确认后回复「上传」，我再写。');
  return lines.join('\n');
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** 小并发地把文件送成 blob；GitHub 偶尔 5xx，退避一次再放弃。 */
async function createBlobs(api: GithubApi, owner: string, repo: string, scan: Scan, target: string, signal?: AbortSignal): Promise<Array<{ path: string; sha: string }>> {
  const out: Array<{ path: string; sha: string }> = [];
  const queue = [...scan.files];
  const prefix = target ? `${target}/` : '';
  const worker = async (): Promise<void> => {
    for (;;) {
      if (signal?.aborted) throw new UploadError('上传被取消了');
      const file = queue.shift();
      if (!file) return;
      const content = readFileSync(join(scan.root, ...file.path.split('/'))).toString('base64');
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const blob = await api.call<{ sha?: string }>('POST', `/repos/${owner}/${repo}/git/blobs`, { content, encoding: 'base64' });
          if (!blob?.sha) throw new UploadError(`上传 ${file.path} 没拿到 blob`);
          out.push({ path: `${prefix}${file.path}`, sha: blob.sha });
          lastError = null;
          break;
        } catch (error) {
          lastError = error;
          if (attempt === 0) await sleep(400);
        }
      }
      if (lastError) throw lastError;
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, () => worker()));
  return out;
}

/**
 * 真的写上去。仓库不存在就建（只能是 Token 主人名下），有分支就快进提交，
 * 没有就从默认分支起一条新分支。已有的其他文件保持原样。
 */
export async function uploadToGithub(api: GithubApi, scan: Scan, opts: UploadOptions, signal?: AbortSignal): Promise<UploadResult> {
  const state = await inspectRepo(api, opts.owner, opts.repo, opts.branch);
  let createdRepo = false;
  if (!state.exists) {
    if (api.username && opts.owner.toLowerCase() !== api.username.toLowerCase()) {
      throw new UploadError(`仓库不存在，而 @${api.username} 的 Token 不能在 ${opts.owner} 名下建仓库。换成自己的 owner，或先手动建好。`);
    }
    await api.call('POST', '/user/repos', {
      name: opts.repo,
      private: opts.visibility !== 'public',
      auto_init: false,
      description: '由 Coopanion 上传',
    });
    createdRepo = true;
  }

  const blobs = await createBlobs(api, opts.owner, opts.repo, scan, opts.target, signal);
  const tree = await api.call<{ sha?: string }>('POST', `/repos/${opts.owner}/${opts.repo}/git/trees`, {
    ...(state.baseTree ? { base_tree: state.baseTree } : {}),
    tree: blobs.map((blob) => ({ path: blob.path, mode: '100644', type: 'blob', sha: blob.sha })),
  });
  if (!tree?.sha) throw new UploadError('GitHub 没有返回 tree，提交中止');

  const commit = await api.call<{ sha?: string; html_url?: string }>('POST', `/repos/${opts.owner}/${opts.repo}/git/commits`, {
    message: opts.message,
    tree: tree.sha,
    parents: state.baseSha ? [state.baseSha] : [],
    author: { name: opts.authorName, email: opts.authorEmail },
    committer: { name: opts.authorName, email: opts.authorEmail },
  });
  if (!commit?.sha) throw new UploadError('GitHub 没有返回 commit，分支没动');

  const ref = `refs/heads/${opts.branch}`;
  const head = await branchHead(api, opts.owner, opts.repo, opts.branch);
  if (head) {
    // force:false：这中间别人推过就失败，而不是把对方的提交抹掉。
    await api.call('PATCH', `/repos/${opts.owner}/${opts.repo}/git/refs/heads/${enc(opts.branch)}`, { sha: commit.sha, force: false });
  } else {
    await api.call('POST', `/repos/${opts.owner}/${opts.repo}/git/refs`, { ref, sha: commit.sha });
  }

  const repoUrl = `https://github.com/${opts.owner}/${opts.repo}`;
  return {
    repoUrl,
    commitUrl: commit.html_url ?? `${repoUrl}/commit/${commit.sha}`,
    sha: commit.sha,
    branch: opts.branch,
    createdRepo,
    uploaded: blobs.length,
    bytes: scan.bytes,
    skipped: scan.skipped,
  };
}

async function branchHead(api: GithubApi, owner: string, repo: string, branch: string): Promise<string | null> {
  try {
    const ref = await api.call<{ object?: { sha?: string } }>('GET', `/repos/${owner}/${repo}/git/ref/heads/${enc(branch)}`);
    return typeof ref?.object?.sha === 'string' ? ref.object.sha : null;
  } catch {
    return null;
  }
}

export function renderResult(result: UploadResult, target: string): string {
  const lines = [
    `[GitHub 上传完成] ${result.uploaded} 个文件（${formatBytes(result.bytes)}）→ ${result.repoUrl} @ ${result.branch}${target ? ` · ${target}/` : ''}`,
    `提交：${result.commitUrl}`,
  ];
  if (result.createdRepo) lines.push('仓库是新建的。');
  const skipped = skipSummary(result.skipped);
  if (skipped) lines.push(`跳过：${skipped}`);
  return lines.join('\n');
}
