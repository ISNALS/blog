/**
 * 「关于我」的收藏清单：看过的番剧、在听的网易云歌单。
 *
 * 数据存在 `public/shelf.json`，而不是内容集合（content collection）里，
 * 原因是这份数据要**同时**被两边读：
 *   · 构建期（首页渲染出列表）
 *   · 运行时（Admin 面板通过 GitHub API 直接读写这个文件）
 * 放在 public/ 下天然就有一个可访问的 URL，面板读写也不经过构建，改完刷新即见。
 *
 * 图片只存**路径或外链**，文件本体在 public/images 里。封面优先走站内路径：
 * 外链图床会防盗链、换域名或清缓存，站内文件不会。
 *
 * 音乐只接网易云官方外链播放器：
 * `neteasePlaylistId` 指向账号里的一个**公开**歌单。网易云的「我喜欢的音乐」
 * 是受登录保护的特殊歌单，静态站点拿不到访客的登录态，所以不能直接嵌；
 * 站主需要在账号里建一个公开歌单，把喜欢的歌放进去，再把歌单 ID 填到后台。
 */
import rawShelf from '../../public/shelf.json';

export interface ShelfItem {
  /** 条目标题 */
  title: string;
  /** 副标题：番剧可填放送年份 */
  sub?: string;
  /** 封面：仓库内路径（/blog/images/x.jpg）或外链 URL */
  cover?: string;
  /** 评分/推荐度（1–5），可选，用星号显示 */
  stars?: number;
  /** 一句短评 */
  note?: string;
}

export interface Shelf {
  /** 这一段的小标题与说明，可在面板里改 */
  animeTitle: string;
  animeNote: string;
  anime: ShelfItem[];
  musicTitle: string;
  musicNote: string;
  /** 网易云公开歌单 ID（也接受粘贴完整歌单链接，渲染时会提取 ID） */
  neteasePlaylistId: string;
  /**
   * 自建 Meting API 的完整地址，例如 https://music-api.example.com/api/meting
   * 留空时播放器走网易云官方 iframe（无会员曲目）；
   * 填写后走 APlayer + 自建 API，由服务端环境变量里的账号 Cookie 解锁会员曲目。
   */
  musicApiBase: string;
}

export const EMPTY_SHELF: Shelf = {
  animeTitle: '看过的番',
  animeNote: '',
  anime: [],
  musicTitle: '我喜欢的音乐',
  musicNote: '',
  neteasePlaylistId: '',
  musicApiBase: '',
};

/** shelf.json 的仓库内路径（面板读写用） */
export const SHELF_PATH = 'public/shelf.json';

/** 站点上的可访问路径（构建期 fetch 用）。带 base，所以是 /blog/shelf.json */
export const shelfUrl = (base: string) => `${base.replace(/\/$/, '')}/shelf.json`;

/**
 * 从「歌单 ID / 完整链接 / 分享文本」里提取网易云歌单 ID。
 * 支持：
 *   - 3778678
 *   - https://music.163.com/#/playlist?id=3778678
 *   - https://music.163.com/playlist/3778678/123456
 *   - 分享文本里带 id=3778678 的 URL
 * 提取不到时返回空串；播放器不会渲染无效地址。
 */
export function normalizeNeteasePlaylistId(value: unknown): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value !== 'string') return '';
  const s = value.trim();
  if (!s) return '';
  if (/^\d+$/.test(s)) return s;
  const query = /(?:[?&#]|\b)id=(\d+)/.exec(s);
  if (query) return query[1]!;
  const path = /\/playlist\/(\d+)/.exec(s);
  if (path) return path[1]!;
  return '';
}

/** 网易云官方外链播放器地址：type=0 是歌单，auto=0 不自动播放 */
export function neteasePlaylistEmbedUrl(value: unknown, height = 430): string {
  const id = normalizeNeteasePlaylistId(value);
  if (!id) return '';
  return `https://music.163.com/outchain/player?type=0&id=${id}&auto=0&height=${height}`;
}

/** 校验后台填写的 Meting API 地址；接受 http/https，去掉末尾斜杠；非法时返回空串。 */
export function normalizeMusicApiBase(value: unknown): string {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    return url.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/**
 * 把清单里的资源地址统一成页面可直接使用的 URL。
 * 兼容三种写法：
 *   - 站外 https:// / // / data:
 *   - 已带 base 的 /blog/images/x.png
 *   - 漏了 base 的 /images/x.png 或 images/x.png（旧数据/手工填写常见）
 */
export function resolveMediaUrl(url: string | undefined, base: string): string {
  const value = (url ?? '').trim();
  if (!value) return '';
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) return value;
  const prefix = base.replace(/\/$/, '');
  if (value.startsWith('/')) {
    if (prefix && (value === prefix || value.startsWith(`${prefix}/`))) return value;
    return `${prefix}${value}`;
  }
  return `${prefix}/${value.replace(/^\/+/, '')}`;
}

/** 容错解析：字段缺了就补默认值，坏数据不该让整个首页挂掉 */
export function normalizeShelf(raw: unknown): Shelf {
  const o = (raw ?? {}) as Partial<Shelf>;
  const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
  const items = Array.isArray(o.anime) ? o.anime : [];
  return {
    animeTitle: str(o.animeTitle, EMPTY_SHELF.animeTitle),
    animeNote: str(o.animeNote),
    anime: items
      .filter((i): i is ShelfItem => !!i && typeof (i as ShelfItem).title === 'string')
      .map((i) => ({
        title: i.title,
        sub: str(i.sub),
        cover: str(i.cover),
        stars: typeof i.stars === 'number' ? Math.min(5, Math.max(1, Math.round(i.stars))) : undefined,
        note: str(i.note),
      })),
    musicTitle: str(o.musicTitle, EMPTY_SHELF.musicTitle),
    musicNote: str(o.musicNote),
    neteasePlaylistId: normalizeNeteasePlaylistId(o.neteasePlaylistId),
    musicApiBase: normalizeMusicApiBase(o.musicApiBase),
  };
}

/**
 * 构建期读取。
 *
 * 刻意用 `import` 而不是运行时 fetch：Astro 会在构建期把 JSON 直接打进来，
 * 于是首页的列表是**静态 HTML**——没有加载闪动、不依赖额外请求、
 * 也不会有"JS 挂了列表就空着"的问题。代价是改完清单要等一次重建（本来也要）。
 */
export const loadShelf = (): Shelf => normalizeShelf(rawShelf);
