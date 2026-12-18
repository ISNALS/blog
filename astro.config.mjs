// @ts-check
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import react from '@astrojs/react';
import remarkSpoiler from './src/lib/remark-spoiler.mjs';

// 站点地址：
//   - 用户主页仓库（<user>.github.io）→ SITE 与 BASE 都用根
//   - 项目仓库（<user>/blog）        → SITE 是 https://<user>.github.io，BASE 是 /blog
// 本仓库是项目仓库 ISNALS/blog，所以 BASE = /blog。
// 域名必须小写：GitHub Pages 的域名会把用户名小写化（ISNALS → isnals）。
// `src/consts.ts` 的 SITE.url 是同一份信息（= SITE + BASE），Admin 面板也读它；
// 两处不一致会被 `npm run check:config` 拦下。
export const SITE = 'https://isnals.github.io';
export const BASE = '/blog';

export default defineConfig({
  site: SITE,
  base: BASE,
  trailingSlash: 'ignore',
  integrations: [
    sitemap({
      // 站点地图是"主动向搜索引擎推荐收录哪些页面"，而 /admin 是只给自己用的
      // 写作面板。它已经在页面上带了 noindex（见 src/pages/admin.astro），
      // 这里再把 sitemap 里的那条去掉——两处都做是因为它们管的是不同的事：
      // noindex 管"抓到了也别收录"，filter 管"别主动推荐"。
      // 只做一处会留下"地图里有、页面说别收录"的矛盾状态。
      filter: (page) => !/\/admin\/?$/.test(page),
    }),
    react(),
  ],
  markdown: {
    // ||文字|| 黑幕、||文字||{批注} 黑幕+批注；由 src/lib/remark-spoiler.mjs 转成可交互 HTML。
    remarkPlugins: [remarkSpoiler],
    // 代码高亮：Shiki，双主题（浅/深各一套，由 CSS 变量切换）
    shikiConfig: {
      themes: { light: 'github-light', dark: 'github-dark-dimmed' },
      wrap: true,
    },
  },
  vite: {
    resolve: {
      // 与 tsconfig 的 paths 保持一致：客户端脚本里 import '@/' 也能解析。
      // 必须用 fileURLToPath 而不是 new URL().pathname —— 后者在 Windows 上会给出
      // `/D:/...` 这种带前导斜杠且带 %20 转义的路径，rollup 解析时拼成 `D:\D:\...` 直接 ENOENT。
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    build: {
      // 动效库 + 后台面板是独立 chunk，别让它们拖慢文章首屏
      assetsInlineLimit: 2048,
    },
  },
});
