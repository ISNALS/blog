'use strict';

/** Netlify 函数共用：CORS 与 JSON 响应。 */

const DEFAULT_ALLOWED_ORIGINS = 'https://isnals.github.io';

function allowedOrigins() {
  return (process.env.ALLOWED_ORIGINS || DEFAULT_ALLOWED_ORIGINS)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function originAllowed(origin) {
  if (!origin) return false;
  const list = allowedOrigins();
  if (list.includes('*') || list.includes(origin)) return true;
  try {
    const url = new URL(origin);
    // 本地开发端口不固定，允许 loopback 的任意端口；公网仍需显式列在 ALLOWED_ORIGINS。
    return (url.hostname === '127.0.0.1' || url.hostname === 'localhost') && /^https?:$/.test(url.protocol);
  } catch {
    return false;
  }
}

function corsHeaders(origin) {
  const headers = {
    'access-control-allow-methods': 'GET,OPTIONS',
    'access-control-allow-headers': 'Content-Type',
    vary: 'Origin',
  };
  if (originAllowed(origin)) headers['access-control-allow-origin'] = origin;
  return headers;
}

function jsonResponse(status, body, origin, extraHeaders = {}) {
  return {
    statusCode: status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...corsHeaders(origin),
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  };
}

module.exports = { corsHeaders, jsonResponse };
