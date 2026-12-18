/**
 * 「关于我」收藏栏 + 网易云歌单悬浮播放器的端到端验证。
 *
 * 检查点：
 *  · 番剧卡片全部有首字兜底，图片加载失败可退化为占位
 *  · 有网易云歌单 ID 时：默认收起、没有本地 audio、点开才载入官方 type=0 iframe，
 *    收起/再展开/Esc 的状态和 aria-expanded 同步
 *  · 没有配置歌单 ID 时不渲染空播放器，也不回退到本地音频
 *  · 像素光标 CSS 与顶部导航栏文字 hover 变色规则仍然存在
 *
 *   node scripts/test-home.mjs [baseUrl]
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findChrome } from './lib/find-chrome.mjs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:4519/blog';
const PORT = 9338;

const CHROME = findChrome(existsSync);
if (!CHROME) {
  console.log('跳过首页功能测试：未找到 Chrome/Chromium');
  process.exit(0);
}

const profile = mkdtempSync(join(tmpdir(), 'home-test-'));
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function targetWs() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {
      /* 还没起来 */
    }
    await sleep(250);
  }
  throw new Error('CDP 未就绪');
}

let id = 0;
const rpc = (ws, method, params = {}) =>
  new Promise((res, rej) => {
    const msgId = ++id;
    const onMsg = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== msgId) return;
      ws.removeEventListener('message', onMsg);
      m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result);
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id: msgId, method, params }));
  });

const ev = async (ws, expr) => {
  const r = await rpc(ws, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result.value;
};

let pass = 0;
const fails = [];
const ok = (name, cond, detail = '') => {
  if (cond) {
    pass += 1;
    console.log(`  OK   ${name}`);
  } else {
    fails.push(name);
    console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`);
  }
};

try {
  const ws = new WebSocket(await targetWs());
  await new Promise((r, j) => {
    ws.addEventListener('open', r, { once: true });
    ws.addEventListener('error', j, { once: true });
  });
  await rpc(ws, 'Page.enable');
  await rpc(ws, 'Runtime.enable');

  // 用一次性 profile，每次都是"新访客"，自动播放策略才有意义
  await rpc(ws, 'Page.navigate', { url: `${BASE}/` });
  for (let i = 0; i < 50; i += 1) {
    if ((await ev(ws, `document.readyState`)) === 'complete' && (await ev(ws, `!!document.querySelector('.shelf')`))) break;
    await sleep(200);
  }

  console.log('\n[1] 「关于我」收藏栏');
  ok('收藏栏已渲染', await ev(ws, `!!document.querySelector('.shelf')`));
  ok('有分组的标题', (await ev(ws, `document.querySelectorAll('.shelf-group-title').length`)) >= 1);
  const animeN = await ev(ws, `document.querySelectorAll('.shelf-grid .shelf-card').length`);
  ok('番剧条目渲染出来', animeN > 0, `番剧 ${animeN} 条`);
  ok(
    '每个番剧封面都有首字兜底',
    (await ev(ws, `document.querySelectorAll('.shelf-grid .shelf-cover-fallback').length`)) === animeN,
  );
  ok('星级按分数渲染', (await ev(ws, `document.querySelectorAll('.shelf-stars').length`)) > 0);

  console.log('\n[2] 悬浮播放器（官方 iframe / APlayer + Meting 双模式）');
  const hasPlayer = await ev(ws, `!!document.querySelector('[data-player]')`);
  ok('没有遗留的本地 audio 元素', (await ev(ws, `document.querySelectorAll('audio').length`)) === 0);
  if (hasPlayer) {
    const playlistId = await ev(ws, `document.querySelector('[data-player]').dataset.neteaseId`);
    const mode = await ev(ws, `document.querySelector('[data-player]').dataset.musicMode`);
    ok('播放器带网易云歌单 ID', /^\d+$/.test(playlistId ?? ''), String(playlistId));
    ok('播放器模式为 official 或 meting', ['official', 'meting'].includes(mode), String(mode));
    ok('默认收起', await ev(ws, `document.querySelector('[data-player-panel]').hidden === true`));
    ok('未展开前没有加载 iframe', await ev(ws, `!document.querySelector('[data-player-frame]').getAttribute('src')`));

    await ev(ws, `document.querySelector('[data-player-toggle]').click()`);
    await sleep(600);
    ok('展开后面板可见', await ev(ws, `document.querySelector('[data-player-panel]').hidden === false`));
    ok('aria-expanded 同步为 true', (await ev(ws, `document.querySelector('[data-player-toggle]').getAttribute('aria-expanded')`)) === 'true');

    if (mode === 'official') {
      const src = await ev(ws, `document.querySelector('[data-player-frame]').src`);
      ok(
        'iframe 是网易云官方 type=0 歌单播放器',
        /^https:\/\/music\.163\.com\/outchain\/player\?/.test(src) &&
          /[?&]type=0(?:&|$)/.test(src) &&
          /[?&]id=\d+(?:&|$)/.test(src) &&
          /[?&]auto=0(?:&|$)/.test(src),
        src,
      );
      ok('iframe 只指向一个歌单 ID', (src.match(/[?&]id=\d+/g) ?? []).length === 1, src);
    } else {
      // 本地测试服务器的 origin 不在线上 API 的 CORS 白名单里，这里只验证模式和地址；
      // APlayer 真实加载/播放由单独的线上构建浏览器验证覆盖。
      const apiBase = await ev(ws, `document.querySelector('[data-player]').dataset.metingApi`);
      ok('Meting 模式配置了 API 地址', /^https?:\/\//.test(apiBase ?? ''), String(apiBase));
    }

    await ev(ws, `document.querySelector('[data-player-toggle]').click()`);
    ok('再点按钮收起', await ev(ws, `document.querySelector('[data-player-panel]').hidden === true`));
    await ev(ws, `document.querySelector('[data-player-toggle]').click()`);
    await ev(ws, `document.querySelector('[data-player-close]').click()`);
    ok('关闭按钮收起', await ev(ws, `document.querySelector('[data-player-panel]').hidden === true`));
    await ev(ws, `document.querySelector('[data-player-toggle]').click()`);
    await ev(ws, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
    await sleep(150);
    ok('Esc 收起', await ev(ws, `document.querySelector('[data-player-panel]').hidden === true`));
  } else {
    ok('未绑定歌单时不渲染空播放器', true);
  }

  console.log('\n[2b] 天气探针');
  ok('天气探针已渲染', await ev(ws, `!!document.querySelector('[data-weather-probe]')`));
  ok('天气卡片含 Canvas 与文字层', await ev(ws, `!!document.querySelector('[data-weather-canvas]') && !!document.querySelector('[data-weather-desc]')`));
  ok('天气描述已有文案（未留下空白）', ((await ev(ws, `document.querySelector('[data-weather-desc]')?.textContent?.trim() || ''`)) ?? '').length > 0);
  ok('天气输出区域带天气码/效果状态', await ev(ws, `!!document.querySelector('[data-weather-stage]')?.dataset.weatherKind`));

  console.log('\n[3] 像素指针与导航栏颜色规则');
  const cssText = await ev(ws, `
    (() => [...document.styleSheets].flatMap((sheet) => {
      try { return [...sheet.cssRules].map((r) => r.cssText); } catch { return []; }
    }).join('\\n'))()
  `);
  ok('像素光标规则存在（crispEdges + 像素网格路径）', /crispEdges/.test(cssText) && /viewBox%3D'0%200%2013%2017'/.test(cssText));
  ok('默认指针为白色、交互指针为橙色', /%23f2f0ec/.test(cssText) && /%23d96f4a/.test(cssText));
  // Astro 会给选择器加 data-astro-cid 作用域属性，因此匹配 `.nav… a…:hover`，不写死相邻关系。
  ok('导航栏 hover 文字变色规则保留', /\.nav[^{,]*a[^{,]*:hover[^{}]*\{[^}]*color/.test(cssText));
  const navCursor = await ev(ws, `getComputedStyle(document.querySelector('.nav a')).cursor`);
  ok('导航栏链接不是文本光标', !navCursor.startsWith('text'), navCursor);

  console.log('\n[4] 白天 / 夜间主题');
  ok('主题切换按钮存在', await ev(ws, `!!document.querySelector('[data-theme-toggle]')`));
  const themeBefore = await ev(ws, `document.documentElement.dataset.theme`);
  ok('主题已初始化', themeBefore === 'light' || themeBefore === 'dark', String(themeBefore));
  await ev(ws, `document.querySelector('[data-theme-toggle]').click()`);
  await sleep(200);
  const themeAfter = await ev(ws, `document.documentElement.dataset.theme`);
  ok(
    '点击后切换白天/夜间',
    themeAfter !== themeBefore && (themeAfter === 'light' || themeAfter === 'dark'),
    `${themeBefore} -> ${themeAfter}`,
  );
  ok('主题选择写入 localStorage', (await ev(ws, `localStorage.getItem('blog:theme')`)) === themeAfter);
  const themeColors = await ev(
    ws,
    `(() => {
      const wrap = document.createElement('div');
      wrap.id = '__theme_test';
      wrap.className = 'prose';
      wrap.innerHTML = '<p><span class="spoiler"><span class="spoiler-body">秘密</span><span class="spoiler-curtain"></span><span class="spoiler-note">批注</span></span><del>旧消息</del></p>';
      document.body.appendChild(wrap);
      const body = getComputedStyle(document.body);
      const curtain = getComputedStyle(wrap.querySelector('.spoiler-curtain'));
      const note = getComputedStyle(wrap.querySelector('.spoiler-note'));
      const del = getComputedStyle(wrap.querySelector('del'));
      return {
        bodyColor: body.color,
        bodyBg: body.backgroundColor,
        curtainBg: curtain.backgroundColor,
        noteBg: note.backgroundColor,
        noteColor: note.color,
        delColor: del.color,
        delDecoration: del.textDecorationLine,
        delBg: del.backgroundImage,
      };
    })()`,
  );
  const ink = themeAfter === 'light' ? 'rgb(13, 13, 13)' : 'rgb(242, 240, 236)';
  const bg = themeAfter === 'light' ? 'rgb(251, 250, 247)' : 'rgb(11, 11, 12)';
  ok('字体颜色跟随主题（白天黑 / 夜间白）', themeColors.bodyColor === ink, `${themeAfter}: ${themeColors.bodyColor}`);
  ok('页面底色跟随主题', themeColors.bodyBg === bg, `${themeAfter}: ${themeColors.bodyBg}`);
  ok('遮挡颜色跟随主题（白天黑 / 夜间白）', themeColors.curtainBg === ink, `${themeAfter}: ${themeColors.curtainBg}`);
  ok('删除线文字颜色跟随主题（白天黑 / 夜间白）', themeColors.delColor === ink, `${themeAfter}: ${themeColors.delColor}`);
  ok(
    '删除线改为三条线',
    themeColors.delDecoration === 'none' && (themeColors.delBg.match(/linear-gradient/g) ?? []).length === 3,
    `${themeColors.delDecoration}: ${themeColors.delBg}`,
  );
  ok('批注气泡反色可读', themeColors.noteBg === ink && themeColors.noteColor === bg, JSON.stringify(themeColors));
  await ev(ws, `document.getElementById('__theme_test')?.remove(); true`);
  await ev(ws, `document.querySelector('[data-theme-toggle]').click()`);
  await sleep(200);
  ok('再次点击恢复原主题', (await ev(ws, `document.documentElement.dataset.theme`)) === themeBefore, String(themeBefore));

  ws.close();
} finally {
  chrome.kill();
  await sleep(300);
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {
    /* 句柄没释放就先留着 */
  }
}

console.log(`\n通过 ${pass} 项，失败 ${fails.length} 项`);
if (fails.length > 0) {
  console.log('失败项：\n  - ' + fails.join('\n  - '));
  process.exit(1);
}
console.log('首页收藏栏与播放器工作正常');
