<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from '#imports';

import { useSvkStream } from './useSvkStream';
import type { SvkStreamMode } from '../types';
import { attachStream, canPlayWithMse, type StreamPlayer } from '../stream-player';

const props = withDefaults(
  defineProps<{
    /** Slug of the stream: the value of the entry's field. Read once; use `:key` to change it. */
    slug: string;
    /** Default: the mode set on the asset. */
    mode?: SvkStreamMode;
    /** Replaces the poster of the asset. */
    poster?: string;
    /** Mount the video at once instead of near the viewport. */
    eager?: boolean;
  }>(),
  { mode: undefined, poster: undefined, eager: false }
);

const { data } = useSvkStream(props.slug);

const root = ref<HTMLElement | null>(null);
const video = ref<HTMLVideoElement | null>(null);
const near = ref(false);
const playing = ref(false);
/** Decided at mount, so the server markup is the same for everyone. */
const small = ref(false);
const support = ref<'native' | 'mse' | null>(null);

const mode = computed(() => props.mode ?? data.value?.mode);
const background = computed(() => mode.value === 'background');
const showVideo = computed(() => Boolean(data.value) && near.value && support.value !== null);
const posterUrl = computed(() => props.poster ?? data.value?.posterUrl ?? undefined);
const posterUrlSmall = computed(() =>
  props.poster ? undefined : (data.value?.posterUrlSmall ?? undefined)
);
const videoPoster = computed(() => (small.value && posterUrlSmall.value) || posterUrl.value);
// A background keeps the picture over the video until it plays; a player must show its controls,
// so there the video's own poster takes over.
const showPicture = computed(
  () => Boolean(posterUrl.value) && (!showVideo.value || (background.value && !playing.value))
);

let player: StreamPlayer | null = null;
let attached: HTMLVideoElement | null = null;
let observer: IntersectionObserver | null = null;

const detach = () => {
  if (player) {
    if (attached) attached.removeEventListener('play', player.start);
    player.destroy();
    player = null;
  } else if (attached) {
    attached.removeAttribute('src');
    attached.load();
  }
  attached = null;
  playing.value = false;
};

const attach = (element: HTMLVideoElement) => {
  const stream = data.value!;
  const src = (background.value && small.value && stream.hlsUrlSmall) || stream.hlsUrl;
  attached = element;
  if (support.value === 'native') element.src = src;
  else player = attachStream(element, src, { bufferAhead: background.value ? 2 : 10 });

  if (background.value) {
    element.muted = true;
    player?.start();
    element.play().catch(() => {}); // autoplay may be blocked (Low Power Mode): the poster stays
  } else if (player) {
    element.addEventListener('play', player.start, { once: true });
  }
};

watch(
  video,
  (element) => {
    detach();
    if (element) attach(element);
  },
  { flush: 'post' }
);

onMounted(() => {
  small.value = window.matchMedia('(max-width: 767px)').matches;
  // MSE first: newer Chrome also answers canPlayType for HLS, but its built-in player does not
  // play byte-range fMP4. Native HLS only where MSE is missing (iPhone Safari).
  if (canPlayWithMse()) {
    support.value = 'mse';
  } else if (document.createElement('video').canPlayType('application/vnd.apple.mpegurl')) {
    support.value = 'native';
  }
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
  observer?.disconnect();
  detach();
});
</script>

<template>
  <div ref="root" class="svk-stream" :style="{ aspectRatio: data?.aspectRatio }">
    <video
      v-if="showVideo"
      :key="mode"
      ref="video"
      class="svk-stream__media"
      :poster="background ? undefined : videoPoster"
      :title="data?.title"
      :muted="background"
      :loop="background"
      :autoplay="background"
      :controls="!background"
      preload="none"
      playsinline
      @playing="playing = true"
    />
    <!-- <picture> picks the phone poster before any script runs. -->
    <picture v-if="showPicture">
      <source v-if="posterUrlSmall" media="(max-width: 767px)" :srcset="posterUrlSmall" />
      <img
        class="svk-stream__media"
        :src="posterUrl"
        :alt="data?.title ?? ''"
        :loading="eager ? 'eager' : 'lazy'"
        decoding="async"
      />
    </picture>
  </div>
</template>

<style>
/* :where() has no specificity: any class of the page can restyle the box. */
:where(.svk-stream) {
  position: relative;
  width: 100%;
  overflow: hidden;
  background: #111;
}
.svk-stream__media {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  object-fit: cover;
}
</style>
