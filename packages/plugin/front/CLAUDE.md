# Brief for a coding agent: add strapi-sequences-video-kit to a front

Use this file when you are asked to show a stream or a scroll sequence of
`strapi-sequences-video-kit` on a website. It does not apply to work on the plugin itself. The
human guide, with props, events and rules, is [`README.md`](README.md): read it before you start.

## Inputs to establish first

- **The framework.** These steps are for Nuxt 3.15+ or 4. For another framework, copy only
  `stream-player.ts`, `types.ts` and `sequence/`. Port `nuxt/SvkStream.vue` and
  `nuxt/SvkSequence.vue` and keep their behaviour (README, "Integration rules"). Ask the user before
  you port.
- **The Strapi URL** for each environment. Ask the user; never guess it.
- **The source folder**: `node_modules/strapi-sequences-video-kit/front/` of the Strapi project, or
  this folder in the plugin repository. Read its version from the `package.json` next to it.
- **Where the videos go**: which pages, which fields hold the slugs, and which streams are
  backgrounds and which are players.

## Steps (Nuxt)

1. **Copy** `stream-player.ts`, `types.ts`, `sequence/` and `nuxt/` into `<srcDir>/lib/svk/`, keeping
   the layout. In Nuxt 4 that is `app/lib/svk/`; in Nuxt 3 it is `lib/svk/`. Do not copy
   `README.md`, `CLAUDE.md` or `tsconfig.json`.
2. **Header**: add `// Copied from strapi-sequences-video-kit@<version>, front/<path>.` as the first
   line of each `.ts` file. In a `.vue` file, add the same text as an HTML comment on the first line.
   Change nothing else in the copied code unless the user asks you to.
3. **Configure** `nuxt.config.ts` by merging into the existing config:
   - add `{ path: '~/lib/svk/nuxt', pattern: '*.vue', pathPrefix: false }` to `components`;
   - if `components` was not set before, also add `'~/components'`, because the array replaces the
     default;
   - set `runtimeConfig.public.sequencesVideoKit.strapiUrl`. The deploy sets
     `NUXT_PUBLIC_SEQUENCES_VIDEO_KIT_STRAPI_URL`.
4. **Use** the components where the user asked:
   - `<SvkStream v-if="x.video" :slug="x.video" />`;
   - `mode="player"` for content the visitor starts;
   - `eager` only above the fold;
   - `<SvkSequence>` goes directly inside a section taller than the viewport, sticky and
     `100vh` high (README example).

   Import composables explicitly from `~/lib/svk/nuxt/...`.
5. **Strapi side.** Tell the user what they must do, because you cannot verify it from the front:
   - give the Public role `findOne` of `sequence` and `stream` of `sequences-video-kit`;
   - allow the front's origin in CORS, on both Strapi and the media host.

## Rules you must not break

- Do not install hls.js, video.js or GSAP for this. The player and the engine need neither.
- Do not point `stream-player.ts` at HLS that this plugin did not encode.
- Do not check `canPlayType` before MSE. Chrome answers it, but its built-in HLS cannot play these
  streams.
- Do not mount several streams eagerly. In sliders, render only the active slide's stream.
- Do not pass entry ids or URLs to the components; they take slugs.
- Do not add a Strapi token on the front. The endpoints are public.

## Check before you report done

- `nuxi typecheck` (or the project's typecheck) passes, and the build passes.
- In a browser, over HTTPS or on `localhost`:
  - a background stream plays muted, with the poster first;
  - a player loads nothing before ▶;
  - a sequence scrubs on scroll and fires `ready`;
  - the console has no errors from `svk`.
- Report:
  - the files you copied and the plugin version;
  - the config changes;
  - the places where you used the components;
  - the Strapi-side steps left to the user.
