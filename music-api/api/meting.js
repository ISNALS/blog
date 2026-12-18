'use strict';

/**
 * Meting 兼容的网易云音乐最小 API（Vercel Node Function / 本地 Node 共用）。
 *
 *   GET /api/meting?server=netease&type=playlist&id=<歌单ID>
 *   GET /api/meting?server=netease&type=url&id=<歌曲ID>
 *   GET /api/meting?server=netease&type=lrc&id=<歌曲ID>
 *   GET /api/meting/health
 *
 * 会员账号的 Cookie 只从服务端环境变量 NETEASE_COOKIE 读取，不进入响应。
 * 公开歌单/歌词走网易云公开 GET 接口；取音频地址用 api-enhanced 的 weapi 通道，
 * 因为这两个接口对会员曲目返回的是完整音频还是 30 秒试听，取决于 Cookie 的会员状态。
 */
const ncm = require('@neteasecloudmusicapienhanced/api');

const DEFAULT_ALLOWED_ORIGINS = 'https://isnals.github.io,http://127.0.0.1:4321,http://localhost:4321';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || DEFAULT_ALLOWED_ORIGINS)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const NETEASE_API = 'https://interface3.music.163.com';
// 取链接口走 weapi POST；实测 interface.music.163.com 比 interface3 稳定。
const NETEASE_SONG_API = 'https://interface.music.163.com';
const NETEASE_FALLBACK_HOSTS = [
  NETEASE_API,
  'https://interface.music.163.com',
  'https://music.163.com',
];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36';

// 轻量单实例缓存：网易云上游偶发超时，同一歌单/歌词短时间内不重复打上游。
// Vercel 冷启动后缓存会消失，这是可接受的（只是加速，不是数据源）。
const CACHE_LIMIT = 200;
const cache = new Map();
function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expires) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}
function cacheSet(key, value, ttlMs) {
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(key, { value, expires: Date.now() + ttlMs });
}

function cors(req, res) {
  const origin = req.headers && req.headers.origin;
  if (origin && (ALLOWED_ORIGINS.includes('*') || ALLOWED_ORIGINS.includes(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  } else if (!origin && ALLOWED_ORIGINS.includes('*')) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function json(res, status, body, cache = 'no-store') {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cache);
  res.end(JSON.stringify(body));
}

function toHttps(value) {
  return typeof value === 'string' ? value.replace(/^http:\/\//i, 'https://') : '';
}

function digits(value) {
  return /^\d{1,20}$/.test(value) ? value : '';
}

/** 防止上游请求无限挂起：Vercel/本地都不会把请求一直吊着。 */
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timeout after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** 公开 GET：多入口重试，避开某个网易云接入域名在当前网络下抽风。 */
async function neteaseGet(pathname, timeoutMs = 9_000) {
  let lastError = null;
  for (let round = 0; round < 2; round += 1) {
    for (const host of NETEASE_FALLBACK_HOSTS) {
      try {
        const res = await fetch(`${host}${pathname}`, {
          headers: {
            accept: 'application/json, text/plain, */*',
            referer: 'https://music.163.com/',
            'user-agent': UA,
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data && data.code && data.code !== 200) throw new Error(`netease code ${data.code}`);
        return data;
      } catch (error) {
        lastError = error;
      }
    }
  }
  throw lastError || new Error('netease GET failed');
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** 把翻译合并到原文同时间戳的行上，APlayer 的 LRC 面板可直接显示。 */
function mergeLyrics(lrc, translated) {
  const original = typeof lrc === 'string' ? lrc.trim() : '';
  const trans = typeof translated === 'string' ? translated.trim() : '';
  if (!original || !trans) return original;

  const map = new Map();
  const timeRe = /^\[(\d{1,3}:\d{2}(?:[.:]\d{1,3})?)\](.*)$/;
  for (const line of trans.split(/\r?\n/)) {
    const m = timeRe.exec(line.trim());
    if (m && m[2]) map.set(m[1], m[2].trim());
  }
  if (map.size === 0) return original;

  return original
    .split(/\r?\n/)
    .map((line) => {
      const m = timeRe.exec(line);
      if (!m) return line;
      const tr = map.get(m[1]);
      return tr ? `[${m[1]}]${m[2]} / ${tr}` : line;
    })
    .join('\n');
}

async function handlePlaylist(id, base, res) {
  const cacheKey = `playlist:${id}`;
  const cachedSongs = cacheGet(cacheKey);
  if (Array.isArray(cachedSongs)) {
    return json(res, 200, formatTracks(cachedSongs, base), 'public, max-age=60');
  }

  // v6 详情通常只带前 10 首，但 trackIds 是全量；按 150 首一批取歌曲详情，
  // 对应 Meting 社区常见的“trackIds → song/detail 批量”路线。
  const detail = await withTimeout(
    neteaseGet(`/api/v6/playlist/detail?id=${id}&n=100000`),
    22_000,
    'playlist_detail',
  );
  const playlist = detail && detail.playlist;
  if (!playlist) {
    return json(res, 502, { error: 'PLAYLIST_UNAVAILABLE', message: '歌单读取失败' });
  }

  const trackIds = Array.isArray(playlist.trackIds)
    ? playlist.trackIds.map((t) => t && t.id).filter(Boolean)
    : [];
  let songs = Array.isArray(playlist.tracks) ? playlist.tracks : [];
  if (trackIds.length > songs.length) {
    songs = [];
    for (const ids of chunk(trackIds, 150)) {
      const c = encodeURIComponent(JSON.stringify(ids.map((trackId) => ({ id: trackId }))));
      const data = await withTimeout(
        neteaseGet(`/api/v3/song/detail?c=${c}`),
        18_000,
        'song_detail',
      );
      if (Array.isArray(data.songs)) songs.push(...data.songs);
    }
  }

  if (songs.length === 0) {
    return json(res, 404, { error: 'EMPTY_PLAYLIST', message: '歌单为空' });
  }
  cacheSet(cacheKey, songs, 5 * 60 * 1000);
  return json(res, 200, formatTracks(songs, base), 'public, max-age=60');
}

/** 把网易云歌曲对象转成 Meting/APlayer 数组；base 取决于本次请求的部署域名。 */
function formatTracks(songs, base) {
  return songs
    .filter((song) => song && song.id)
    .map((song) => {
      const artists = Array.isArray(song.ar)
        ? song.ar.map((a) => a && a.name).filter(Boolean).join(' / ')
        : '';
      const pic = song.al && song.al.picUrl ? `${toHttps(song.al.picUrl)}?param=300y300` : '';
      return {
        name: song.name || '未命名',
        artist: artists,
        url: `${base}?server=netease&type=url&id=${song.id}`,
        pic,
        lrc: `${base}?server=netease&type=lrc&id=${song.id}`,
      };
    });
}

async function handleUrl(id, cookie, res) {
  // 经典 weapi 取链。会员 Cookie 在这里进入请求；不完整试听不返回给播放器，
  // 避免会员失效时只悄悄播 30/45 秒却看起来像播放器坏了。
  // 总预算压到约 8 秒，给 Netlify 免费函数默认 10 秒超时留余量。
  const startedAt = Date.now();
  const attempts = [
    // weapi 经典通道：实测 interface.music.163.com 最稳。
    () => ncm.song_url({ id, br: 320000, cookie, domain: NETEASE_SONG_API, timeout: 6_000 }),
    // 新版通道作为快速失败后的补充；剩余时间不够就不发。
    () => ncm.song_url_v1({ id, level: 'exhigh', cookie, domain: NETEASE_SONG_API, timeout: 5_000 }),
  ];

  let full = '';
  let trial = '';
  for (const attempt of attempts) {
    if (Date.now() - startedAt > 5_000) break;
    try {
      const result = await withTimeout(attempt(), 6_500, 'song_url');
      const item = result && result.body && result.body.data && result.body.data[0];
      if (!item || !item.url) continue;
      if (!item.freeTrialInfo) {
        full = item.url;
        break;
      }
      if (!trial) trial = item.url;
    } catch {
      /* 换下一条通道；最终没有完整地址时统一返回明确错误 */
    }
  }

  if (full) {
    res.statusCode = 302;
    res.setHeader('Location', toHttps(full));
    res.setHeader('Cache-Control', 'no-store');
    res.end();
    return;
  }
  if (trial) {
    return json(res, 403, {
      error: 'VIP_REQUIRED',
      message: '当前服务端登录态不能完整播放这首会员歌曲，请检查 NETEASE_COOKIE 是否有效且账号为会员',
    });
  }
  return json(res, 404, {
    error: 'NO_AUDIO_URL',
    message: '这首歌曲暂时没有可用播放地址（可能版权受限或需要有效的会员登录态）',
  });
}

async function handleLrc(id, res) {
  const cacheKey = `lrc:${id}`;
  let merged = cacheGet(cacheKey);
  if (typeof merged !== 'string') {
    const data = await withTimeout(
      neteaseGet(`/api/song/lyric?id=${id}&lv=-1&tv=-1&rv=-1&kv=-1`),
      16_000,
      'lyric',
    );
    const lrc = data && data.lrc && data.lrc.lyric ? data.lrc.lyric : '';
    const tlyric = data && data.tlyric && data.tlyric.lyric ? data.tlyric.lyric : '';
    merged = mergeLyrics(lrc, tlyric);
    cacheSet(cacheKey, merged, 10 * 60 * 1000);
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=1800');
  res.end(merged);
}

async function handler(req, res) {
  cors(req, res);
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (req.method !== 'GET') {
    return json(res, 405, { error: 'METHOD_NOT_ALLOWED' });
  }

  const requestUrl = new URL(req.url || '/', 'http://localhost');

  if (requestUrl.pathname.endsWith('/health')) {
    return json(res, 200, { ok: true, service: 'blog-music-api' });
  }

  const server = requestUrl.searchParams.get('server') || 'netease';
  const type = requestUrl.searchParams.get('type') || 'playlist';
  const id = digits((requestUrl.searchParams.get('id') || '').trim());
  if (server !== 'netease') {
    return json(res, 400, { error: 'UNSUPPORTED_SERVER', message: '只支持 server=netease' });
  }
  if (!id) {
    return json(res, 400, { error: 'INVALID_ID', message: 'id 必须是数字（歌单 ID 或歌曲 ID）' });
  }

  const cookie = process.env.NETEASE_COOKIE || '';
  // Vercel/反向代理带 x-forwarded-proto；本地 http.createServer 没有这个头，
  // 所以按连接是否加密判断，避免本地把子地址拼成 https://127.0.0.1。
  const proto = (req.headers['x-forwarded-proto'] || (req.socket && req.socket.encrypted ? 'https' : 'http'))
    .toString()
    .split(',')[0]
    .trim();
  const host = req.headers.host || 'localhost';
  const base = `${proto}://${host}${requestUrl.pathname}`;

  try {
    if (type === 'playlist') return await handlePlaylist(id, base, res);
    if (type === 'url') return await handleUrl(id, cookie, res);
    if (type === 'lrc') return await handleLrc(id, res);
    return json(res, 400, { error: 'UNSUPPORTED_TYPE', message: '只支持 playlist / url / lrc' });
  } catch (error) {
    // 只记录阶段与错误消息，绝不打印 Cookie。
    console.error('[music-api]', type, id, error && error.message ? error.message : 'unknown error');
    return json(res, 502, { error: 'UPSTREAM_ERROR', message: '网易云接口请求失败，请稍后重试' });
  }
}

module.exports = handler;
