import { afterEach, describe, expect, it, vi } from 'vitest';

import { scrollProgress, watchScroll } from '../../front/sequence/scroll';

const viewport = 800;
/** A 2400 px section whose top sits at `top` px from the viewport top: 1600 px of travel. */
const section = (top: number) =>
  ({ getBoundingClientRect: () => ({ top, height: 2400 }) }) as unknown as Element;

afterEach(() => vi.unstubAllGlobals());

describe('scrollProgress', () => {
  it.each([
    ['before', 500, 0],
    ['at the start', 0, 0],
    ['in the middle', -800, 0.5],
    ['at the end', -1600, 1],
    ['after', -3000, 1],
  ])('%s', (_, top, expected) => {
    vi.stubGlobal('window', { innerHeight: viewport });
    expect(scrollProgress(section(top))).toBe(expected);
  });

  it('is a step for a section no taller than the viewport', () => {
    vi.stubGlobal('window', { innerHeight: 2400 });
    expect(scrollProgress(section(10))).toBe(0);
    expect(scrollProgress(section(0))).toBe(1);
  });
});

describe('watchScroll', () => {
  const setup = () => {
    const frames = new Map<number, () => void>();
    let id = 0;
    const listeners = new Map<string, { run: () => void; options: AddEventListenerOptions }>();
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => {
      frames.set(++id, run);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (handle: number) => frames.delete(handle));
    vi.stubGlobal('window', {
      innerHeight: viewport,
      addEventListener: (type: string, run: () => void, options: AddEventListenerOptions) =>
        listeners.set(type, { run, options }),
      removeEventListener: (type: string) => listeners.delete(type),
    });
    const flush = () => {
      const due = [...frames.values()];
      frames.clear();
      due.forEach((run) => run());
    };
    return { frames, listeners, flush };
  };

  it('reports at once, once per frame, through passive listeners', () => {
    const { frames, listeners, flush } = setup();
    let top = 0;
    const element = {
      getBoundingClientRect: () => ({ top, height: 2400 }),
    } as unknown as Element;
    const seen: number[] = [];
    watchScroll(element, (progress) => seen.push(progress));
    flush();
    expect(seen).toEqual([0]);

    expect(listeners.get('scroll')!.options.passive).toBe(true);
    expect(listeners.get('resize')!.options.passive).toBe(true);
    top = -400;
    listeners.get('scroll')!.run();
    listeners.get('scroll')!.run();
    listeners.get('resize')!.run();
    expect(frames.size).toBe(1);
    flush();
    expect(seen).toEqual([0, 0.25]);
  });

  it('tears down listeners and a pending frame', () => {
    const { frames, listeners } = setup();
    const stop = watchScroll(section(0), () => {});
    stop();
    expect(listeners.size).toBe(0);
    expect(frames.size).toBe(0);
  });
});
