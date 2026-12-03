// The frame engine of a scroll sequence (D26 item 5): keyframe chunks are fetched into Cache
// Storage and decoded with WebCodecs, and the wanted frame is drawn into a canvas, covering it.
import type { SvkSequenceManifest } from '../types';
import { chunkUrls, fetchChunk, openChunkCache, updateChunkIndex } from './cache';
import { decoderConfig, loadManifest } from './manifest';

const MAX_PARALLEL_LOADS = 2;
const RETRY_DELAY = 2000;

export interface SvkSequenceEngineOptions {
  canvas: HTMLCanvasElement;
  manifestUrl: string;
  /** Pass it when it is already loaded. */
  manifest?: SvkSequenceManifest;
  /** Identity of this variant in the chunk cache: slug and variant id. */
  cacheKey: string;
  /** Chunks in memory, out of all chunks. */
  onProgress?: (loaded: number, total: number) => void;
  /** The first frame is on the canvas. */
  onFirstFrame?: () => void;
}

/** Windows and Android decode H.264 more reliably in software when seeking frame by frame. */
const accelerationFor = (codec: string): HardwareAcceleration =>
  codec.startsWith('avc') &&
  typeof navigator !== 'undefined' &&
  /Windows|Android/i.test(navigator.userAgent)
    ? 'prefer-software'
    : 'prefer-hardware';

const supportedConfig = async (manifest: SvkSequenceManifest) => {
  const base = decoderConfig(manifest);
  const hardwareAcceleration = accelerationFor(manifest.codec);
  for (const candidate of [
    { ...base, hardwareAcceleration, optimizeForLatency: true },
    { ...base, hardwareAcceleration },
    { ...base, optimizeForLatency: true },
    base,
  ]) {
    if ((await VideoDecoder.isConfigSupported(candidate)).supported) return candidate;
  }
  throw new Error('Decoder configuration not supported');
};

export class SvkSequenceEngine {
  manifest: SvkSequenceManifest | null = null;
  /** The frame on the canvas. */
  frame: number | null = null;

  private readonly options: SvkSequenceEngineOptions;
  private readonly context: CanvasRenderingContext2D;
  private readonly abort = new AbortController();
  private decoder: VideoDecoder | null = null;
  private cache: Cache | null = null;
  private loading: Promise<void> | null = null;
  private wanted = 0;
  private direction: 1 | -1 = 1;
  private decodingFrame: number | null = null;
  private drewTarget = false;
  private isDecoding = false;
  private painted = false;
  private urls: string[] = [];
  private chunkFirstFrame: number[] = [];
  private frameData: Uint8Array[] = [];
  private loadedChunks = new Set<number>();
  private loadingChunks = new Set<number>();
  private retryTimers = new Map<number, ReturnType<typeof setTimeout>>();

  constructor(options: SvkSequenceEngineOptions) {
    const context = options.canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D context unavailable');
    this.options = options;
    this.context = context;
  }

  /** Resolves once the decoder is ready and the chunk of the wanted frame has been tried. */
  load() {
    this.loading ??= this.init();
    return this.loading;
  }

  /** Asks for a frame; while its chunk is not loaded, the nearest loaded frame is drawn. */
  seek(frame: number) {
    if (!Number.isFinite(frame)) return;
    const next = this.clamp(Math.round(frame));
    if (next !== this.wanted) this.direction = next > this.wanted ? 1 : -1;
    this.wanted = next;
    this.pump();
    void this.decodeLoop();
  }

  /** Resizes the canvas, which clears it, and draws the frame again. */
  resize(width: number, height: number) {
    this.options.canvas.width = width;
    this.options.canvas.height = height;
    this.frame = null;
    void this.decodeLoop();
  }

  destroy() {
    this.abort.abort();
    this.retryTimers.forEach((timer) => clearTimeout(timer));
    this.retryTimers.clear();
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.decoder = null;
    this.manifest = null;
    this.frameData = [];
    this.loadedChunks.clear();
  }

  private get destroyed() {
    return this.abort.signal.aborted;
  }

  private clamp(frame: number) {
    const last = this.manifest ? this.manifest.totalFrames - 1 : Number.MAX_SAFE_INTEGER;
    return Math.max(0, Math.min(frame, last));
  }

  private async init() {
    const { manifestUrl, cacheKey } = this.options;
    const [manifest, cache] = await Promise.all([
      this.options.manifest ?? loadManifest(manifestUrl, this.abort.signal),
      openChunkCache(),
    ]);
    const urls = chunkUrls(manifest, manifestUrl);
    if (cache) await updateChunkIndex(cache, cacheKey, urls);
    const config = await supportedConfig(manifest);
    if (this.destroyed) return;

    this.decoder = new VideoDecoder({
      output: (frame) => this.output(frame),
      error: (error) => console.error('[svk-sequence] decoder', error),
    });
    this.decoder.configure(config);

    manifest.frames.forEach((frame, index) => {
      this.chunkFirstFrame[frame.c] ??= index;
    });
    this.cache = cache;
    this.urls = urls;
    this.manifest = manifest;
    this.wanted = this.clamp(this.wanted);
    this.options.onProgress?.(0, urls.length);

    const first = this.loadChunk(this.chunkOf(this.wanted));
    this.pump();
    await first;
  }

  private chunkOf(frame: number) {
    return this.manifest?.frames[frame]?.c ?? 0;
  }

  /** The wanted chunk first, then onwards in the direction of travel; those behind count double. */
  private nextChunk() {
    const focus = this.chunkOf(this.wanted);
    let best: number | null = null;
    let bestScore = Infinity;
    for (let index = 0; index < this.urls.length; index++) {
      if (this.loadedChunks.has(index) || this.loadingChunks.has(index)) continue;
      if (this.retryTimers.has(index)) continue;
      const distance = (index - focus) * this.direction;
      const score = distance >= 0 ? distance : -distance * 2;
      if (score < bestScore) {
        bestScore = score;
        best = index;
      }
    }
    return best;
  }

  private pump() {
    if (!this.manifest) return;
    while (this.loadingChunks.size < MAX_PARALLEL_LOADS) {
      const next = this.nextChunk();
      if (next === null) return;
      void this.loadChunk(next);
    }
  }

  private async loadChunk(index: number) {
    const url = this.urls[index];
    if (!url || this.loadedChunks.has(index) || this.loadingChunks.has(index)) return;
    this.loadingChunks.add(index);
    try {
      const buffer = await fetchChunk(this.cache, url, {
        signal: this.abort.signal,
        priority: index === this.chunkOf(this.wanted) ? 'high' : 'low',
      });
      if (!this.destroyed) this.attachChunk(index, buffer);
    } catch (error) {
      if (this.destroyed) return;
      console.warn('[svk-sequence] chunk', url, error);
      this.retryTimers.set(
        index,
        setTimeout(() => {
          this.retryTimers.delete(index);
          this.pump();
        }, RETRY_DELAY)
      );
    } finally {
      this.loadingChunks.delete(index);
      if (!this.destroyed) this.pump();
    }
  }

  private attachChunk(index: number, buffer: ArrayBuffer) {
    const frames = this.manifest!.frames;
    for (let i = this.chunkFirstFrame[index]!; frames[i]?.c === index; i++) {
      this.frameData[i] = new Uint8Array(buffer, frames[i]!.o, frames[i]!.l);
    }
    this.loadedChunks.add(index);
    this.options.onProgress?.(this.loadedChunks.size, this.urls.length);
    void this.decodeLoop();
  }

  /** The wanted frame, or the closest one that a loaded chunk holds. */
  private target() {
    const focus = this.chunkOf(this.wanted);
    if (this.loadedChunks.has(focus)) return this.wanted;
    for (let distance = 1; distance < this.urls.length; distance++) {
      if (this.loadedChunks.has(focus - distance)) {
        return this.chunkFirstFrame[focus - distance + 1]! - 1;
      }
      if (this.loadedChunks.has(focus + distance)) return this.chunkFirstFrame[focus + distance]!;
    }
    return null;
  }

  private async decodeLoop() {
    if (this.isDecoding) return;
    this.isDecoding = true;
    try {
      while (this.decoder && this.manifest) {
        const target = this.target();
        if (target === null || target === this.frame) break;
        this.decodingFrame = target;
        this.drewTarget = false;
        this.decodeFromKeyFrame(target);
        // Windows Media Foundation holds frames back until a flush; without it a scrub skips.
        await this.decoder.flush();
        // A decode that drew nothing would repeat for ever. (A resize meanwhile loops again.)
        if (!this.drewTarget) break;
      }
    } catch (error) {
      if (!this.destroyed) console.warn('[svk-sequence] decode', error);
    } finally {
      this.isDecoding = false;
    }
  }

  private decodeFromKeyFrame(target: number) {
    const { frames } = this.manifest!;
    let key = target;
    while (key > 0 && frames[key]!.ty !== 'key') key--;
    for (let i = key; i <= target; i++) {
      const { ty: type, t: timestamp } = frames[i]!;
      this.decoder!.decode(new EncodedVideoChunk({ type, timestamp, data: this.frameData[i]! }));
    }
  }

  /** Of the frames decoded on the way from the keyframe, only the target is drawn. */
  private output(frame: VideoFrame) {
    try {
      const target = this.decodingFrame;
      if (this.destroyed || target === null) return;
      if (frame.timestamp !== this.manifest?.frames[target]?.t) return;
      this.draw(frame);
      this.frame = target;
      this.drewTarget = true;
      if (!this.painted) {
        this.painted = true;
        this.options.onFirstFrame?.();
      }
    } finally {
      frame.close();
    }
  }

  private draw(frame: VideoFrame) {
    const { width, height } = this.options.canvas;
    const sourceWidth = frame.displayWidth;
    const sourceHeight = frame.displayHeight;
    const scale = Math.max(width / sourceWidth, height / sourceHeight);
    const drawnWidth = sourceWidth * scale;
    const drawnHeight = sourceHeight * scale;
    this.context.imageSmoothingEnabled = true;
    this.context.imageSmoothingQuality = 'high';
    this.context.drawImage(
      frame,
      (width - drawnWidth) / 2,
      (height - drawnHeight) / 2,
      drawnWidth,
      drawnHeight
    );
  }
}
