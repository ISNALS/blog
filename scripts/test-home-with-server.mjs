/**
 * 起静态服务器 → 跑首页/收藏栏/网易云歌单播放器功能测试 → 关服务器。
 *
 * 测试读取 dist/ 的真实构建产物；未绑定网易云歌单 ID 时验证"不渲染空播放器"，
 * 绑定 ID 时验证官方 iframe 的懒加载与展开/收起状态。
 *
 *   node scripts/test-home-with-server.mjs
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PORT = 4519;
const BASE = `http://127.0.0.1:${PORT}/blog`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(process.execPath, [join(HERE, 'serve-dist.mjs'), String(PORT)], {
  cwd: ROOT,
  stdio: 'ignore',
});

async function waitUp() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const r = await fetch(`${BASE}/`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await sleep(200);
  }
  return false;
}

const runOnce = () =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [join(HERE, 'test-home.mjs'), BASE], {
      cwd: ROOT,
      stdio: 'inherit',
    });
    child.on('close', (c) => resolve(c ?? 1));
  });

try {
  if (!(await waitUp())) {
    console.error(`本地服务器未就绪（${BASE}），先跑 npm run build`);
    process.exitCode = 2;
  } else {
    process.exitCode = await runOnce();
  }
} finally {
  server.kill();
  await sleep(200);
}
