'use strict';

/**
 * Bangumi 动画条目搜索代理（无 Key）。
 * POST https://api.bgm.tv/v0/search/subjects，只取 type=2（动画）。
 * 由 Netlify 服务端转发，国内浏览器不需要直连 api.bgm.tv；
 * 请求失败/超时/空结果时由前端自动回退到豆瓣 /api/covers。
 */
const { corsHeaders, jsonResponse } = require('../lib/http.js');

const UA = 'blog-cover-search/1.0 (https://github.com/ISNALS/blog)';
const COVER_IMAGE = /^https:\/\/[a-z0-9-]+\.bgm\.tv\//i;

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
    const res = await fetch('https://api.bgm.tv/v0/search/subjects?limit=12', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'user-agent': UA,
      },
      body: JSON.stringify({ keyword: q, filter: { type: [2] } }),
      signal: AbortSignal.timeout(8500),
    });
    if (!res.ok) throw new Error(`bangumi HTTP ${res.status}`);
    const raw = await res.json();
    const rows = raw && Array.isArray(raw.data) ? raw.data : [];
    const items = rows
      .map((row) => {
        const images = row && row.images && typeof row.images === 'object' ? row.images : {};
        const image = String(images.large || images.common || images.medium || images.small || '').trim();
        const name = String(row.name || '').trim();
        const nameCn = String(row.name_cn || '').trim();
        return {
          id: String(row.id || ''),
          title: nameCn || name,
          subtitle: nameCn && name ? name : '',
          year: String(row.date || '').slice(0, 4),
          image,
          url: row.id ? `https://bgm.tv/subject/${row.id}` : '',
        };
      })
      .filter((row) => row.title && COVER_IMAGE.test(row.image));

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
    console.error('[bangumi-covers] search failed:', error && error.message ? error.message : 'unknown');
    return jsonResponse(502, { error: 'UPSTREAM_ERROR', message: 'Bangumi 搜索暂时不可用' }, origin);
  }
};
