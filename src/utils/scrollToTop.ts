/**
 * Failsafe scroll-to-top utility for Android WebView and desktop browsers.
 *
 * Because html/body/#root in Auralis use height:100% + overflow-x:hidden,
 * Chromium/Android WebView can scroll document.body, documentElement, #root,
 * or inner overflow containers instead of window.scrollY. In addition, native
 * smooth scrolling can be cancelled by fling momentum or input focus — so a
 * 160ms watchdog triggers a lightweight 260ms ease-out rAF animation if scrollTop
 * did not decrease.
 */

const activeAnimations = new WeakMap<Element, number>();

function cancelExistingAnim(el: Element): void {
  const id = activeAnimations.get(el);
  if (id !== undefined) {
    window.cancelAnimationFrame(id);
    activeAnimations.delete(el);
  }
}

function animateScrollTopToZero(el: Element, durationMs = 260): void {
  cancelExistingAnim(el);
  const startTop = el.scrollTop;
  if (startTop <= 1) {
    el.scrollTop = 0;
    return;
  }

  const startTime = performance.now();
  const step = (now: number) => {
    const elapsed = now - startTime;
    const t = Math.min(1, elapsed / durationMs);
    // Cubic ease-out
    const eased = 1 - Math.pow(1 - t, 3);
    el.scrollTop = Math.max(0, Math.round(startTop * (1 - eased)));
    if (t < 1 && el.scrollTop > 0) {
      activeAnimations.set(el, window.requestAnimationFrame(step));
    } else {
      el.scrollTop = 0;
      activeAnimations.delete(el);
    }
  };

  activeAnimations.set(el, window.requestAnimationFrame(step));
}

function collectScrollTargets(): Element[] {
  const seen = new Set<Element>();
  const targets: Element[] = [];

  const add = (el: Element | null | undefined) => {
    if (!el || seen.has(el)) return;
    seen.add(el);
    targets.push(el);
  };

  add(document.scrollingElement);
  add(document.documentElement);
  add(document.body);

  const root = document.getElementById('root');
  if (root) {
    add(root);
    const descendants = root.querySelectorAll<HTMLElement>('*');
    for (let i = 0; i < descendants.length; i += 1) {
      const el = descendants[i];
      if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight) {
        add(el);
      }
    }
  }

  return targets;
}

export function scrollActiveViewToTop(behavior: 'smooth' | 'instant' = 'smooth'): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const targets = collectScrollTargets();

  if (behavior === 'instant') {
    for (const el of targets) {
      cancelExistingAnim(el);
      if (el.scrollTop !== 0) el.scrollTop = 0;
    }
    try {
      window.scrollTo(0, 0);
    } catch {
      // ignore
    }
    return;
  }

  const snapshots: Array<{ el: Element; startTop: number }> = [];
  for (const el of targets) {
    const startTop = el.scrollTop;
    if (startTop > 1) {
      cancelExistingAnim(el);
      snapshots.push({ el, startTop });
      try {
        el.scrollTo({ top: 0, behavior: 'smooth' });
      } catch {
        el.scrollTop = 0;
      }
    }
  }

  const startWinY = window.scrollY || 0;
  if (startWinY > 1) {
    try {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      window.scrollTo(0, 0);
    }
  }

  if (snapshots.length === 0 && startWinY <= 1) return;

  // 160ms Android WebView watchdog: if fling momentum/focus cancelled native smooth scroll, animate via rAF
  window.setTimeout(() => {
    for (const { el, startTop } of snapshots) {
      if (el.scrollTop >= startTop - 2 && el.scrollTop > 2) {
        animateScrollTopToZero(el, 260);
      }
    }
    if ((window.scrollY || 0) >= startWinY - 2 && (window.scrollY || 0) > 2) {
      const scrollingEl = document.scrollingElement || document.documentElement;
      if (scrollingEl) animateScrollTopToZero(scrollingEl, 260);
    }
  }, 160);
}
