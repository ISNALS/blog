/**
 * 悬浮音乐播放器：APlayer + 自建 Meting API，失败回退网易云官方 iframe。
 *
 * 为什么有两套模式：
 *  - 官方 iframe 只允许公开且非会员的曲目，会员歌曲会被限制/试听；
 *  - APlayer 本身只是播放器，音频地址需要由 Meting API 提供。自建 API 在服务端
 *    读取 NETEASE_COOKIE 取链，会员曲目才能完整播放，Cookie 不会下发到浏览器；
 *  - 没填 API 地址或 API 请求失败时，回退官方 iframe，至少保证页面仍有播放器。
 *
 * 懒加载：面板默认收起，第一次展开才请求 API / 写入 iframe.src，避免拖慢首屏。
 * 站内换页时布局带 transition:persist，APlayer 的 audio 元素不会被销毁。
 */
import APlayer from 'aplayer';
import 'aplayer/dist/APlayer.min.css';
import { buildMetingPlaylistUrl, normalizeMetingPlaylist } from '../lib/meting';

const METING_TIMEOUT_MS = 20_000;

export function initPlayer(root: ParentNode = document) {
  const el = root.querySelector<HTMLElement>('[data-player]');
  if (!el || el.dataset.playerBound === '1') return;
  el.dataset.playerBound = '1';

  const toggleBtn = el.querySelector<HTMLButtonElement>('[data-player-toggle]');
  const closeBtn = el.querySelector<HTMLButtonElement>('[data-player-close]');
  const panel = el.querySelector<HTMLElement>('[data-player-panel]');
  const nativeEl = el.querySelector<HTMLElement>('[data-player-native]');
  const frame = el.querySelector<HTMLIFrameElement>('[data-player-frame]');
  const statusEl = el.querySelector<HTMLElement>('[data-player-status]');
  const embedUrl = el.dataset.neteaseUrl?.trim() ?? '';
  const playlistId = el.dataset.neteaseId?.trim() ?? '';
  const apiBase = el.dataset.metingApi?.trim() ?? '';
  const mode = el.dataset.musicMode === 'meting' && apiBase ? 'meting' : 'official';
  if (!toggleBtn || !panel || !frame || !embedUrl || !playlistId) return;

  let ap: APlayer | null = null;
  let loaded = false;
  let loading = false;

  const say = (text: string) => {
    if (statusEl) statusEl.textContent = text;
  };

  const setOpen = (open: boolean) => {
    el.dataset.open = String(open);
    panel.hidden = !open;
    toggleBtn.setAttribute('aria-expanded', String(open));
  };

  const showOfficial = (notice = '') => {
    if (nativeEl) nativeEl.hidden = true;
    frame.hidden = false;
    if (frame.dataset.loaded !== '1') {
      frame.src = embedUrl;
      frame.dataset.loaded = '1';
    }
    say(notice);
  };

  const loadMeting = async () => {
    if (loaded || loading) return;
    loading = true;
    say('载入网易云歌单…');
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), METING_TIMEOUT_MS);
    try {
      const apiUrl = buildMetingPlaylistUrl(apiBase, playlistId);
      if (!apiUrl) throw new Error('Meting API 地址无效');
      if (!nativeEl) throw new Error('缺少 APlayer 容器');

      const res = await fetch(apiUrl, {
        headers: { accept: 'application/json' },
        credentials: 'omit',
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`Meting API HTTP ${res.status}`);
      const tracks = normalizeMetingPlaylist(await res.json(), apiBase);
      if (tracks.length === 0) throw new Error('歌单为空或返回格式不是 Meting 数组');

      frame.hidden = true;
      nativeEl.hidden = false;
      ap = new APlayer({
        container: nativeEl,
        audio: tracks,
        autoplay: false,
        theme: '#d96f4a',
        loop: 'all',
        order: 'list',
        preload: 'none',
        volume: 0.7,
        mutex: true,
        lrcType: 3,
        listFolded: true,
        listMaxHeight: '230px',
      });
      ap.on('play', () => say(''));
      ap.on('error', () => say('这首歌暂时播不了，可能版权受限；可点下一首'));
      loaded = true;
      say('');
    } catch (err) {
      // 不把技术错误直接甩给访客；控制台保留原因，界面回退并给出简短说明。
      console.warn('[player] Meting API 不可用，回退官方播放器：', err);
      loaded = true;
      showOfficial('Meting API 暂不可用，已切换到网易云官方播放器');
    } finally {
      window.clearTimeout(timer);
      loading = false;
    }
  };

  const open = () => {
    setOpen(true);
    if (mode === 'meting') void loadMeting();
    else showOfficial();
  };

  const close = () => setOpen(false);

  toggleBtn.addEventListener('click', () => {
    if (el.dataset.open === 'true') close();
    else open();
  });
  closeBtn?.addEventListener('click', close);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && el.isConnected && el.dataset.open === 'true') close();
  });

  // 正常 ClientRouter 换页会保留 transition:persist 的 .player 节点，
  // 所以不在 page-load 时对 APlayer 调用 destroy()，否则会中断音乐。
}
