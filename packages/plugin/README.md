# strapi-sequences-video-kit

A Strapi 5 plugin that turns an uploaded master video into a scroll sequence (ActiveFrame): chunked
resumable upload in the admin, encoding with ffmpeg on your server, files stored by the project's
upload provider, and a content API that a frontend reads by slug.
It also encodes self-hosted adaptive HLS streams. Front code (player, sequence engine and Nuxt
examples) is in [`front/`](front/README.md).

## Requirements

Strapi 5, Node 20–24, `ffmpeg` and `ffprobe` 6.1 or newer with `libx264`, `libx265` and `libwebp`, and a
working directory on disk, outside the project.

## Install

```bash
pnpm add strapi-sequences-video-kit
```

`config/plugins.ts`:

```ts
export default ({ env }) => ({
  'sequences-video-kit': {
    enabled: true,
    config: { workDir: env('SVK_WORK_DIR') },
  },
});
```

Raise the upload plugin's `sizeLimit` (default 1 GB) if masters are larger, rebuild the admin
(`pnpm build`) and restart Strapi. Grant `sequence.findOne` and `stream.findOne` to the Public role
or to the frontend's API token.

## Streams (HLS)

`GET /api/sequences-video-kit/streams/:slug` answers the neutral shape of a self-hosted stream,
with absolute URLs:

```json
{
  "hlsUrl": "https://cdn.example/1/2/master_x.m3u8",
  "hlsUrlSmall": "https://cdn.example/1/2/master-small_x.m3u8",
  "posterUrl": "https://cdn.example/1/2/poster_x.webp",
  "posterUrlSmall": "https://cdn.example/1/2/poster-small_x.webp",
  "aspectRatio": "16 / 9",
  "mode": "background",
  "duration": 6,
  "title": "Showreel"
}
```

`hlsUrlSmall` is `hlsUrl` when there is no small master, and `posterUrl` is `null` without a poster.
The poster is a WebP, 1920 px wide at most (`posterUrl`), with a 854 px one (`posterUrlSmall`).
`posterUrlSmall` is `posterUrl` for a poster published before the small one existed. Use
`posterUrlSmall` where you use `master-small.m3u8` (below 768 px of viewport).
`aspectRatio` is the master's width / height, reduced. The answer is 404 for an unknown slug, a
sequence, or a stream that has no published ladder yet. The route needs the action `stream.findOne`
(Settings > Users & Permissions > Roles > Public, or a token).

Playing it on the front: for Nuxt, copy the ready components from [`front/`](front/README.md)
(a coding agent can follow [`front/CLAUDE.md`](front/CLAUDE.md)). For any other front:

- Copy `front/stream-player.ts` (it ships in the npm package) into the front; it weighs about 2 kB
  gzip. Copy it, do not import it, and note the plugin version in the copy's header. It reads only
  the format this plugin writes (one fMP4 file per rung, byte ranges) and appends the bytes to
  Media Source Extensions as they arrive.
- When `canPlayWithMse()`, `const player = attachStream(video, masterUrl, { bufferAhead })`.
  Only without MSE (iPhone Safari) play natively, `video.src = master`, if
  `video.canPlayType('application/vnd.apple.mpegurl')` answers; else show the poster. Check MSE
  first: newer Chrome answers `canPlayType` too, but its built-in HLS does not play these streams.
  The master and the first media playlist are fetched at once; nothing else before `start()`.
- A background (`muted loop playsinline`, no controls) calls `player.start()` when it is in view,
  with `bufferAhead: 2` (one 2-second segment ahead). A player (controls, `preload="none"`) calls
  it on the first `play`, with `bufferAhead: 10`. Call `player.destroy()` when the video goes.
- The player starts on the smallest rung (360p by default) and moves up by the measured
  throughput, never past the first rung as wide as the video box.
- Below 768 px of viewport use `hlsUrlSmall` and `posterUrlSmall` (a `<picture>` `<source
media="(max-width: 767px)">` picks the poster before any script runs).
- hls.js still plays these files (`hls.js/light`, about 119 kB gzip) if a front prefers it.

Per-asset settings of a stream (`overrides`, all optional, absent = the default of the plugin's
Settings):

- `ladder`: `[{ "height": 720, "crf": 22 }]` — the rungs this asset uses: each `height` is one of the
  default ladder, unique, at least one; `crf` (0-51) replaces that rung's default. The maximum
  bitrate always comes from the Settings.
- `maxFps`: integer 1-60, replaces the default maximum frame rate.
- `mode`: `background` (default) or `player`, returned as is for the frontend to choose how to play.
- `audio`: keep the audio track (default off).
- `posterTime`: second of the poster frame.

Changing one of them marks the stream as outdated; nothing is encoded until Start. `fps`, `codecs`,
`gop`, `chunkBytes`, `fallback` and `crf` belong to sequences and are refused for a stream, as the
stream keys are for a sequence.

## Sequences

`GET /api/sequences-video-kit/sequences/:slug` answers the bare object of a scroll sequence, with
absolute URLs. `variants` are ordered by width, then codec:

```json
{
  "slug": "about",
  "title": "About",
  "fps": 30,
  "totalFrames": 239,
  "duration": 7.97,
  "width": 3840,
  "height": 2160,
  "posterUrl": "https://cdn.example/1/2/poster_x.webp",
  "posterUrlSmall": "https://cdn.example/1/2/poster-small_x.webp",
  "fallbackUrl": "https://cdn.example/1/2/fallback_x.mp4",
  "variants": [
    {
      "id": "1920-h264",
      "width": 1920,
      "height": 1080,
      "codec": "h264",
      "codecString": "avc1.640028",
      "bytes": 1920000,
      "manifestUrl": "https://cdn.example/1/2/manifest_x.json"
    }
  ]
}
```

`posterUrl` and `fallbackUrl` are `null` without them. `posterUrlSmall` is `posterUrl` for a poster
published before the small one existed. Use `posterUrlSmall` where you use `master-small.m3u8`
(below 768 px of viewport). The route needs the action `sequence.findOne`.

## Linking content to an asset

Content stores the asset's **slug**. A plain text field works; the plugin's custom fields store the
same string and give editors a picker:

1. In the Content-Type Builder, open a content type or a component, add a field, choose the
   **Custom** tab and pick **Video stream** or **Image sequence**.
2. In the Content Manager the field lists the assets of its kind (search by title or slug, poster,
   status, a link to the asset). The list needs the plugin's **Read** permission; without it the
   stored slug is shown read-only.

The field is a `string` column and the Content API returns the slug unchanged: fetch
`/streams/:slug` or `/sequences/:slug` with it. A slug with no asset behind it is kept and marked in
the admin.

**The plugin must stay enabled while any schema uses one of these fields**: Strapi refuses to boot
when a schema names a custom field that nobody registered.

### Text field to custom field, and back

The Content-Type Builder cannot change the type of a field. Edit the field in the schema file
instead: `src/api/<api>/content-types/<name>/schema.json` of a content type, or
`src/components/<category>/<name>.json` of a component. Change only these keys and keep the others
(`required`, `private`, `pluginOptions`, ...):

```json
"video": { "type": "string" }
```

```json
"video": { "type": "customField", "customField": "plugin::sequences-video-kit.stream" }
```

(`plugin::sequences-video-kit.sequence` for a sequence.) Both are one `string` column, so no data is
migrated in either direction. Restart Strapi and rebuild the admin afterwards.

### Media field to asset field, and back

A media field holds a file, not a slug, so the plugin converts it: add the target field in the
Content-Type Builder, then open Settings > Sequences & Video > **Convert a field** (needs the
**Edit the settings** permission). **Preview** lists what would change; **Convert** writes every row,
every locale, draft and published, without publishing or creating drafts.

- Media to stream or sequence: each video becomes the master of an asset (one per file; a file that
  already is a master of that kind reuses its asset). Encoding starts only if you tick the box.
- Stream or sequence to media: the media field gets the asset's master file.

Rows whose target already holds a value are skipped. Only single media fields are converted.
Nothing is deleted: remove the old field yourself once the result is checked.

## Running jobs on a developer machine (`local-cli`)

In `local-cli` mode the server only queues the jobs. On a machine with the processor, `svk run`
claims a job, encodes it, uploads the result, and the server publishes it. Choose the mode in
Settings of the plugin; saving a different mode moves the queued jobs to it.

1. In Strapi, open Settings > API Tokens > Create new API Token. Choose the type **Custom** and a
   long duration.
2. Under **Sequences-video-kit**, tick every action of **worker** and nothing else.
3. On the developer machine set `SVK_TOKEN` to the token, or put it in a file only you can read and
   pass `--token-file`. Never put it on the command line.
4. Install the processor (`sequences-video-kit-processor`, command `svk`) and check it with
   `svk doctor --json`.
5. Open the asset: each queued job shows the command to run, with a copy button:

   ```bash
   svk run --server <base> --job <id> --json
   ```

   `<base>` is `server.url`, or the address of the admin when it is not set.

The admin explains the same steps with the address of your Strapi already filled in: in the
plugin's Settings while this mode is selected, and behind "How does this work?" next to the command
of a queued job.

### Run jobs with Claude Code

A short instruction block for the project's `CLAUDE.md` lets Claude Code run the command above
and read its exit code. See [Run jobs with Claude Code](../../README.md#run-jobs-with-claude-code)
in the root README.

## Documentation

See the [README at the root of the repository](../../README.md) for configuration, installation as
a local plugin, upload limits, storage, CDN rules, permissions and the content API.

License: MIT.
