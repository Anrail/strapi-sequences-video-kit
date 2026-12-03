# Front code for strapi-sequences-video-kit

This folder is example code for showing the plugin's streams and scroll sequences on a website. It
ships with the plugin (`node_modules/strapi-sequences-video-kit/front/`, or this folder in the
repository).

**Copy the files into the front. Do not import them from `node_modules`.** The front owns its copy
and may adapt it. A coding agent can do the whole set-up by following [`CLAUDE.md`](CLAUDE.md).

| Path | What it is | Framework |
|---|---|---|
| `stream-player.ts` | HLS player over Media Source Extensions, about 2 kB gzip. It reads only the format this plugin writes | none |
| `types.ts` | Types of both content API responses | none |
| `sequence/` | Frame engine (WebCodecs to canvas), chunk cache, manifest, scroll progress, variant choice, preload | none |
| `nuxt/` | `<SvkStream>`, `<SvkSequence>`, `useSvkStream`, `useSvkSequence`, `preloadSvkSequence` | Nuxt 3.15+ / 4 |

The examples were checked in a Nuxt 4 app; they need no hls.js and no GSAP. For another framework,
keep `stream-player.ts`, `types.ts` and `sequence/`, and port the two `.vue` files: they hold all
the lifecycle rules (lazy mount, poster, MSE before native HLS, the fallback video).

## Set-up in Nuxt

1. Copy `stream-player.ts`, `types.ts`, `sequence/` and `nuxt/` to `~/lib/svk/` (`app/lib/svk/` in
   Nuxt 4, `lib/svk/` in Nuxt 3), keeping the layout. Put a header in each copied file:
   `// Copied from strapi-sequences-video-kit@<version>, front/<path>.`
2. `nuxt.config.ts`:

   ```ts
   export default defineNuxtConfig({
     components: [
       '~/components', // the array replaces the default, so keep it
       { path: '~/lib/svk/nuxt', pattern: '*.vue', pathPrefix: false },
     ],
     runtimeConfig: {
       public: { sequencesVideoKit: { strapiUrl: 'https://strapi.example.com' } },
     },
   });
   ```

   `NUXT_PUBLIC_SEQUENCES_VIDEO_KIT_STRAPI_URL` overrides the URL where the app runs. Without a URL
   the composables, and so both components, throw.
3. Composables are imported explicitly:
   `import { useSvkStream } from '~/lib/svk/nuxt/useSvkStream';`.

## `<SvkStream>`

An adaptive HLS stream.

```vue
<SvkStream v-if="page.video" :slug="page.video" />
<SvkStream slug="showreel" mode="player" />
```

| Prop | Type | Default | Meaning |
|---|---|---|---|
| `slug` | `string` | required | Slug of the stream. Read once: add `:key="slug"` if it changes on a mounted component |
| `mode` | `'background' \| 'player'` | the asset's `mode` | See below |
| `poster` | `string` | the asset's posters | URL that replaces the poster |
| `eager` | `boolean` | `false` | Mount the video at once instead of near the viewport (above the fold) |

No events. Attributes such as `class` and `style` go to the box.

- The box keeps the aspect ratio of the master. Your class can restyle it (for example
  `position: absolute; inset: 0; height: 100%` for a full-bleed background).
- The video mounts when the box comes within 200 px of the viewport. Until then the poster shows,
  and for a background it stays until the first frame (`posterUrlSmall` under 768 px).
- `background`: muted, looped, `playsinline`, autoplay, no controls; under 768 px it plays the small
  playlist. If the browser blocks autoplay, the poster stays.
- `player`: native controls, `preload="none"`; media loads on the first play.
- Playback goes through `stream-player.ts` wherever Media Source Extensions exist. Native HLS is
  used only without MSE, where `canPlayType('application/vnd.apple.mpegurl')` answers (iPhone
  Safari): newer Chrome answers it too, but its built-in player does not play these streams. With
  neither, the poster shows.

## `<SvkSequence>`

A scroll sequence drawn on a canvas.

```vue
<section class="scene">
  <SvkSequence slug="about" class="pinned" />
</section>

<style>
.scene { height: 400vh; }
.pinned { position: sticky; top: 0; height: 100vh; }
</style>
```

| Prop | Type | Default | Meaning |
|---|---|---|---|
| `slug` | `string` | required | Slug of the sequence. Read once: add `:key="slug"` if it changes on a mounted component |
| `progress` | `number` (0..1) | none | When given, the page drives the sequence and no scroll is watched |
| `scrollTarget` | `HTMLElement \| string` | the parent element | Element, or selector, whose scroll drives the sequence |
| `eager` | `boolean` | `false` | Load at once instead of near the viewport |

| Event | Payload | When |
|---|---|---|
| `ready` | none | The first frame is on the canvas (or the fallback video has data) |
| `loadprogress` | `loaded: number, total: number` | Chunks in memory, out of all chunks. Not emitted by the fallback video |

- Progress is 0 when the top of the scroll target reaches the top of the viewport, and 1 when its
  bottom reaches the bottom of the viewport. So the target must be taller than the viewport; the
  default target is the parent, so put the component directly in the tall section.
- The box takes the full width and the master's aspect ratio unless your CSS gives it a height. The
  picture is drawn `object-fit: cover`. The poster shows until the first frame.
- The variant is chosen once, at start: H.265 when the browser accepts it, else H.264. The width is
  the narrowest that covers the box times the device pixel ratio (capped at 2), else the widest.
- With your own timeline (GSAP or other): `<SvkSequence slug="about" :progress="progress" eager />`.

## Composables

```ts
const { data, error, status } = useSvkStream('showreel'); // SvkStreamResponse
const { data: sequence } = useSvkSequence('about'); // SvkSequenceResponse
await preloadSvkSequence('about');
```

- `useSvkStream(slug)` and `useSvkSequence(slug)` are `useFetch` of
  `/api/sequences-video-kit/streams/:slug` and `/sequences/:slug`, keyed by slug.
- `preloadSvkSequence(slug)` fetches into the cache every chunk this browser would play (sized for
  the viewport width), without a canvas. Call it where the Nuxt context exists (a plugin, route
  middleware, `setup`). It does nothing on the server, without WebCodecs or without Cache Storage,
  and only logs a failed request.

## Integration rules

- **The field value is a slug.** A text field or the plugin's custom field stores the slug of the
  asset; pass it to the component, and skip the component when the field is empty.
- **Permissions.** Give the Public role `findOne` of both `sequence` and `stream` of
  `sequences-video-kit`. The code sends no token.
- **CORS.** Strapi must allow the front's origin, and so must the host of the media files:
  playlists, media ranges, manifests and chunks are read with `fetch`.
- **Background or player.** A background is decoration: silent, looping, no controls, about one
  segment ahead. A player is content the visitor starts: controls, sound if the asset has it,
  nothing loaded before play.
- **Never mount many streams at once.** Keep `eager: false` below the fold. In a slider, render
  `<SvkStream>` for the active slide only.
- **Sequences need WebCodecs.** Without it the fallback MP4 plays, seeking with the progress;
  without a fallback the poster stays. The code does not decide by screen size: if phones should
  see something else, leave the component out there.
- **Secure context.** WebCodecs and Cache Storage need HTTPS (or `localhost`).
- **Caching.** Chunks are kept in Cache Storage (`svk-sequences-v1`) with one index per slug and
  variant. A re-encoded sequence drops only its own stale chunks on the next load. Streams, posters
  and manifests use the ordinary HTTP cache.
- **Test streams on an iPhone too**: without MSE it plays HLS natively, without `stream-player.ts`.
  Never check `canPlayType` before MSE: Chrome answers it but cannot play these streams.
- **Do not point `stream-player.ts` at other HLS streams**: it reads only this plugin's format.

## Updating a copy

Compare the copy's header with the installed plugin version, diff the copy against the new
`front/` and carry the changes over, keeping the front's own edits.
