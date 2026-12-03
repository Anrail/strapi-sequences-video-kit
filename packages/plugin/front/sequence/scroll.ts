/**
 * How far the page has scrolled through `element`: 0 when its top reaches the viewport top, 1 when
 * its bottom reaches the viewport bottom. An element no taller than the viewport has no travel: it
 * steps from 0 to 1 as its top passes the viewport top.
 */
export const scrollProgress = (element: Element) => {
  const { top, height } = element.getBoundingClientRect();
  const travel = height - window.innerHeight;
  if (travel <= 0) return top <= 0 ? 1 : 0;
  return Math.min(1, Math.max(0, -top / travel));
};

/** Reports the progress through `element`, at most once per frame; returns the teardown. */
export const watchScroll = (element: Element, onProgress: (progress: number) => void) => {
  let pending = 0;
  let last: number | null = null;
  const update = () => {
    pending = 0;
    const progress = scrollProgress(element);
    if (progress === last) return;
    last = progress;
    onProgress(progress);
  };
  const schedule = () => {
    pending ||= requestAnimationFrame(update);
  };
  // Capture also sees the scroll of a nested container.
  const options = { passive: true, capture: true };
  window.addEventListener('scroll', schedule, options);
  window.addEventListener('resize', schedule, options);
  schedule();

  return () => {
    window.removeEventListener('scroll', schedule, options);
    window.removeEventListener('resize', schedule, options);
    if (pending) cancelAnimationFrame(pending);
    pending = 0;
  };
};
