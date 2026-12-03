<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from '#imports';

import { useSvkSequence } from './useSvkSequence';
import type { SvkSequenceResponse, SvkSequenceVariant } from '../types';
import { chunkCacheKey } from '../sequence/cache';
import { SvkSequenceEngine } from '../sequence/engine';
import { watchScroll } from '../sequence/scroll';
import { MAX_DPR, selectVariant } from '../sequence/select';

const props = withDefaults(
  defineProps<{
    /** Slug of the sequence: the value of the entry's field. Read once; use `:key` to change it. */
    slug: string;
    /** 0..1. When given, the page drives the sequence and the scroll is not watched. */
    progress?: number;
    /** The element (or its selector) whose scroll drives the sequence. Default: the parent. */
    scrollTarget?: HTMLElement | string | null;
    /** Load at once instead of near the viewport. */
    eager?: boolean;
  }>(),
  { progress: undefined, scrollTarget: undefined, eager: false }
);

const emit = defineEmits<{
  /** The first frame (or the fallback video) can be seen. */
  ready: [];
  /** Chunks loaded, out of all chunks. */
  loadprogress: [loaded: number, total: number];
}>();

const { data } = useSvkSequence(props.slug);

const root = ref<HTMLElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const video = ref<HTMLVideoElement | null>(null);
const near = ref(false);
const painted = ref(false);
const fallback = ref(false);
const scrolled = ref(0);
const position = computed(() => Math.min(1, Math.max(0, props.progress ?? scrolled.value)));

let engine: SvkSequenceEngine | null = null;
let observer: IntersectionObserver | null = null;
let resizeObserver: ResizeObserver | null = null;
let stopScroll: (() => void) | null = null;
let sought: number | null = null;
let disposed = false;

const seekEngine = () => {
  const total = data.value?.totalFrames;
  if (engine && total) engine.seek(position.value * ((engine.manifest?.totalFrames ?? total) - 1));
};

/** Moves the fallback video to the position; one seek at a time. */
const seekVideo = () => {
  const element = video.value;
  if (!element || element.seeking || !Number.isFinite(element.duration)) return;
  const time = position.value * element.duration;
  if (sought !== null && Math.abs(time - sought) < 0.001) return;
  sought = time;
  element.currentTime = time;
};

const onVideoData = () => {
  if (painted.value) return;
  painted.value = true;
  emit('ready');
};

/** The canvas takes the pixels of its box, but never more than the variant holds. */
const sizeCanvas = (variant: SvkSequenceVariant) => {
  const element = canvas.value;
  if (!element) return;
  const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
  let width = element.clientWidth * dpr;
  let height = element.clientHeight * dpr;
  const scale = Math.min(1, variant.width / width, variant.height / height);
  width = Math.max(1, Math.round(width * scale));
  height = Math.max(1, Math.round(height * scale));
  if (element.width !== width || element.height !== height) engine?.resize(width, height);
};

const start = async (sequence: SvkSequenceResponse) => {
  if (typeof VideoDecoder === 'undefined') {
    fallback.value = Boolean(sequence.fallbackUrl);
    return;
  }
  const picked = await selectVariant(sequence.variants, {
    cssWidth: root.value!.clientWidth,
    dpr: window.devicePixelRatio,
  });
  if (disposed || !picked || !canvas.value) return;
  const { variant, manifest } = picked;
  engine = new SvkSequenceEngine({
    canvas: canvas.value,
    manifestUrl: variant.manifestUrl,
    manifest,
    cacheKey: chunkCacheKey(props.slug, variant.id),
    onProgress: (loaded, total) => emit('loadprogress', loaded, total),
    onFirstFrame: () => {
      painted.value = true;
      emit('ready');
    },
  });
  sizeCanvas(variant);
  resizeObserver = new ResizeObserver(() => sizeCanvas(variant));
  resizeObserver.observe(canvas.value);
  seekEngine();
  try {
    await engine.load();
    seekEngine();
  } catch (error) {
    if (!disposed) console.warn('[svk-sequence]', props.slug, error);
  }
};

const bindScroll = () => {
  stopScroll?.();
  stopScroll = null;
  if (props.progress !== undefined) return;
  const target =
    typeof props.scrollTarget === 'string'
      ? document.querySelector(props.scrollTarget)
      : (props.scrollTarget ?? root.value?.parentElement);
  if (target) stopScroll = watchScroll(target, (progress) => (scrolled.value = progress));
  else console.warn('[svk-sequence] scroll target not found', props.scrollTarget);
};

// A template ref passed as `scrollTarget` may arrive after the mount.
watch([() => props.scrollTarget, () => props.progress === undefined], bindScroll, {
  flush: 'post',
});

watch(position, () => {
  seekEngine();
  seekVideo();
});

// Both change only once: the box comes near, and the answer arrives.
const stopStart = watch(
  () => (near.value ? data.value : null),
  (sequence) => {
    if (!sequence) return;
    stopStart();
    void start(sequence);
  },
  { flush: 'post' }
);

onMounted(() => {
  bindScroll();
  if (props.eager) {
    near.value = true;
    return;
  }
  observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      near.value = true;
      observer?.disconnect();
    },
    { rootMargin: '200px' }
  );
  observer.observe(root.value!);
});

onBeforeUnmount(() => {
  disposed = true;
  stopScroll?.();
  observer?.disconnect();
  resizeObserver?.disconnect();
  engine?.destroy();
  engine = null;
});
</script>

<template>
  <div
    ref="root"
    class="svk-sequence"
    :style="{ aspectRatio: data ? `${data.width} / ${data.height}` : undefined }"
  >
    <video
      v-if="fallback"
      ref="video"
      class="svk-sequence__media"
      :src="data?.fallbackUrl ?? undefined"
      :muted="true"
      preload="auto"
      playsinline
      @loadedmetadata="seekVideo"
      @loadeddata="onVideoData"
      @seeked="seekVideo"
    />
    <canvas v-else ref="canvas" class="svk-sequence__media" role="img" :aria-label="data?.title" />
    <picture v-if="!painted && data?.posterUrl">
      <source v-if="data.posterUrlSmall" media="(max-width: 767px)" :srcset="data.posterUrlSmall" />
      <img class="svk-sequence__media" :src="data.posterUrl" alt="" decoding="async" />
    </picture>
  </div>
</template>

<style>
/* :where() has no specificity: any class of the page can restyle the box (sticky, 100vh). */
:where(.svk-sequence) {
  position: relative;
  width: 100%;
  overflow: hidden;
}
.svk-sequence__media {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  object-fit: cover;
}
</style>
