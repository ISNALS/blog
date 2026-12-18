/**
 * 浏览器直连 GitHub 的极简客户端。
 *
 * 为什么不用 @octokit/rest：整包 100KB+，而这里只需要 5 个端点。
 * 直接 fetch 只有几 KB，且行为完全透明——出问题一眼能看出是哪个请求。
 *
 * 关于 token 的安全性（重要，写在最前面）：
 *  - token 只存在**你这台浏览器的 localStorage**，不会提交进仓库、不会发给任何第三方；
 *  - 请求直连 api.github.com，不经过本站（本站是静态页，没有后端能转发）；
 *  - 强烈建议创建 **Fine-grained token**，权限只给这一个仓库的 Contents: Read and write，
 *    这样即使泄露，影响面也只限于这个博客仓库。
 */
import { GITHUB } from '@/consts';

/** 默认走真实 GitHub；可覆盖成假服务器，这样"面板的读写链路"能在不碰真仓库的情况下被测。 */
let API = 'https://api.github.com';

export const setApiBase = (base: string) => {
  API = base.replace(/\/$/, '');
};
export const getApiBase = () => API;

export interface TreeEntry {
  path: string;
  name: string;
  sha: string;
  /** GitHub 的 git tree API 里文件叫 `blob`、目录叫 `tree`；这里保留原值以便直接比对 */
  type: 'blob' | 'tree';
}

export interface FileContent {
  path: string;
  sha: string;
  text: string;
}

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
}

const b64encode = (s: string) => {
  // 中文必须走 UTF-8 再 base64，否则 GitHub 收到的内容会乱码
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin);
};

const b64decode = (s: string) => {
  const bin = atob(s.replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
};

async function req<T>(
  path: string,
  token: string,
  init: RequestInit = {},
): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`${API}${path}`, {
      ...init,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
    });
    if (res.status === 204) return { ok: true, status: 204 };
    const text = await res.text();
    const data = text ? (JSON.parse(text) as T) : undefined;
    if (!res.ok) {
      // 把状态码与 GitHub 的说明一起带上。踩过的坑：原来只取 `message`，
      // 而 422（文件过大）这类响应里常常**没有 message**，只有一句 documentation_url，
      // 于是面板显示一个干巴巴的"上传失败"，看不出是权限、体积还是网络问题。
      const body = data as { message?: string; errors?: Array<{ message?: string }> } | undefined;
      const detail = body?.message ?? body?.errors?.[0]?.message ?? text.slice(0, 200).trim();
      return {
        ok: false,
        status: res.status,
        error: `HTTP ${res.status}${detail ? ` · ${detail}` : ''}`,
        data,
      };
    }
    return { ok: true, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : '网络错误' };
  }
}

const repoPath = () => `/repos/${GITHUB.user}/${GITHUB.repo}`;

/** 校验 token 并确认对仓库有写权限 */
export async function verifyToken(token: string): Promise<ApiResult<{ login: string; canWrite: boolean }>> {
  const user = await req<{ login: string }>('/user', token);
  if (!user.ok) return { ok: false, status: user.status, error: user.error ?? 'token 无效' };
  const repo = await req<{ permissions?: { push?: boolean } }>(repoPath(), token);
  return {
    ok: true,
    status: 200,
    data: { login: user.data!.login, canWrite: Boolean(repo.data?.permissions?.push) },
    error: repo.ok ? undefined : `读不到仓库 ${GITHUB.user}/${GITHUB.repo}：${repo.error}`,
  };
}

export async function listDir(dir: string, token: string): Promise<ApiResult<TreeEntry[]>> {
  const r = await req<{ tree: TreeEntry[] }>(
    `${repoPath()}/git/trees/${GITHUB.branch}?recursive=1`,
    token,
  );
  if (!r.ok) return { ok: false, status: r.status, error: r.error };
  const prefix = dir.endsWith('/') ? dir : `${dir}/`;
  const files = (r.data?.tree ?? [])
    .filter((e) => e.type === 'blob' && e.path.startsWith(prefix))
    .map((e) => ({ ...e, name: e.path.slice(prefix.length) }))
    .filter((e) => !e.name.includes('/'));
  return { ok: true, status: 200, data: files };
}

export async function readFile(path: string, token: string): Promise<ApiResult<FileContent>> {
  const r = await req<{ content: string; sha: string }>(
    `${repoPath()}/contents/${encodeURI(path)}?ref=${GITHUB.branch}`,
    token,
  );
  if (!r.ok) return { ok: false, status: r.status, error: r.error };
  return { ok: true, status: 200, data: { path, sha: r.data!.sha, text: b64decode(r.data!.content) } };
}

/** 新建或覆盖文件；不传 sha 即新建 */
export async function writeFile(
  path: string,
  content: string,
  message: string,
  token: string,
  sha?: string,
  isBase64 = false,
): Promise<ApiResult<{ commit: string }>> {
  const r = await req<{ commit: { sha: string } }>(`${repoPath()}/contents/${encodeURI(path)}`, token, {
    method: 'PUT',
    body: JSON.stringify({
      message,
      content: isBase64 ? content : b64encode(content),
      branch: GITHUB.branch,
      ...(sha ? { sha } : {}),
    }),
  });
  if (!r.ok) return { ok: false, status: r.status, error: r.error };
  return { ok: true, status: 200, data: { commit: r.data!.commit.sha } };
}

export async function deleteFile(
  path: string,
  sha: string,
  message: string,
  token: string,
): Promise<ApiResult<null>> {
  const r = await req<null>(`${repoPath()}/contents/${encodeURI(path)}`, token, {
    method: 'DELETE',
    body: JSON.stringify({ message, sha, branch: GITHUB.branch }),
  });
  return r.ok ? { ok: true, status: 200 } : { ok: false, status: r.status, error: r.error };
}

/** 图片文件名安全化：保留中英文与数字，其余折成单个短横线，并去掉首尾短横线。
 *
 *  这里踩过一次：最初的写法是 `.replace(/[^\w.\-]+/g, '-')`，结果是
 *  `我的 图 (1).PNG` → `--1-.png`——中文被整段吃掉、还留下连字符叠在一起，
 *  作者拿到的路径完全看不出是哪张图（测试 script/test-github-client.mts 抓到）。
 *  现在按 base/ext 分开处理，短横线用 + 折叠，并显式保留 CJK。 */
const safeImageName = (name: string) => {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot + 1) : '';
  const clean = (s: string) =>
    s
      .trim()
      .replace(/[^\w\u4e00-\u9fff\u3400-\u4dbf.\-]+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '')
      .toLowerCase();
  const b = clean(base) || 'image';
  const e = clean(ext) || 'png';
  return `${b}.${e}`;
};

/** GitHub Contents API 的单文件上限是 1 MB（超过要用 Git Data API 分块）。
 *  这里留一点余量：base64 会把体积放大约 1/3，所以按原始字节数卡在 950KB 更稳。 */
const SIZE_LIMIT = 950 * 1024;

/** 把 Uint8Array 转成紧凑的 base64（不能用 btoa 直接处理二进制） */
const bytesToBase64 = (buf: Uint8Array) => {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < buf.length; i += CHUNK) {
    bin += String.fromCharCode(...buf.subarray(i, i + CHUNK));
  }
  return btoa(bin);
};

/**
 * 用 **Git Data API** 上传二进制文件（音频用这条通道）。
 *
 * 为什么不能用 Contents API：它单文件上限 1 MB，一首 MP3 至少 3–8 MB，必然失败。
 * Git Data API 的三步是 GitHub 的官方做法：
 *   1. `POST /git/blobs`      —— 上传内容，拿到 blob sha
 *   2. `POST /git/trees`      —— 基于当前 tree 造一棵新 tree，把 blob 挂到指定路径
 *   3. `POST /git/commits`    —— 用新 tree 造一个提交（父提交 = 当前 HEAD）
 *   4. `PATCH /git/refs/heads/<branch>` —— 把分支挪到新提交
 *
 * 代价是**没有原子性**：中间任一步失败，前面已创建的 blob/tree 会变成悬空对象
 * （GitHub 会回收，不影响仓库可用性）。所以错误信息要带上"哪一步失败"。
 */
export async function uploadViaGitData(
  bytes: Uint8Array,
  repoPathInRepo: string,
  message: string,
  token: string,
): Promise<ApiResult<{ path: string; commit: string }>> {
  // 1) blob
  const blob = await req<{ sha: string }>(`${repoPath()}/git/blobs`, token, {
    method: 'POST',
    body: JSON.stringify({ content: bytesToBase64(bytes), encoding: 'base64' }),
  });
  if (!blob.ok || !blob.data?.sha) {
    return { ok: false, status: blob.status, error: `上传内容失败 · ${blob.error ?? ''}` };
  }

  /**
   * 2)～4) 基于当前分支 head 建 tree/commit 并移动 ref。
   *
   * 这一段没有原子性：读 head 后、PATCH ref 前，如果有人（或另一个上传请求）
   * 往同一个分支提交，PATCH 就会收到 422 `Update is not a fast forward`。
   * 这正是后台连续上传封面/图片时踩到的错误。
   * blob 已经上传且内容不变，重试时只需重新读取最新 head/tree，再基于最新 tree
   * 创建提交；不能复用旧 parent，否则会把期间别的提交覆盖掉。
   */
  let lastError: { status: number; error: string } | null = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const head = await req<{ object: { sha: string } }>(`${repoPath()}/git/ref/heads/${GITHUB.branch}`, token);
    if (!head.ok || !head.data?.object?.sha) {
      return { ok: false, status: head.status, error: `读取分支失败 · ${head.error ?? ''}` };
    }
    const parent = head.data.object.sha;

    const parentCommit = await req<{ tree: { sha: string } }>(`${repoPath()}/git/commits/${parent}`, token);
    if (!parentCommit.ok || !parentCommit.data?.tree?.sha) {
      return { ok: false, status: parentCommit.status, error: `读取父提交失败 · ${parentCommit.error ?? ''}` };
    }

    // tree
    const tree = await req<{ sha: string }>(`${repoPath()}/git/trees`, token, {
      method: 'POST',
      body: JSON.stringify({
        base_tree: parentCommit.data.tree.sha,
        tree: [{ path: repoPathInRepo, mode: '100644', type: 'blob', sha: blob.data.sha }],
      }),
    });
    if (!tree.ok || !tree.data?.sha) {
      return { ok: false, status: tree.status, error: `创建 tree 失败 · ${tree.error ?? ''}` };
    }

    // commit
    const commit = await req<{ sha: string }>(`${repoPath()}/git/commits`, token, {
      method: 'POST',
      body: JSON.stringify({ message, tree: tree.data.sha, parents: [parent] }),
    });
    if (!commit.ok || !commit.data?.sha) {
      return { ok: false, status: commit.status, error: `创建提交失败 · ${commit.error ?? ''}` };
    }

    // 移动分支
    const ref = await req<unknown>(`${repoPath()}/git/refs/heads/${GITHUB.branch}`, token, {
      method: 'PATCH',
      body: JSON.stringify({ sha: commit.data.sha, force: false }),
    });
    if (ref.ok) {
      return { ok: true, status: 200, data: { path: repoPathInRepo, commit: commit.data.sha } };
    }

    lastError = { status: ref.status, error: ref.error ?? '' };
    // 422/409 代表分支在我们读取之后又动了（非快进）；重新读取 head 再试。
    if ((ref.status === 422 || ref.status === 409) && attempt < 4) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 120));
      continue;
    }
    return {
      ok: false,
      status: ref.status,
      error: `更新分支失败 · ${lastError.error}${attempt > 1 ? `（已重试 ${attempt} 次）` : ''}`,
    };
  }

  return {
    ok: false,
    status: lastError?.status ?? 500,
    error: `更新分支失败 · ${lastError?.error ?? '未知错误'}`,
  };
}

/** 上传图片：二进制走 base64，路径固定在 public/images 下 */
export async function uploadImage(
  file: File,
  token: string,
  onProgress?: (pct: number) => void,
  /** 站点 base（决定返回的图片 URL 前缀）。默认取 Vite 注入的 BASE_URL；
   *  在非 Vite 环境（测试脚本）里由调用方传入，避免依赖 import.meta.env。 */
  baseUrl?: string,
): Promise<ApiResult<{ path: string; url: string }>> {
  // 体积预检：超限时 GitHub 会返回 422，而且**不说原因**（只有一句 documentation_url）。
  // 与其发一个注定失败的 3MB 请求再让用户猜，不如在这里就说清楚该怎么办。
  if (file.size > SIZE_LIMIT) {
    const mb = (file.size / 1024 / 1024).toFixed(1);
    const limit = Math.round(SIZE_LIMIT / 1024);
    return {
      ok: false,
      status: 413,
      error:
        `图片 ${mb} MB，超过 GitHub 接口的 ${limit} KB 上限（Contents API 单文件上限 1 MB）。` +
        `先把图片压小再传：导出时把长边控制在 1600px 左右、或用 TinyPNG / Squoosh 压一下，` +
        `通常能压到 200–400 KB 而肉眼几乎看不出差别。`,
    };
  }

  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < buf.length; i += CHUNK) {
    bin += String.fromCharCode(...buf.subarray(i, i + CHUNK));
  }
  onProgress?.(60);

  const stamp = new Date().toISOString().slice(0, 10);
  const safe = safeImageName(file.name);
  const path = `${GITHUB.imagesDir}/${stamp}-${safe}`;
  const existing = await readFile(path, token);
  const r = await writeFile(path, btoa(bin), `image: ${path}`, token, existing.data?.sha, true);
  if (!r.ok) return { ok: false, status: r.status, error: r.error };
  onProgress?.(100);
  const base = (baseUrl ?? import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
  return { ok: true, status: 200, data: { path, url: `${base}/images/${stamp}-${safe}` } };
}

/** 封面文件上限：压缩失败时也允许原图走 Git Data API；普通文章插图仍用上面的 950KB 通道。 */
const COVER_LIMIT = 12 * 1024 * 1024;
const COVER_MAX_EDGE = 1400;
const COVER_TARGET_BYTES = 900 * 1024;

interface EncodedCover {
  bytes: Uint8Array;
  ext: string;
  mime: string;
}

const bytesFromBlob = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

/** 不依赖库的短内容指纹：封面文件名用它区分内容，同时避免同名文件互相覆盖/缓存旧图。 */
const shortHash = async (bytes: Uint8Array) => {
  const view = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', view);
    return Array.from(new Uint8Array(digest, 0, 4), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    h ^= bytes[i]!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
};

const canvasToBlob = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

/**
 * 把封面压成适合网页的尺寸，解决"原图太大上传失败/打开慢/加载不出来"。
 *
 * - 只缩小，不裁切：保留 Bangumi 封面原始比例；
 * - 输出 WebP（支持透明），尽量控制在 900 KB 内；画布不可用/图片损坏/动图则原样保留；
 * - 任何失败都退化为原文件，不阻断上传。
 */
async function encodeCover(file: File): Promise<EncodedCover> {
  const original = async (): Promise<EncodedCover> => ({
    bytes: await bytesFromBlob(file),
    ext: (file.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png',
    mime: file.type || 'image/png',
  });

  if (typeof document === 'undefined' || file.type === 'image/gif') return original();

  let source: ImageBitmap | HTMLImageElement | null = null;
  let objectUrl = '';
  try {
    let width = 0;
    let height = 0;
    if (typeof createImageBitmap === 'function') {
      source = await createImageBitmap(file);
      width = source.width;
      height = source.height;
    } else {
      objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.decoding = 'async';
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('图片解码失败'));
        img.src = objectUrl;
      });
      source = img;
      width = img.naturalWidth;
      height = img.naturalHeight;
    }
    if (!width || !height) return original();

    // 小图且体积很小时不必重编码，保留原始画质。
    if (width <= COVER_MAX_EDGE && height <= COVER_MAX_EDGE && file.size <= 500 * 1024) {
      return original();
    }

    let canvas = document.createElement('canvas');
    const draw = (maxEdge: number) => {
      const scale = Math.min(1, maxEdge / Math.max(width, height));
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('画布不可用');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source as CanvasImageSource, 0, 0, w, h);
    };

    for (const edge of [COVER_MAX_EDGE, 1100, 800]) {
      canvas = document.createElement('canvas');
      draw(edge);
      for (const quality of [0.86, 0.78, 0.7]) {
        const blob = await canvasToBlob(canvas, 'image/webp', quality);
        if (blob && blob.size > 0 && blob.size <= COVER_TARGET_BYTES) {
          return { bytes: await bytesFromBlob(blob), ext: 'webp', mime: 'image/webp' };
        }
      }
    }
    return original();
  } catch {
    return original();
  } finally {
    if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) source.close();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

/**
 * 上传番剧封面：压缩 → 唯一文件名 → Git Data API。
 *
 * 和普通 uploadImage 的区别：
 *   1. 不再受 Contents API 的 1 MB 限制（Git Data API 单文件上限大得多）；
 *   2. 文件名带内容指纹，新封面不会覆盖旧图，也不会被 GitHub Pages/CDN 的旧缓存命中；
 *   3. 固定放到 public/images/covers/，与文章插图分开，构建后路径稳定。
 */
export async function uploadCover(
  file: File,
  token: string,
  onProgress?: (pct: number) => void,
  baseUrl?: string,
): Promise<ApiResult<{ path: string; url: string }>> {
  if (!file.type.startsWith('image/')) {
    return { ok: false, status: 415, error: '请选择图片文件（JPG / PNG / WebP / GIF）。' };
  }
  if (file.size > COVER_LIMIT) {
    const mb = (file.size / 1024 / 1024).toFixed(1);
    return {
      ok: false,
      status: 413,
      error: `封面 ${mb} MB，超过 ${Math.round(COVER_LIMIT / 1024 / 1024)} MB 上限。请先压到 2 MB 以内再上传。`,
    };
  }

  onProgress?.(15);
  const encoded = await encodeCover(file);
  onProgress?.(45);
  const stamp = new Date().toISOString().slice(0, 10);
  const hash = await shortHash(encoded.bytes);
  const name = `cover-${stamp}-${hash}.${encoded.ext}`;
  const path = `${GITHUB.imagesDir}/covers/${name}`;

  onProgress?.(60);
  const r = await uploadViaGitData(encoded.bytes, path, `cover: ${name}`, token);
  if (!r.ok) return { ok: false, status: r.status, error: r.error };
  onProgress?.(100);

  const base = (baseUrl ?? import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
  return { ok: true, status: 200, data: { path, url: `${base}/images/covers/${name}` } };
}

/**
 * 从外部图片网址（例如 Bangumi 封面）抓取并转存进仓库。
 * 只在后台当前浏览器里请求；Bangumi 图床带 CORS 允许跨域读取。
 * 请求失败时不影响"本地选图上传"这条主路径。
 */
export async function importCoverFromUrl(
  url: string,
  token: string,
  onProgress?: (pct: number) => void,
  baseUrl?: string,
): Promise<ApiResult<{ path: string; url: string }>> {
  const raw = url.trim();
  if (!/^https?:\/\//i.test(raw)) {
    return { ok: false, status: 400, error: '封面网址需要以 http:// 或 https:// 开头。' };
  }
  try {
    onProgress?.(5);
    const res = await fetch(raw, { mode: 'cors', credentials: 'omit' });
    if (!res.ok) return { ok: false, status: res.status, error: `抓取图片失败：HTTP ${res.status}` };
    const type = (res.headers.get('content-type') || '').split(';')[0]!.trim().toLowerCase();
    if (!type.startsWith('image/')) {
      return { ok: false, status: 415, error: '这个网址返回的不是图片（可能是网页或防盗链响应）。' };
    }
    const blob = await res.blob();
    if (blob.size > COVER_LIMIT) {
      return { ok: false, status: 413, error: '远程图片超过 12 MB，请换一张更小的封面。' };
    }
    const fallbackName = decodeURIComponent(new URL(raw).pathname.split('/').pop() || 'cover.jpg');
    const file = new File([blob], fallbackName, { type });
    return uploadCover(file, token, onProgress, baseUrl);
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error:
        `读取远程图片失败：${err instanceof Error ? err.message : '网络错误'}。` +
        '可以先在浏览器打开图片并保存，再用「换封面」上传。',
    };
  }
}

/** 仓库里已有的图片（供"插入图片"选择）：含普通插图与 covers/ 下压缩后的封面/正文图。 */
export async function listImages(token: string): Promise<ApiResult<TreeEntry[]>> {
  const [root, covers] = await Promise.all([
    listDir(GITHUB.imagesDir, token),
    listDir(`${GITHUB.imagesDir}/covers`, token),
  ]);
  if (!root.ok && !covers.ok) return root;
  const data: TreeEntry[] = [
    ...(covers.ok && covers.data ? covers.data.map((e) => ({ ...e, name: `covers/${e.name}` })) : []),
    ...(root.ok && root.data ? root.data : []),
  ];
  return { ok: true, status: 200, data };
}
