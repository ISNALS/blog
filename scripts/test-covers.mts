/** 封面搜索纯逻辑测试：响应规范化 + Bangumi 失败/零结果自动回退豆瓣（不访问网络）。 */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, '..', 'src');
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
      const base = new URL(specifier, context.parentURL);
      return nextResolve(`${base.href}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { normalizeCoverResults, searchCovers } = await import('../src/lib/covers.ts');

let pass = 0;
let failed = 0;
const ok = async (name: string, fn: () => void | Promise<void>) => {
  try {
    await fn();
    pass += 1;
    console.log(`  OK   ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL ${name} — ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
};

const bangumiItem = {
  id: '400602',
  title: '葬送的芙莉莲',
  subtitle: '葬送のフリーレン',
  year: '2023',
  image: 'https://lain.bgm.tv/pic/cover/l/13/c5/400602_ZI8Y9.jpg',
  url: 'https://bgm.tv/subject/400602',
};
const doubanItem = {
  id: '36093351',
  title: '葬送的芙莉莲',
  subtitle: '葬送のフリーレン',
  year: '2023',
  image: 'https://img9.doubanio.com/view/photo/s_ratio_poster/public/p2897218476.jpg',
  url: 'https://movie.douban.com/subject/36093351/',
};

await ok('规范化 Bangumi 与豆瓣封面来源，过滤非白名单域名', () => {
  const rows = normalizeCoverResults([
    bangumiItem,
    doubanItem,
    { ...bangumiItem, id: 'x', image: 'https://evil.example/cover.jpg' },
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.image, bangumiItem.image);
  assert.equal(rows[1]!.image, doubanItem.image);
});

await ok('Bangumi 成功时不请求豆瓣', async () => {
  const calls: string[] = [];
  globalThis.fetch = async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    assert.match(url, /bangumi-covers/);
    return new Response(JSON.stringify([bangumiItem]), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const result = await searchCovers('葬送的芙莉莲');
  assert.equal(result.source, 'bangumi');
  assert.equal(result.fallback, false);
  assert.equal(result.items.length, 1);
  assert.equal(calls.length, 1);
});

await ok('Bangumi 请求失败时自动回退豆瓣', async () => {
  const calls: string[] = [];
  globalThis.fetch = async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('bangumi-covers')) return new Response('bad gateway', { status: 502 });
    return new Response(JSON.stringify([doubanItem]), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const result = await searchCovers('葬送的芙莉莲');
  assert.equal(result.source, 'douban');
  assert.equal(result.fallback, true);
  assert.equal(result.items[0]!.title, '葬送的芙莉莲');
  assert.equal(calls.length, 2);
  assert.match(calls[1]!, /\/api\/covers/);
});

await ok('Bangumi 返回空数组时也自动回退豆瓣', async () => {
  let calls = 0;
  globalThis.fetch = async (input: string | URL | Request) => {
    calls += 1;
    if (String(input).includes('bangumi-covers')) return new Response('[]', { status: 200 });
    return new Response(JSON.stringify([doubanItem]), { status: 200 });
  };
  const result = await searchCovers('葬送的芙莉莲');
  assert.equal(result.source, 'douban');
  assert.equal(result.fallback, true);
  assert.equal(calls, 2);
});

await ok('Bangumi 超时/网络异常时自动回退豆瓣', async () => {
  globalThis.fetch = async (input: string | URL | Request) => {
    if (String(input).includes('bangumi-covers')) throw new TypeError('fetch failed');
    return new Response(JSON.stringify([doubanItem]), { status: 200 });
  };
  const result = await searchCovers('葬送的芙莉莲');
  assert.equal(result.source, 'douban');
  assert.equal(result.fallback, true);
});

console.log(`\n通过 ${pass} 项，失败 ${failed} 项`);
if (failed) process.exit(1);
console.log('封面搜索与 Bangumi→豆瓣回退符合预期');
