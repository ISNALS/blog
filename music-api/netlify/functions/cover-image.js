'use strict';

/**
 * 封面图片代理：支持豆瓣（doubanio.com）与 Bangumi（bgm.tv）图片域。
 * 上游图床需要各自的 Referer，浏览器直接 fetch 也可能被防盗链拦；
 * 这里只允许这两类图片域名，避免成为任意 URL 代理（SSRF）。
 */
const { corsHeaders, jsonResponse } = require('../lib/http.js');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const MAX_BYTES = 8 * 1024 * 1024;

function headersOf(event) {
  const out = {};
  for (const [key, value] of Object.entries(event.headers || {})) out[key.toLowerCase()] = value;
  return out;
}

exports.handler = async (event) => {
  const headers = headersOf(event);
  const origin = headers.origin;
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: corsHeaders(origin), body: '' };
  }
  if (event.httpMethod !== 'GET') {
    return jsonResponse(405, { error: 'METHOD_NOT_ALLOWED' }, origin);
  }

  let target;
  try {
    target = new URL(String(event.queryStringParameters && event.queryStringParameters.url ? event.queryStringParameters.url : ''));
  } catch {
    return jsonResponse(400, { error: 'INVALID_URL' }, origin);
  }
  const isBangumi = /(^|\.)bgm\.tv$/i.test(target.hostname);
  const isDouban = /(^|\.)doubanio\.com$/i.test(target.hostname);
  if (target.protocol !== 'https:' || (!isBangumi && !isDouban)) {
    return jsonResponse(400, { error: 'URL_NOT_ALLOWED', message: '只允许 doubanio.com 或 bgm.tv 的封面图片' }, origin);
  }

  try {
    const res = await fetch(target.href, {
      headers: {
        accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
        referer: isBangumi ? 'https://bgm.tv/' : 'https://movie.douban.com/',
        'user-agent': UA,
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`douban image HTTP ${res.status}`);
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!type.startsWith('image/')) {
      return jsonResponse(415, { error: 'NOT_IMAGE', message: '上游返回的不是图片' }, origin);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) {
      return jsonResponse(413, { error: 'IMAGE_TOO_LARGE' }, origin);
    }
    return {
      statusCode: 200,
      headers: {
        'content-type': type,
        'cache-control': 'public, max-age=86400',
        ...corsHeaders(origin),
      },
      body: buf.toString('base64'),
      isBase64Encoded: true,
    };
  } catch (error) {
    console.error('[cover-image] fetch failed:', error && error.message ? error.message : 'unknown');
    return jsonResponse(502, { error: 'UPSTREAM_ERROR', message: '封面图片读取失败' }, origin);
  }
};
