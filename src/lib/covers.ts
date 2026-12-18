/** 封面搜索：Bangumi 优先，失败/零结果自动回退豆瓣；图片统一走 Netlify 代理。 */
import { COVERS } from '../consts';

export type CoverSource = 'bangumi' | 'douban';

export interface CoverResult {
  id: string;
  title: string;
  subtitle: string;
  year: string;
  image: string;
  url: string;
}

export interface CoverSearchResult {
  source: CoverSource;
  /** true 表示 Bangumi 失败/无结果，已自动切换到豆瓣 */
  fallback: boolean;
  items: CoverResult[];
}

const COVER_IMAGE = /^https:\/\/(?:img\d+\.doubanio\.com|[a-z0-9-]+\.bgm\.tv)\//i;

export function normalizeCoverResults(raw: unknown): CoverResult[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: CoverResult[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const image = typeof row.image === 'string' ? row.image.trim() : '';
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    if (!title || !COVER_IMAGE.test(image)) continue;
    const id = String(row.id ?? '').trim();
    const key = id || image;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id,
      title,
      subtitle: typeof row.subtitle === 'string' ? row.subtitle.trim() : '',
      year: typeof row.year === 'string' ? row.year.trim() : '',
      image,
      url: typeof row.url === 'string' ? row.url.trim() : '',
    });
    if (out.length >= 12) break;
  }
  return out;
}

async function fetchCoverList(endpoint: string, query: string, timeoutMs: number): Promise<CoverResult[]> {
  const res = await fetch(`${endpoint}?q=${encodeURIComponent(query)}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return normalizeCoverResults(await res.json());
}

/**
 * 先搜 Bangumi；遇到网络错误、非 2xx、超时或 0 条结果时，自动切到豆瓣。
 * 豆瓣也失败时把错误抛给弹窗显示。
 */
export async function searchCovers(query: string): Promise<CoverSearchResult> {
  const q = query.trim();
  if (!q) return { source: 'bangumi', fallback: false, items: [] };

  try {
    const items = await fetchCoverList(COVERS.bangumi, q, 9_000);
    if (items.length > 0) return { source: 'bangumi', fallback: false, items };
  } catch {
    /* Bangumi 超时/接口异常：继续尝试豆瓣 */
  }

  const items = await fetchCoverList(COVERS.douban, q, 10_000);
  return { source: 'douban', fallback: true, items };
}

/** 拿的是经过 Referer 处理的图片字节，调用方随后可用 uploadCover 压缩并入库。 */
export async function fetchCoverImageFile(result: CoverResult): Promise<File> {
  const res = await fetch(`${COVERS.image}?url=${encodeURIComponent(result.image)}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`封面读取失败：HTTP ${res.status}`);
  const blob = await res.blob();
  if (!blob.type.startsWith('image/')) throw new Error('代理返回的不是图片');
  return new File([blob], `cover-${result.id || 'source'}.jpg`, { type: blob.type || 'image/jpeg' });
}

export const coverThumbUrl = (result: CoverResult): string =>
  `${COVERS.image}?url=${encodeURIComponent(result.image)}`;
