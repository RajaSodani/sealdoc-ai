/** The closest ancestor that scrolls on its own, if any. */
function scroller(el: HTMLElement): HTMLElement | null {
  for (let at = el.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if ((overflowY === 'auto' || overflowY === 'scroll') && at.scrollHeight > at.clientHeight)
      return at;
  }
  return null;
}

const smooth = () =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';

/**
 * Centres an element inside its own scroll box (the document pane, the chat list, a
 * dialog) without moving the page or the other panes. Falls back to the page when the
 * element is not inside a scroll box, as on narrow screens.
 */
export function scrollToCenter(el: HTMLElement): void {
  const box = scroller(el);
  if (!box) {
    el.scrollIntoView({ block: 'center', behavior: smooth() });
    return;
  }
  const offset =
    el.getBoundingClientRect().top -
    box.getBoundingClientRect().top -
    box.clientHeight / 2 +
    el.clientHeight / 2;
  box.scrollTo({ top: box.scrollTop + offset, behavior: smooth() });
}
