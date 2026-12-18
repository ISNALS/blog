/** Meting API / APlayer 的纯数据适配：可在浏览器、Node 单测和 SSR 中复用。 */

export interface MetingTrack {
  name: string;
  artist: string;
  url: string;
  pic: string;
  lrc: string;
}

const safeHttpUrl = (value: unknown, base?: string): string => {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw) return '';
  try {
    const url = base ? new URL(raw, base) : new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
};

/** 生成 APlayer 前端请求 Meting 歌单的地址；apiBase 不是 http/https 时返回空串。 */
export function buildMetingPlaylistUrl(apiBase: string, playlistId: string): string {
  const id = playlistId.trim();
  if (!/^\d+$/.test(id)) return '';
  try {
    const url = new URL(apiBase.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    url.searchParams.set('server', 'netease');
    url.searchParams.set('type', 'playlist');
    url.searchParams.set('id', id);
    return url.toString();
  } catch {
    return '';
  }
}

/**
 * 兼容 Meting-API / MetingJS 常见两种响应：
 *   - `[{ name, artist, url, pic, lrc }]`
 *   - `{ data: [...] }`
 * 只保留 http/https 音频地址；字段名兼容 APlayer 的 title/author/cover。
 */
export function normalizeMetingPlaylist(raw: unknown, apiBase?: string): MetingTrack[] {
  let rows: unknown[] | null = null;
  if (Array.isArray(raw)) rows = raw;
  else if (raw && typeof raw === 'object') {
    const data = (raw as { data?: unknown }).data;
    if (Array.isArray(data)) rows = data;
  }
  if (!rows) return [];

  const out: MetingTrack[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const item = row as Record<string, unknown>;
    const url = safeHttpUrl(item.url, apiBase);
    if (!url) continue;

    const name = String(item.name ?? item.title ?? '').trim() || '未命名';
    const artistRaw = item.artist ?? item.author ?? '';
    const artist = Array.isArray(artistRaw)
      ? artistRaw.map((v) => String(v)).join(' / ')
      : String(artistRaw ?? '').trim();

    out.push({
      name,
      artist,
      url,
      pic: safeHttpUrl(item.pic, apiBase) || safeHttpUrl(item.cover, apiBase),
      lrc: safeHttpUrl(item.lrc, apiBase),
    });
  }
  return out;
}
