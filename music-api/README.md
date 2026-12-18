# blog-music-api

给博客的 `APlayer` 悬浮播放器提供 Meting 兼容接口的最小服务端。它解决的是：**网易云官方外链 iframe 只给公开、非会员曲目完整播放**；会员曲目需要带登录态向网易云取链，而登录 Cookie 只能放在服务端。

> 本文只说部署与接口。Cookie 是你的账号凭证，**不要发到聊天里、不要提交进仓库、不要写进 `shelf.json`**。

## 它参考了哪些项目

| 项目 | 作用 | 本实现借鉴点 |
|---|---|---|
| [DIYgod/APlayer](https://github.com/DIYgod/APlayer) | 博客前端播放器 | 直接作为依赖使用：切歌、封面、歌词、播放列表 |
| [metowolf/MetingJS](https://github.com/metowolf/MetingJS) / [xizeyoupan/MetingJS](https://github.com/xizeyoupan/MetingJS) | 连接 APlayer 与 Meting API | `{ name, artist, url, pic, lrc }` 歌单返回格式 |
| [mikus-loli/Meting-API](https://github.com/mikus-loli/Meting-API) | 带 Cookie 管理/VIP 检测的多平台 Meting 服务 | 服务端 Cookie 管理思路；也可直接用它的 Docker 镜像代替本服务 |
| [NeteaseCloudMusicApiEnhanced/api-enhanced](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced) | 网易云 Node API | 会员取链的 weapi 通道（本目录锁定 `4.42.0`） |
| [nooblong/NeteaseCloudMusicApiBackup](https://github.com/nooblong/NeteaseCloudMusicApiBackup) | 原版 API 社区备份 | 接口语义参考 |

本目录不复制它们的代码，只是组合：公开歌单/歌词用网易云公开 GET（多域名重试），音频 URL 用 `api-enhanced` 的 `song_url` / `song_url_v1` + `NETEASE_COOKIE`。

## 接口

部署后 API 地址形如 `https://<project>.vercel.app/api/meting`：

```text
GET /api/meting?server=netease&type=playlist&id=<歌单ID>
  → [{ name, artist, url, pic, lrc }]

GET /api/meting?server=netease&type=url&id=<歌曲ID>
  → 302 跳到完整音频地址
  → 403 { error: "VIP_REQUIRED" }  服务端 Cookie 失效/非会员，只有试听地址
  → 404 { error: "NO_AUDIO_URL" }  版权受限或没有可用地址

GET /api/meting?server=netease&type=lrc&id=<歌曲ID>
  → text/plain LRC（原文 + 翻译合并）

GET /api/meting/health   （server.cjs 是 /health）
  → { ok: true }
```

只允许 `server=netease`，只接受数字 ID；不提供搜索、写歌单、上传等接口。

## 部署到 Netlify（Vercel 登录受限时用这个）

仓库已经带好 `music-api/netlify/functions/meting.js` 和 `music-api/netlify.toml`，业务代码与 `api/meting.js` 共用。

1. 打开 [app.netlify.com](https://app.netlify.com)，用 **GitHub** 登录。
2. **Add new site → Import an existing project → GitHub**，选择 `ISNALS/blog`。
3. 仓库根目录的 `netlify.toml` 已经写好 `base = "music-api"`、`publish = "public"`、`functions = "netlify/functions"`，**构建设置保持默认即可**（如果界面仍显示可编辑的 Base directory，可留空或填 `music-api`）。
4. **Environment variables** 添加：
   - `NETEASE_COOKIE`：完整 Cookie（必须含 `MUSIC_U`）。
   - `ALLOWED_ORIGINS`：`https://isnals.github.io`。
5. 点 Deploy。部署完成后站点地址形如 `https://<随机名字>.netlify.app`。
6. 验证歌单接口：

   `https://<随机名字>.netlify.app/api/meting?server=netease&type=playlist&id=17890836906`

   返回 46 首的 JSON 数组即成功。
7. 博客后台 `/admin` → **收藏** → **Meting API 地址** 填：

   `https://<随机名字>.netlify.app/api/meting`

   保存并发布，等约 1 分钟 GitHub Pages 重建。

> Netlify 免费同步函数默认超时约 10 秒；歌单接口已有缓存，第一次冷启动可能慢一点。若某次超时，重开播放器面板会重试请求。`netlify/functions/meting.js` 只做一层 event → req/res 适配，不重复实现业务逻辑。

## 部署到 Vercel（备选）

1. 打开 [vercel.com/new](https://vercel.com/new)，导入 GitHub 仓库 `ISNALS/blog`。
2. **Root Directory 选 `music-api`**，Framework Preset 选 `Other`，Node.js 版本选 `22.x`。
3. 在 Environment Variables 加两项：
   - `NETEASE_COOKIE`：登录 [music.163.com](https://music.163.com) 后从浏览器开发者工具 **Network → 任意请求 → Request Headers → Cookie** 复制的完整 Cookie（必须包含 `MUSIC_U`）。
   - `ALLOWED_ORIGINS`：`https://isnals.github.io`（不填时默认包含线上站点和本地 4321 开发端口）。
4. 点 Deploy。部署完成后先打开 `https://<project>.vercel.app/api/meting/health`，应返回 `{"ok":true,"service":"blog-music-api"}`。
5. 访问 `https://<project>.vercel.app/api/meting?server=netease&type=playlist&id=17890836906`，应返回 46 首的 JSON 数组。
6. 回到博客 `/admin` → **收藏** → `Meting API 地址（会员播放，可选）` 填：
   `https://<project>.vercel.app/api/meting`，然后点 **保存并发布**。
7. 等 GitHub Pages 重新构建后，右下角点开「我喜欢的音乐」，应看到 APlayer 界面；会员曲目可以完整播放。

> Vercel 上只保留 API；Cookie 管理用环境变量，不提供网页后台。改 Cookie 后在 Vercel 项目 Settings → Environment Variables 更新并 Redeploy 即可。

## 部署到 VPS / Docker（不依赖 Netlify/Vercel）

### Docker

```bash
cd music-api
cp .env.example .env
# 编辑 .env，填入真实 NETEASE_COOKIE
docker build -t blog-music-api .
docker run -d --name blog-music-api --env-file .env -p 127.0.0.1:8787:8787 blog-music-api
```

然后在 Nginx/Caddy 后面反代到 `127.0.0.1:8787`，给一个 HTTPS 域名，并在博客后台填 `https://你的域名/api/meting`。

### Node 直跑

需要 Node.js 22+：

```bash
cd music-api
npm ci --omit=dev
# 先在 .env 里写好 NETEASE_COOKIE；下面用 Node 的 --env-file 载入
node --env-file=.env server.cjs
```

健康检查：`http://127.0.0.1:8787/api/meting/health`。

## 如何确认会员已生效

1. 调用 `type=url&id=27863470`（歌单里第一首）：
   - **没有有效会员 Cookie**：返回 403 `VIP_REQUIRED`，正文说明登录态不足；
   - **会员 Cookie 有效**：返回 302，`Location` 指向 `https://m...music.126.net/...` 完整音频。
2. 打开博客，播放面板右上角是 APlayer 的列表/切歌/歌词按钮，而不是网易云官方 iframe。
3. 若浏览器控制台出现回退提示，说明 APlayer 请求 API 失败，页面自动切回官方 iframe。

## 常见问题

- **`VIP_REQUIRED`**：Cookie 里缺少 `MUSIC_U`、Cookie 已过期、账号不是会员，或会员权益不覆盖这首歌。
- **502**：当前部署环境到网易云接口不通或超时；本服务对 `interface3.music.163.com` / `interface.music.163.com` / `music.163.com` 做了重试，仍失败时检查部署环境网络。
- **换歌单/换会员后没变化**：歌单 ID 和 API 地址改完要保存 `shelf.json` 并等 GitHub Pages 重建；Cookie 改了要重新部署 API。
- **npm 提示 `api-enhanced` deprecated**：该包已锁定 4.42.0，当前取链仍可用；如果以后接口变动，可直接把博客后台的 API 地址换成 [`mikus-loli/Meting-API`](https://github.com/mikus-loli/Meting-API) 的 Docker 实例，前端不用改。

## 安全说明

- 本服务把 `NETEASE_COOKIE` 当密码看待：只存部署平台 Secret，不写日志、不出现在响应里。
- 默认只允许 `https://isnals.github.io` 跨域读取；如果有人复用你的 API 地址，可在 Vercel 设置 `ALLOWED_ORIGINS` 收紧到你的站点，或改用自建 VPS + Nginx 限流。
- 请求 `url` 时仍然要经过你的会员账号取链，属于个人账号的登录态使用；不要把它包装成公开的音乐下载/分享服务。
