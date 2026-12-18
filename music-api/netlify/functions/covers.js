'use strict';

/**
 * 豆瓣影视/动画条目搜索代理（国内直连源）。
 * 浏览器直接请求 movie.douban.com/j/subject_suggest 会被 CORS 拦，所以由 Netlify 转发。
 * 返回字段裁剪为：{ id, title, subtitle, year, image, url }。
 */
const { corsHeaders, jsonResponse } = require('../lib/http.js');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const DOUBAN_IMAGE = /^https:\/\/img\d+\.doubanio\.com\//i;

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

  const q = String(event.queryStringParameters && event.queryStringParameters.q ? event.queryStringParameters.q : '')
    .trim();
  if (!q || q.length > 60) {
    return jsonResponse(400, { error: 'INVALID_QUERY', message: '搜索词应为 1–60 个字符' }, origin);
  }

  try {
    const res = await fetch(`https://movie.douban.com/j/subject_suggest?q=${encodeURIComponent(q)}`, {
      headers: {
        accept: 'application/json',
        referer: 'https://movie.douban.com/',
        'user-agent': UA,
      },
      signal: AbortSignal.timeout(8500),
    });
    if (!res.ok) throw new Error(`douban HTTP ${res.status}`);
    const raw = await res.json();
    const rows = Array.isArray(raw) ? raw : [];
    const items = rows
      .map((row) => ({
        id: String(row.id || ''),
        title: String(row.title || '').trim(),
        subtitle: String(row.sub_title || '').trim(),
        year: String(row.year || '').trim(),
        image: String(row.img || '').trim(),
        url: String(row.url || '').trim(),
      }))
      .filter((row) => row.title && DOUBAN_IMAGE.test(row.image))
      .slice(0, 12);

    return {
      statusCode: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'public, max-age=300',
        ...corsHeaders(origin),
      },
      body: JSON.stringify(items),
    };
  } catch (error) {
    console.error('[covers] douban search failed:', error && error.message ? error.message : 'unknown');
    return jsonResponse(502, { error: 'UPSTREAM_ERROR', message: '豆瓣搜索暂时不可用' }, origin);
  }
};
