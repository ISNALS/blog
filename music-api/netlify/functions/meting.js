'use strict';

/**
 * Netlify Functions 适配层：把 event 转成现有 Node 风格 handler 所需的 req/res。
 * 业务逻辑完全复用 ../../api/meting.js，避免 Vercel / Netlify 两套实现漂移。
 */
const handler = require('../../api/meting.js');

exports.handler = async (event) => {
  const headers = {};
  for (const [key, value] of Object.entries(event.headers || {})) {
    headers[key.toLowerCase()] = value;
  }

  const proto = headers['x-forwarded-proto'] || 'https';
  const host = headers.host || 'localhost';
  let url = event.rawUrl;
  if (!url) {
    const query = event.rawQuery ? `?${event.rawQuery}` : '';
    url = `${proto}://${host}${event.path || '/.netlify/functions/meting'}${query}`;
  }

  const resHeaders = {};
  let body = '';
  const res = {
    statusCode: 200,
    setHeader(name, value) {
      resHeaders[name.toLowerCase()] = value;
    },
    getHeader(name) {
      return resHeaders[name.toLowerCase()];
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        body = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      }
    },
  };

  const req = {
    method: event.httpMethod || 'GET',
    url,
    headers,
    socket: { encrypted: proto === 'https' },
  };

  try {
    await handler(req, res);
  } catch (error) {
    // 只记录消息，不打印 Cookie。
    console.error('[music-api/netlify]', error && error.message ? error.message : 'unknown error');
    return {
      statusCode: 502,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      body: JSON.stringify({ error: 'UPSTREAM_ERROR', message: '音乐 API 请求失败' }),
    };
  }

  return {
    statusCode: res.statusCode,
    headers: resHeaders,
    body,
  };
};
