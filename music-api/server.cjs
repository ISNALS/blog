'use strict';

/** 本地 / VPS / Docker 运行入口。Vercel 直接使用 api/meting.js。 */
const http = require('node:http');
const handler = require('./api/meting.js');

const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || '127.0.0.1';

const server = http.createServer((req, res) => {
  Promise.resolve(handler(req, res)).catch((error) => {
    console.error('[music-api] unhandled', error && error.message ? error.message : 'unknown error');
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'INTERNAL_ERROR' }));
    } else {
      res.end();
    }
  });
});

server.listen(port, host, () => {
  console.log(`[music-api] listening on http://${host}:${port}/api/meting`);
  if (!process.env.NETEASE_COOKIE) {
    console.warn('[music-api] NETEASE_COOKIE is not set: only free tracks can play, VIP songs stay unavailable.');
  }
});
