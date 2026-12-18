/**
 * Meting → APlayer 数据适配单测。纯函数，不发网络请求。
 *
 *   node scripts/test-meting.mts
 */
import assert from 'node:assert/strict';
import { buildMetingPlaylistUrl, normalizeMetingPlaylist } from '../src/lib/meting.ts';

let pass = 0;
const ok = (name: string, fn: () => void) => {
  try {
    fn();
    pass += 1;
    console.log(`  OK   ${name}`);
  } catch (error) {
    console.error(`  FAIL ${name} — ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
};

ok('从 Meting API 地址构造歌单 URL', () => {
  assert.equal(
    buildMetingPlaylistUrl('https://music-api.example.com/api/meting', '17890836906'),
    'https://music-api.example.com/api/meting?server=netease&type=playlist&id=17890836906',
  );
});

ok('保留 API 地址已有的 auth 等参数', () => {
  const url = buildMetingPlaylistUrl('https://music-api.example.com/api/meting?auth=secret', '42');
  assert.match(url, /auth=secret/);
  assert.match(url, /type=playlist/);
});

ok('空/非法 API 地址或非数字 ID 返回空串', () => {
  assert.equal(buildMetingPlaylistUrl('', '42'), '');
  assert.equal(buildMetingPlaylistUrl('ftp://example.com/api', '42'), '');
  assert.equal(buildMetingPlaylistUrl('https://music-api.example.com/api/meting', 'abc'), '');
  assert.equal(buildMetingPlaylistUrl('not a url', '42'), '');
});

ok('规范化标准 Meting 数组（name/artist/url/pic/lrc）', () => {
  const tracks = normalizeMetingPlaylist([
    {
      name: 'TRUE LIES',
      artist: '葛谷葉子',
      url: 'https://music-api.example.com/api/meting?server=netease&type=url&id=27863470',
      pic: 'https://p1.music.126.net/a.jpg',
      lrc: 'https://music-api.example.com/api/meting?server=netease&type=lrc&id=27863470',
    },
  ]);
  assert.equal(tracks.length, 1);
  assert.deepEqual(tracks[0], {
    name: 'TRUE LIES',
    artist: '葛谷葉子',
    url: 'https://music-api.example.com/api/meting?server=netease&type=url&id=27863470',
    pic: 'https://p1.music.126.net/a.jpg',
    lrc: 'https://music-api.example.com/api/meting?server=netease&type=lrc&id=27863470',
  });
});

ok('兼容 title/author/cover 字段和 artist 数组', () => {
  const tracks = normalizeMetingPlaylist({
    data: [
      {
        title: '晴天',
        author: ['周杰伦', '方文山'],
        url: 'https://music-api.example.com/url/1',
        cover: 'https://music-api.example.com/pic/1',
      },
    ],
  });
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0]!.name, '晴天');
  assert.equal(tracks[0]!.artist, '周杰伦 / 方文山');
  assert.equal(tracks[0]!.pic, 'https://music-api.example.com/pic/1');
});

ok('相对地址按 API 地址解析，过滤 javascript/缺失音频的条目', () => {
  const tracks = normalizeMetingPlaylist(
    [
      { name: 'A', url: './url/1', pic: '/pic/1', lrc: '/lrc/1' },
      { name: 'B', url: 'javascript:alert(1)' },
      { name: 'C', url: '' },
      null,
    ],
    'https://music-api.example.com/api/meting',
  );
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0]!.url, 'https://music-api.example.com/api/url/1');
  assert.equal(tracks[0]!.pic, 'https://music-api.example.com/pic/1');
  assert.equal(tracks[0]!.lrc, 'https://music-api.example.com/lrc/1');
});

ok('错误对象或空值不抛异常，返回空数组', () => {
  assert.deepEqual(normalizeMetingPlaylist(null), []);
  assert.deepEqual(normalizeMetingPlaylist({ error: 'no url' }), []);
  assert.deepEqual(normalizeMetingPlaylist('oops'), []);
});

console.log(`\n通过 ${pass} 项，失败 ${process.exitCode ? 1 : 0} 项`);
if (process.exitCode) process.exit(process.exitCode);
console.log('Meting 数据适配符合预期');
