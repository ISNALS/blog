/** 豆瓣封面搜索客户端：后台只认识 Netlify 的 covers / cover-image 两个代理端点。 */
import { COVERS } from '../consts';

export interface CoverResult {
  id: string;
  title: string;
  subtitle: string;
  year: string;
  image: string;
  url: string;
}

const DOUBAN_IMAGE = /^https:\/\/img\d+\.doubanio\.com\//i;

export function normalizeCoverResults(raw: unknown): CoverResult[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: CoverResult[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const image = typeof row.image === 'string' ? row.image.trim() : '';
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    if (!title || !DOUBAN_IMAGE.test(image)) continue;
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

export async function searchCovers(query: string): Promise<CoverResult[]> {
  const q = query.trim();
  if (!q) return [];
  const res = await fetch(`${COVERS.search}?q=${encodeURIComponent(q)}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`封面搜索失败：HTTP ${res.status}`);
  return normalizeCoverResults(await res.json());
}

/** 拿的是经过 Referer 处理的图片字节，调用方随后可用 uploadCover 压缩并入库。 */
export async function fetchCoverImageFile(result: CoverResult): Promise<File> {
  const res = await fetch(`${COVERS.image}?url=${encodeURIComponent(result.image)}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`封面读取失败：HTTP ${res.status}`);
  const blob = await res.blob();
  if (!blob.type.startsWith('image/')) throw new Error('代理返回的不是图片');
  return new File([blob], `douban-${result.id || 'cover'}.jpg`, { type: blob.type || 'image/jpeg' });
}

export const coverThumbUrl = (result: CoverResult): string =>
  `${COVERS.image}?url=${encodeURIComponent(result.image)}`;
