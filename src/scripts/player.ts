/**
 * 悬浮音乐播放器（网易云官方公开歌单版）。
 *
 * 设计取舍：
 *  - 不在页面里放 `<audio>`，也不上传/保存任何本地音频；播放完全交给网易云
 *    官方 outchain iframe，歌单之外的歌不会出现在这个播放器里。
 *  - iframe 默认不加载：先显示右下角的「我喜欢的音乐」按钮，用户点开才写入 src，
 *    避免第三方脚本拖慢首屏。打开后由 `transition:persist` 让 DOM 跨页保持，
 *    站内跳转时音乐能继续播放。
 *  - 不尝试跨域读取 iframe 的播放状态。跨域 iframe 的音频状态无法可靠读取，
 *    所以只管理面板的展开/收起，面板收起不打断网易云播放器自身。
 */
export function initPlayer(root: ParentNode = document) {
  const el = root.querySelector<HTMLElement>('[data-player]');
  if (!el || el.dataset.playerBound === '1') return;
  el.dataset.playerBound = '1';

  const toggleBtn = el.querySelector<HTMLButtonElement>('[data-player-toggle]');
  const closeBtn = el.querySelector<HTMLButtonElement>('[data-player-close]');
  const panel = el.querySelector<HTMLElement>('[data-player-panel]');
  const frame = el.querySelector<HTMLIFrameElement>('[data-player-frame]');
  const embedUrl = el.dataset.neteaseUrl?.trim() ?? '';
  if (!toggleBtn || !panel || !frame || !embedUrl) return;

  const setOpen = (open: boolean) => {
    el.dataset.open = String(open);
    panel.hidden = !open;
    toggleBtn.setAttribute('aria-expanded', String(open));
  };

  const open = () => {
    // 首次展开才加载官方播放器；auto=0，必须由用户点网易云播放键才开始出声。
    if (frame.dataset.loaded !== '1') {
      frame.src = embedUrl;
      frame.dataset.loaded = '1';
    }
    setOpen(true);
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
}
