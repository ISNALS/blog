/**
 * Telegram 风格遮挡交互（文章页 + 后台预览共用）。
 *
 *  · 鼠标停在 .spoiler 上 2 秒才显示文字；
 *  · 带批注的 .spoiler，显示时黑幕向右上角移动，随后展示批注气泡；
 *  · 鼠标移出后延迟收起，方便把鼠标移到右上角的批注上继续读；
 *  · 键盘 Tab 聚焦可直接显示；触屏点击切换显示。
 */

const REVEAL_DELAY = 2000;
const HIDE_DELAY = 650;

interface SpoilerTimers {
  reveal?: number;
  hide?: number;
}

const timers = new WeakMap<HTMLElement, SpoilerTimers>();
const animations = new WeakMap<HTMLElement, Animation>();

const timersOf = (el: HTMLElement): SpoilerTimers => {
  let state = timers.get(el);
  if (!state) {
    state = {};
    timers.set(el, state);
  }
  return state;
};

const clearTimer = (el: HTMLElement, key: keyof SpoilerTimers) => {
  const state = timers.get(el);
  if (state && state[key] !== undefined) {
    window.clearTimeout(state[key]);
    state[key] = undefined;
  }
};

const prefersReducedMotion = () =>
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function hide(el: HTMLElement) {
  clearTimer(el, 'reveal');
  clearTimer(el, 'hide');
  const animation = animations.get(el);
  if (animation) {
    animation.cancel();
    animations.delete(el);
  }
  el.classList.remove('is-revealed');
  el.setAttribute('aria-expanded', 'false');
}

function reveal(el: HTMLElement) {
  clearTimer(el, 'reveal');
  clearTimer(el, 'hide');
  if (el.classList.contains('is-revealed')) return;

  const curtain = el.querySelector<HTMLElement>('.spoiler-curtain');
  const note = el.querySelector<HTMLElement>('.spoiler-note');
  let from: DOMRect | null = null;
  let to: DOMRect | null = null;

  if (curtain && note && !prefersReducedMotion()) {
    from = curtain.getBoundingClientRect();
    to = note.getBoundingClientRect();
  }

  el.classList.add('is-revealed');
  el.setAttribute('aria-expanded', 'true');

  if (curtain && from && to && from.width > 0 && from.height > 0 && to.width > 0 && to.height > 0) {
    const previous = animations.get(el);
    if (previous) previous.cancel();
    try {
      const animation = curtain.animate(
        [
          { transform: 'translate(0px, 0px) scale(1, 1)', opacity: 1 },
          {
            transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.width / from.width}, ${to.height / from.height})`,
            opacity: 0,
          },
        ],
        { duration: 420, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
      );
      animations.set(el, animation);
      animation.onfinish = () => {
        animations.delete(el);
      };
    } catch {
      /* WAAPI 不可用时退回 CSS 过渡 */
    }
  }
}

function scheduleReveal(el: HTMLElement) {
  clearTimer(el, 'hide');
  if (el.classList.contains('is-revealed')) return;
  clearTimer(el, 'reveal');
  timersOf(el).reveal = window.setTimeout(() => reveal(el), REVEAL_DELAY);
}

function scheduleHide(el: HTMLElement) {
  clearTimer(el, 'reveal');
  if (!el.classList.contains('is-revealed')) return;
  clearTimer(el, 'hide');
  timersOf(el).hide = window.setTimeout(() => hide(el), HIDE_DELAY);
}

function bindSpoiler(el: HTMLElement) {
  if (el.dataset.spoilerBound === '1') return;
  el.dataset.spoilerBound = '1';
  if (!el.hasAttribute('tabindex')) el.tabIndex = 0;
  if (!el.hasAttribute('role')) el.setAttribute('role', 'button');
  if (!el.hasAttribute('aria-expanded')) el.setAttribute('aria-expanded', 'false');

  let lastPointerType = '';
  el.addEventListener('pointerdown', (event) => {
    lastPointerType = (event as PointerEvent).pointerType || '';
  });

  el.addEventListener('pointerenter', (event) => {
    if ((event as PointerEvent).pointerType === 'touch') return;
    scheduleReveal(el);
  });

  el.addEventListener('pointerleave', (event) => {
    if ((event as PointerEvent).pointerType === 'touch') return;
    scheduleHide(el);
  });

  // 键盘聚焦时直接显示（:focus-visible 在鼠标点击聚焦时为 false，不影响 2 秒规则）。
  el.addEventListener('focusin', () => {
    if (el.matches(':focus-visible')) {
      clearTimer(el, 'hide');
      reveal(el);
    }
  });

  el.addEventListener('focusout', () => scheduleHide(el));

  el.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (el.classList.contains('is-revealed')) hide(el);
    else reveal(el);
  });

  // 触屏没有 hover：点击切换显示/隐藏。桌面鼠标点击不抢占 2 秒规则。
  el.addEventListener('click', (event) => {
    if (lastPointerType !== 'touch') return;
    event.preventDefault();
    if (el.classList.contains('is-revealed')) hide(el);
    else reveal(el);
  });
}

export function initSpoilers(root: ParentNode | null = typeof document !== 'undefined' ? document : null) {
  if (!root) return;
  root.querySelectorAll<HTMLElement>('.spoiler').forEach(bindSpoiler);
}

if (typeof document !== 'undefined') {
  const win = window as Window & { __blogSpoilersBound?: boolean };
  if (!win.__blogSpoilersBound) {
    win.__blogSpoilersBound = true;
    // ClientRouter 换页前清掉计时器，避免旧节点上的定时器在离场后继续跑。
    document.addEventListener('astro:before-swap', () => {
      document.querySelectorAll<HTMLElement>('.spoiler').forEach((el) => hide(el));
    });
  }
}
