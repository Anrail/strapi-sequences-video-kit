import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SvkSequenceEngine } from '../../front/sequence/engine';
import type { SvkSequenceManifest } from '../../front/types';
import { manifestOf } from './fakes';
import fixture from './fixtures/manifest-about-1280-h264.trimmed.json';

const decoded: Array<{ type: string; timestamp: number }> = [];

class FakeChunk {
  type: string;
  timestamp: number;

  constructor(init: { type: string; timestamp: number }) {
    this.type = init.type;
    this.timestamp = init.timestamp;
  }
}

class FakeDecoder {
  static isConfigSupported = async () => ({ supported: true });
  static last: FakeDecoder;
  static beforeFlushEnds: (() => void) | null = null;
  state = 'unconfigured';
  private queue: FakeChunk[] = [];

  constructor(private init: { output: (frame: unknown) => void }) {
    FakeDecoder.last = this;
  }

  configure() {
    this.state = 'configured';
  }

  decode(chunk: FakeChunk) {
    decoded.push({ type: chunk.type, timestamp: chunk.timestamp });
    this.queue.push(chunk);
  }

  async flush() {
    for (const chunk of this.queue.splice(0)) {
      this.init.output({
        timestamp: chunk.timestamp,
        displayWidth: 1280,
        displayHeight: 720,
        close() {},
      });
    }
    FakeDecoder.beforeFlushEnds?.();
  }

  close() {
    this.state = 'closed';
  }
}

const drawImage = vi.fn();
const canvas = () =>
  ({ width: 640, height: 360, getContext: () => ({ drawImage }) }) as unknown as HTMLCanvasElement;

const manifestUrl = 'https://cdn.example/seq/manifest.json';
const fetched: string[] = [];

const engineFor = (manifest: SvkSequenceManifest, extra = {}) =>
  new SvkSequenceEngine({
    manifestUrl,
    manifest,
    cacheKey: 'about:1280-h264',
    canvas: canvas(),
    ...extra,
  });

const settle = (engine: SvkSequenceEngine, frame: number) =>
  vi.waitFor(() => expect(engine.frame).toBe(frame));

beforeEach(() => {
  decoded.length = 0;
  fetched.length = 0;
  FakeDecoder.beforeFlushEnds = null;
  drawImage.mockClear();
  vi.stubGlobal('VideoDecoder', FakeDecoder);
  vi.stubGlobal('EncodedVideoChunk', FakeChunk);
  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(url);
    return new Response(new Uint8Array(1_200_000));
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('SvkSequenceEngine', () => {
  const manifest = manifestOf(['c0.bin', 'c1.bin', 'c2.bin']);

  it('draws frame 0 after load and reports it once', async () => {
    const onFirstFrame = vi.fn();
    const engine = engineFor(manifest, { onFirstFrame });
    await engine.load();
    await settle(engine, 0);
    await engine.seek(3);
    await settle(engine, 3);
    expect(onFirstFrame).toHaveBeenCalledTimes(1);
    engine.destroy();
  });

  it('decodes from the nearest previous keyframe', async () => {
    const engine = engineFor(manifest);
    await engine.load();
    await settle(engine, 0);
    expect(decoded).toHaveLength(1);

    for (const [frame, calls] of [
      [17, 6],
      [11, 12],
      [12, 1],
      [47, 12],
    ] as const) {
      decoded.length = 0;
      engine.seek(frame);
      await settle(engine, frame);
      expect(decoded).toHaveLength(calls);
      expect(decoded[0]).toEqual({ type: 'key', timestamp: (frame - calls + 1) * 33333 });
    }
    engine.destroy();
  });

  it('draws again when resized while a decode is finishing', async () => {
    const onProgress = vi.fn();
    const engine = engineFor(manifest, { onProgress });
    await engine.load();
    // With every chunk in memory, no arriving chunk can restart the decode loop.
    await vi.waitFor(() => expect(onProgress).toHaveBeenLastCalledWith(3, 3));
    await settle(engine, 0);
    drawImage.mockClear();
    FakeDecoder.beforeFlushEnds = () => {
      FakeDecoder.beforeFlushEnds = null;
      engine.resize(320, 180);
    };
    engine.seek(5);
    await vi.waitFor(() => expect(drawImage).toHaveBeenCalledTimes(2));
    expect(engine.frame).toBe(5);
    engine.destroy();
  });

  it('clamps the frame to the sequence', async () => {
    const engine = engineFor(manifest);
    engine.seek(1000);
    await engine.load();
    await settle(engine, 71);
    engine.seek(-5);
    await settle(engine, 0);
    engine.destroy();
  });

  it('fetches the chunks in order and reports progress', async () => {
    const progress: Array<[number, number]> = [];
    const engine = engineFor(manifest, {
      onProgress: (loaded: number, total: number) => progress.push([loaded, total]),
    });
    await engine.load();
    await vi.waitFor(() => expect(progress.at(-1)).toEqual([3, 3]));
    const files = ['c0.bin', 'c1.bin', 'c2.bin'];
    expect(fetched).toEqual(files.map((file) => `https://cdn.example/seq/${file}`));
    expect(progress.map(([loaded]) => loaded)).toEqual([0, 1, 2, 3]);
    engine.destroy();
  });

  it('plays a real manifest', async () => {
    const engine = engineFor(fixture as SvkSequenceManifest);
    await engine.load();
    await settle(engine, 0);
    decoded.length = 0;
    engine.seek(15);
    await settle(engine, 15);
    expect(decoded).toHaveLength(4);
    engine.destroy();
  });

  it('closes the decoder once and draws nothing after destroy', async () => {
    const engine = engineFor(manifest);
    await engine.load();
    await settle(engine, 0);
    engine.destroy();
    expect(FakeDecoder.last.state).toBe('closed');
    drawImage.mockClear();
    engine.seek(20);
    engine.destroy();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(drawImage).not.toHaveBeenCalled();
  });

  it('rejects load when no decoder configuration is supported', async () => {
    vi.stubGlobal(
      'VideoDecoder',
      class extends FakeDecoder {
        static override isConfigSupported = async () => ({ supported: false });
      }
    );
    await expect(engineFor(manifest).load()).rejects.toThrow('not supported');
  });
});
