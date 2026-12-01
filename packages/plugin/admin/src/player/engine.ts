// Vendored from the frontend's ActiveFrame engine.
// Source repo: frontend-2025, file app/utils/activeframe/engine.ts,
// branch svk/sequences-video-kit, commit 31812df.
// Changes: the ./load-progress import and its calls are removed, and the Cache Storage name is
// `svk-admin-preview-v1`, so the admin never touches the cache of a site on the same origin.
// Behaviour is otherwise identical; keep it in step with the source.

interface FrameMeta {
  c: number
  o: number
  l: number
  t: number
  ty: "key" | "delta"
  data?: Uint8Array
}

interface Manifest {
  codec: string
  width: number
  height: number
  fps: number
  description: string
  totalFrames: number
  chunks: Array<{ file: string; size: number }>
  frames: FrameMeta[]
}

export interface ActiveFrameEngineOptions {
  canvas: HTMLCanvasElement
  hardwareAcceleration?: HardwareAcceleration
  /** Identity of this sequence variant in the chunk cache. Default: the manifest URL. */
  cacheKey?: string
}

function createDeferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const CACHE_NAME = "svk-admin-preview-v1"
// Each cache key keeps an index of its chunk URLs under this synthetic origin, so stale chunks
// are removed per sequence (chunks of different sequences may share one directory).
const INDEX_PREFIX = "https://svk-admin-preview.index/"
const MAX_PARALLEL_LOADS = 2
const RETRY_DELAY = 2000

async function openCache() {
  try {
    return "caches" in globalThis ? await caches.open(CACHE_NAME) : null
  } catch {
    return null
  }
}

export class ActiveFrameEngine {
  file: string | null = null
  manifest: Manifest | null = null
  decoder: VideoDecoder | null = null
  frame: number | null = null
  desideredFrame = 0
  enabled = true
  framesByTimestamp = new Map<number, number>()

  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private hardwareAcceleration: HardwareAcceleration
  private config: VideoDecoderConfig | null = null
  private decodingFrame: number | null = null
  private isDecoding = false
  private deferredLoading = createDeferred()

  private cache: Cache | null = null
  private cacheKey: string
  private chunkFirstFrame: number[] = []
  private loadedChunks = new Set<number>()
  private loadingChunks = new Set<number>()
  private retryAt = new Map<number, number>()
  private abortControllers = new Set<AbortController>()
  private direction: 1 | -1 = 1
  private frameWaiters = new Map<number, Array<() => void>>()

  loading: Promise<void>

  constructor(file: string, options: ActiveFrameEngineOptions) {
    this.loading = this.deferredLoading.promise
    this.canvas = options.canvas
    const ctx = options.canvas.getContext("2d")
    if (!ctx) throw new Error("Canvas 2D context unavailable")
    this.ctx = ctx
    this.hardwareAcceleration = options.hardwareAcceleration ?? "prefer-hardware"
    this.file = file
    this.cacheKey = options.cacheKey ?? file
    this.init().catch((e) => {
      console.error("ActiveFrame init failed:", this.file, e)
      this.deferredLoading.reject(e)
    })
  }

  private async init() {
    if (!this.file) return

    const [manifest, cache] = await Promise.all([
      this.loadManifest(this.file),
      openCache(),
    ])

    if (!this.enabled) return

    this.manifest = manifest
    this.cache = cache

    manifest.frames.forEach((frame, index) => {
      this.framesByTimestamp.set(frame.t, index)
      if (this.chunkFirstFrame[frame.c] === undefined) {
        this.chunkFirstFrame[frame.c] = index
      }
    })

    this.removeStaleChunks()
    await this.initDecoder()

    if (!this.enabled) {
      this.decoder?.close()
      this.decoder = null
      return
    }

    await this.loadChunk(0)
    this.pump()
    this.deferredLoading.resolve()
  }

  private async loadManifest(file: string): Promise<Manifest> {
    const res = await fetch(file)
    if (!res.ok) throw new Error(`Manifest request failed: ${res.status}`)
    return (await res.json()) as Manifest
  }

  private chunkUrl(index: number) {
    return new URL(this.manifest!.chunks[index]!.file, this.file!).href
  }

  private async removeStaleChunks() {
    if (!this.cache || !this.manifest?.chunks.length) return

    const current = this.manifest.chunks.map((_, index) => this.chunkUrl(index))
    const keep = new Set(current)
    const indexUrl = INDEX_PREFIX + encodeURIComponent(this.cacheKey)

    try {
      const previous = await this.cache.match(indexUrl)
      const stale: string[] = previous ? await previous.json() : []
      for (const url of stale) {
        if (!keep.has(url)) await this.cache.delete(url)
      }
      await this.cache.put(
        indexUrl,
        new Response(JSON.stringify(current), {
          headers: { "Content-Type": "application/json" },
        })
      )
    } catch {
      /* best-effort */
    }
  }

  private chunkOf(frame: number) {
    return this.manifest?.frames[frame]?.c ?? 0
  }

  private nextChunkToLoad() {
    if (!this.manifest) return null

    const focus = this.chunkOf(this.desideredFrame)
    const now = Date.now()
    let best: number | null = null
    let bestScore = Infinity

    for (let index = 0; index < this.manifest.chunks.length; index++) {
      if (this.loadedChunks.has(index) || this.loadingChunks.has(index)) continue
      if ((this.retryAt.get(index) ?? 0) > now) continue

      const distance = (index - focus) * this.direction
      const score = distance >= 0 ? distance : -distance * 2

      if (score < bestScore) {
        bestScore = score
        best = index
      }
    }

    return best
  }

  private pump() {
    while (this.loadingChunks.size < MAX_PARALLEL_LOADS) {
      const next = this.nextChunkToLoad()
      if (next === null) return
      this.loadChunk(next)
    }
  }

  private async loadChunk(index: number) {
    if (
      !this.manifest ||
      this.loadedChunks.has(index) ||
      this.loadingChunks.has(index)
    ) {
      return
    }

    const url = this.chunkUrl(index)
    const controller = new AbortController()

    this.loadingChunks.add(index)
    this.abortControllers.add(controller)

    try {
      const cached = await this.cache?.match(url).catch(() => undefined)
      let buffer: ArrayBuffer

      if (cached) {
        buffer = await cached.arrayBuffer()
      } else {
        const isNeededNow = index === this.chunkOf(this.desideredFrame)
        const res = await fetch(url, {
          signal: controller.signal,
          priority: isNeededNow ? "high" : "low",
          cache: this.cache ? "no-store" : "default",
        } as RequestInit)

        if (!res.ok) throw new Error(`Chunk request failed: ${res.status}`)

        buffer = await res.arrayBuffer()
        this.cache
          ?.put(
            url,
            new Response(buffer, {
              headers: { "Content-Type": "application/octet-stream" },
            })
          )
          .catch(() => {})
      }

      if (!this.manifest) return

      this.attachChunk(index, buffer)
    } catch (e) {
      if (controller.signal.aborted || !this.file) return

      console.error("ActiveFrame chunk failed:", url, e)
      this.retryAt.set(index, Date.now() + RETRY_DELAY)
      setTimeout(() => this.pump(), RETRY_DELAY)
    } finally {
      this.loadingChunks.delete(index)
      this.abortControllers.delete(controller)
      this.pump()
    }
  }

  private attachChunk(index: number, buffer: ArrayBuffer) {
    const frames = this.manifest!.frames

    for (
      let i = this.chunkFirstFrame[index]!;
      i < frames.length && frames[i]!.c === index;
      i++
    ) {
      const frame = frames[i]!
      frame.data = new Uint8Array(buffer, frame.o, frame.l)
    }

    this.loadedChunks.add(index)
    this.retryAt.delete(index)

    if (!this.isDecoding && this.desideredFrame !== this.frame) this.decodeLoop()
  }

  private decodeDescription(description: string) {
    const binaryString = atob(description)
    const bytes = new Uint8Array(binaryString.length)
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i)
    }
    return bytes
  }

  private async initDecoder() {
    if (!this.manifest) return

    const baseConfig: VideoDecoderConfig = {
      codec: this.manifest.codec,
      codedWidth: this.manifest.width,
      codedHeight: this.manifest.height,
      colorSpace: {
        primaries: "bt709",
        transfer: "bt709",
        matrix: "bt709",
        fullRange: false,
      },
      description: this.decodeDescription(this.manifest.description),
    }

    const candidates: VideoDecoderConfig[] = [
      {
        ...baseConfig,
        hardwareAcceleration: this.hardwareAcceleration,
        optimizeForLatency: true,
      },
      { ...baseConfig, hardwareAcceleration: this.hardwareAcceleration },
      { ...baseConfig, optimizeForLatency: true },
      { ...baseConfig },
    ]

    this.config = null

    for (const candidate of candidates) {
      const support = await VideoDecoder.isConfigSupported(candidate)
      if (support.supported) {
        this.config = candidate
        break
      }
    }

    if (!this.config) throw new Error("Decoder not supported")

    this.decoder = new VideoDecoder({
      output: this.outputFrame.bind(this),
      error: (e) => console.error("Decoder error:", e),
    })

    this.decoder.configure(this.config)
  }

  private drawCover(frame: VideoFrame) {
    const { width: destW, height: destH } = this.canvas
    const sw = frame.displayWidth ?? frame.codedWidth
    const sh = frame.displayHeight ?? frame.codedHeight
    const scale = Math.max(destW / sw, destH / sh)
    const tw = sw * scale
    const th = sh * scale

    this.ctx.imageSmoothingEnabled = true
    this.ctx.imageSmoothingQuality = "high"
    this.ctx.drawImage(
      frame,
      0,
      0,
      sw,
      sh,
      (destW - tw) / 2,
      (destH - th) / 2,
      tw,
      th
    )
  }

  private outputFrame(frame: VideoFrame) {
    if (!this.enabled) {
      frame.close()
      return
    }

    const timestampToFrameId = this.framesByTimestamp.get(frame.timestamp)

    if (
      timestampToFrameId === undefined ||
      timestampToFrameId !== this.decodingFrame
    ) {
      frame.close()
      return
    }

    this.frame = timestampToFrameId

    try {
      this.drawCover(frame)
    } finally {
      this.notifyFrame(timestampToFrameId)
      frame.close()
    }
  }

  private notifyFrame(id: number | null) {
    if (id == null) return

    const waiters = this.frameWaiters.get(id)
    if (!waiters) return

    this.frameWaiters.delete(id)
    waiters.forEach((fn) => fn())
  }

  whenFrame(id: number, timeoutMs = 2500) {
    if (this.frame === id) return Promise.resolve()

    return new Promise<void>((resolve) => {
      const waiters = this.frameWaiters.get(id) ?? []
      const done = () => resolve()
      waiters.push(done)
      this.frameWaiters.set(id, waiters)

      setTimeout(() => {
        const current = this.frameWaiters.get(id)
        if (!current) return
        this.frameWaiters.set(
          id,
          current.filter((fn) => fn !== done)
        )
        resolve()
      }, timeoutMs)
    })
  }

  resize(width: number, height: number) {
    this.canvas.width = width
    this.canvas.height = height
    this.redraw()
  }

  redraw() {
    if (this.frame === null) return
    const target = this.frame
    this.frame = null
    this.setFrame(target)
  }

  setFrame(desideredFrame: number) {
    if (!this.manifest || !this.decoder) return

    desideredFrame = Math.round(Number(desideredFrame))
    const maxFrame = Math.max(0, this.manifest.totalFrames - 1)
    desideredFrame = Math.min(Math.max(desideredFrame, 0), maxFrame)

    if (desideredFrame !== this.desideredFrame) {
      this.direction = desideredFrame > this.desideredFrame ? 1 : -1
    }

    this.desideredFrame = desideredFrame
    this.pump()

    if (!this.enabled) return
    if (this.isDecoding) return

    this.decodeLoop()
  }

  private resolveTarget() {
    const manifest = this.manifest!
    const desired = this.desideredFrame
    const focus = this.chunkOf(desired)

    if (this.loadedChunks.has(focus)) return desired

    for (let distance = 1; distance < manifest.chunks.length; distance++) {
      const before = focus - distance
      const after = focus + distance

      if (before >= 0 && this.loadedChunks.has(before)) {
        return this.chunkFirstFrame[before + 1]! - 1
      }

      if (after < manifest.chunks.length && this.loadedChunks.has(after)) {
        return this.chunkFirstFrame[after]!
      }
    }

    return null
  }

  private async decodeLoop() {
    this.isDecoding = true

    try {
      while (this.enabled && this.decoder && this.manifest) {
        const target = this.resolveTarget()

        if (target === null || target === this.frame) break

        this.decodingFrame = target
        this.decodeFromKeyFrame(target)

        // Windows Media Foundation buffers until flush; without it scrub skips frames
        await this.decoder.flush()

        if (this.frame !== target) break
      }
    } catch {
      /* closed / errored decoder */
    } finally {
      this.isDecoding = false
    }
  }

  private decodeFromKeyFrame(target: number) {
    if (!this.manifest || !this.decoder) return

    const frames = this.manifest.frames
    let keyIndex = target
    while (keyIndex > 0 && frames[keyIndex]?.ty !== "key") keyIndex--

    for (let i = keyIndex; i <= target; i++) {
      const f = frames[i]
      if (!f?.data) break

      this.decoder.decode(
        new EncodedVideoChunk({
          type: f.ty,
          timestamp: f.t,
          data: f.data,
        })
      )
    }
  }

  destroy() {
    this.frameWaiters.forEach((waiters) => waiters.forEach((fn) => fn()))
    this.frameWaiters.clear()
    this.abortControllers.forEach((controller) => controller.abort())
    this.abortControllers.clear()
    this.decoder?.close()
    this.decoder = null
    this.manifest = null
    this.file = null
    this.enabled = false
    this.framesByTimestamp.clear()
    this.loadedChunks.clear()
    this.loadingChunks.clear()
    this.retryAt.clear()
  }
}
