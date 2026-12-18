/**
 * 白天/夜间主题切换。
 * 初始值由 BaseLayout <head> 里的内联脚本先写入 data-theme，避免首屏闪烁；
 * 这里负责按钮事件、localStorage 持久化、meta theme-color 与无障碍标签同步。
 */

const STORAGE_KEY = 'blog:theme';

export type Theme = 'light' | 'dark';

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

function syncButtons(theme: Theme) {
  const nextLabel = theme === 'light' ? '切换到夜间模式' : '切换到白天模式';
  document.querySelectorAll<HTMLElement>('[data-theme-toggle]').forEach((button) => {
    button.setAttribute('aria-label', nextLabel);
    button.setAttribute('title', nextLabel);
    button.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
  });
}

export function applyTheme(theme: Theme, persist = true) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#fbfaf7' : '#0b0b0c');
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      /* 隐私模式等场景写不了，当前页面仍然生效 */
    }
  }
  syncButtons(theme);
  window.dispatchEvent(new CustomEvent('themechange', { detail: { theme } }));
}

/** 页面每次加载（包括 ClientRouter 换页）后调用，刷新按钮语义。 */
export function initTheme() {
  const theme = currentTheme();
  document.documentElement.style.colorScheme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#fbfaf7' : '#0b0b0c');
  syncButtons(theme);
}

if (typeof document !== 'undefined') {
  const win = window as Window & { __blogThemeBound?: boolean };
  if (!win.__blogThemeBound) {
    win.__blogThemeBound = true;

    // 事件委托：头部是 transition:persist，按钮可能在换页后仍是同一个 DOM。
    document.addEventListener('click', (event) => {
      const target = event.target as Element | null;
      if (!target || !target.closest('[data-theme-toggle]')) return;
      applyTheme(currentTheme() === 'light' ? 'dark' : 'light');
    });

    window.addEventListener('storage', (event) => {
      if (event.key !== STORAGE_KEY) return;
      if (event.newValue === 'light' || event.newValue === 'dark') applyTheme(event.newValue, false);
    });

    if (typeof window.matchMedia === 'function') {
      const media = window.matchMedia('(prefers-color-scheme: dark)');
      media.addEventListener?.('change', (event) => {
        let saved: string | null = null;
        try {
          saved = localStorage.getItem(STORAGE_KEY);
        } catch {
          /* ignore */
        }
        if (!saved) applyTheme(event.matches ? 'dark' : 'light', false);
      });
    }
  }
}
