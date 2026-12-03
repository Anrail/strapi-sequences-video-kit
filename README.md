# strapi-sequences-video-kit

A Strapi 5 plugin that turns an uploaded master video into a scroll sequence (the ActiveFrame
format) stored by the project's upload provider. Encoding runs on your own server with ffmpeg.

| Package | Directory | What it is |
|---|---|---|
| `strapi-sequences-video-kit` | `packages/plugin` | Strapi plugin, id `sequences-video-kit` |
| `sequences-video-kit-processor` | `packages/processor` | The encoder and its CLI `svk`; no Strapi dependency |

## What an editor gets

- A **Sequences & Video** page with a **Sequences** gallery: poster, status, size, frames, total
  weight and job progress.
- **Add**: a title, a slug (fixed after creation), a master video and, under Advanced, the asset's
  own encoding settings. The upload is chunked and resumable: pause it, or after a reload choose
  **Resume upload** on the card and select the same file. Nothing is encoded yet: the asset is
  **Ready to encode** until you press **Start encoding** (on its card, its table row or its page);
  **Stop** cancels a queued or running job.
- **Encoding settings per asset**, on top of the defaults: frame rate, presets and the codecs of
  each, CRF per output, GOP per preset, chunk size, poster time, fallback MP4 (on/off, width, CRF).
  Every field explains itself in the admin. Saving encodes nothing; it marks the affected variants
  out of date. The frame rate is fixed once the asset has published variants (create a new asset
  to change it); replacing the master marks every variant out of date.
- Encoded variants (width and codec), a poster and a fallback MP4.
- An asset page with the variants table, jobs (progress, log, *Retry*, *Cancel*), *Delete* and a
  copy field: slug, content API URL, the manifest URL of each variant and a code snippet.

## Not in this version

- The `remote` processor mode (a worker that polls the server) comes later; `server` and
  `local-cli` work.
- The 2560 preset is off by default until it is checked on devices.
- No Mux or other video service, no private buckets or signed URLs. Front code is example code to
  copy ([`front/`](packages/plugin/front/README.md)), not a package.

## Requirements

- Strapi 5, Node 20–24, one Strapi process (no cluster mode).
- On the server: `ffmpeg` and `ffprobe` 6.1 or newer, with the `libx264` and `libx265` encoders
  (`aac` too, for streams later).
- A working directory on disk (see [Working directory](#working-directory)).

## Install

```bash
pnpm add strapi-sequences-video-kit
```

The processor comes as its dependency. `config/plugins.ts`:

```ts
export default ({ env }) => ({
  'sequences-video-kit': {
    enabled: true,
    config: {
      workDir: env('SVK_WORK_DIR'),
      // Optional; an unset variable keeps the default.
      processorCommand: env('SVK_PROCESSOR_COMMAND'),
      ffmpegPath: env('SVK_FFMPEG'),
      ffprobePath: env('SVK_FFPROBE'),
      maxMasterBytes: 4 * 1024 * 1024 * 1024,
    },
  },
  // Masters go through the upload service, which has its own limit (default 1 GB).
  upload: { config: { sizeLimit: 4 * 1024 * 1024 * 1024 } },
});
```

Keep the rest of an existing `upload` block (provider and its options). Rebuild the admin
(`pnpm build`), restart Strapi and check the status card under
**Settings → Global → Sequences & Video**.

### As a local plugin from a tarball

For a project that keeps local plugins in `src/plugins`. Build the tarballs in this repository:

```bash
pnpm install && pnpm -r build
pnpm --filter strapi-sequences-video-kit pack --pack-destination /path/to/tarballs
pnpm --filter sequences-video-kit-processor pack --pack-destination /path/to/tarballs
```

Unpack the plugin in the Strapi project:

```bash
mkdir -p src/plugins/sequences-video-kit
tar -xzf /path/to/tarballs/strapi-sequences-video-kit-0.1.0.tgz \
  -C src/plugins/sequences-video-kit --strip-components=1
```

Add `resolve` to the plugin's block in `config/plugins`:

```ts
'sequences-video-kit': {
  enabled: true,
  resolve: './src/plugins/sequences-video-kit',
  config: { workDir: env('SVK_WORK_DIR') },
},
```

The plugin's server code loads `sequences-video-kit-processor`, so Node must find that package
from the plugin folder. Either:

- put the processor and its dependency `mp4box` in
  `src/plugins/sequences-video-kit/node_modules`; or
- add the processor tarball as a dependency of the project, with the project's package manager.

`processorCommand` can point at a globally installed `svk` instead (for example `svk`, or an array
`['/path/to/node', '/path/to/svk.js']`). It changes only which CLI is spawned: the package must
still be found from the plugin folder, although `mp4box` is then not needed there. Rebuild the
admin and restart.

## Configuration

Keys of `config` in `config/plugins.ts`. The plugin does not read the environment variables by
itself: wire them as above. It passes `ffmpegPath` and `ffprobePath` to the CLI as `SVK_FFMPEG` and
`SVK_FFPROBE`, replacing values set in Strapi's environment. An invalid value stops the boot.

| Key | Env var (by convention) | Default | Meaning |
|---|---|---|---|
| `workDir` | `SVK_WORK_DIR` | `null` | Working directory. Without a valid one, uploads and encoding are off |
| `processorCommand` | `SVK_PROCESSOR_COMMAND` | `null` | Command that runs the CLI: an array, or a string split on spaces. `null` runs the dependency's `bin/svk.js` with Strapi's Node |
| `ffmpegPath` | `SVK_FFMPEG` | `'ffmpeg'` | ffmpeg executable |
| `ffprobePath` | `SVK_FFPROBE` | `'ffprobe'` | ffprobe executable |
| `maxMasterBytes` | — | `4294967296` (4 GiB) | Largest accepted master |
| `partBytes` | — | `33554432` (32 MiB) | Upload part size, 1 MiB to 95 MiB |
| `uploadTtlHours` | — | `24` | Idle upload sessions expire after this |
| `retiredTtlHours` | — | `24` | Replaced variant revisions are deleted after this |
| `leaseSeconds` | — | `120` | Worker lease without a heartbeat; unused until the worker modes exist |
| `maxAttempts` | — | `3` | Attempts before a job with temporary failures fails |
| `nice` | — | `19` | Priority of the encoding ffmpeg, -20 to 19 |
| `threads` | — | `0` | ffmpeg `-threads`; `0` is automatic |

### Encoding settings

Kept in the plugin store, separate from `config`. This version uses these defaults:

| Setting | Default |
|---|---|
| Processor mode | `server`: one job at a time, inside the Strapi process |
| Sequence presets (max width) | `720` H.264; `1280` H.264; `1920` H.264 and H.265; `2560` both, disabled |
| Quality | GOP 12; CRF 23 for H.264, 27 for H.265 |
| Chunk size | 1 MiB (target) |
| Fallback MP4 | H.264, max width 720, CRF 26 |
| Stream settings (for later) | 480p, 720p and 1080p rungs; small master up to 480p; 30 fps at most |
| Frame rate | 30 fps (1 to 60) |
| Copy snippet | `<CommonVideoScroller slug="{{slug}}" section=".your-section" />` |

A source faster than the frame rate (the asset's own, else the default) is re-timed to it. A preset wider than the source is skipped, unless
its codec would be left with no output.

## Upload limits

- The upload plugin's `sizeLimit` is 1 GB by default and is enforced inside the upload service. A
  project with a lower value (for example 55 MB) must raise it for masters.
- A master must not exceed the smaller of `sizeLimit` and `maxMasterBytes`. The upload is refused
  at the start with a message that names the setting; the status card shows both.
- The file is sent in parts of `partBytes`. The cap is 95 MiB because Cloudflare limits the body
  of a proxied request to 100 MB (Free and Pro). Other reverse proxies must also accept a body of
  `partBytes` (nginx: `client_max_body_size`).

## Working directory

`workDir` holds uploads in progress and job files. Create it before starting Strapi, give an
absolute path, and make sure that it:

- is writable by the user that runs Strapi;
- is not a tmpfs (on many Linux servers `/tmp` is memory);
- is not inside the project directory.

An upload needs free space of at least the master plus 1 GiB, and twice that with the local upload
provider. If the check fails at boot, Strapi starts with a warning and no job runner: fix the
directory and restart.

## Storage

Every file is stored and deleted through the upload service; the plugin never writes to the bucket
or `public/uploads` itself.

```
Video Kit/Sequences/<slug>/                 master, poster, fallback MP4
Video Kit/Sequences/<slug>/1920-h264.r1/    manifest (.json) and its chunks (.bin)
Video Kit/Sequences/<slug>/1920-h265.r1/    ...
```

- Each revision of a sequence output has its own Media Library folder. A manifest names its chunks
  by bare stored name, so they must stay together.
- **Do not move `Video Kit` folders by hand.**
- With `strapi-plugin-uni-storage`, use **0.1.2 or newer**: older versions orphan the objects of a
  moved folder on delete.
- *Delete* on an asset removes its folder and files. Deleting its poster, fallback or a variant file
  in the Media Library marks the asset *Broken*.
- **Masters are public objects** under an unguessable URL. Do not upload material that must stay
  private.

## CDN and CORS

Cloudflare caches `.bin` and `.mp4` by default, but not `.json` (nor `.m3u8`, used by streams
later). Add one Cache Rule on the CDN host that makes these two extensions eligible for cache.
Stored names are unique, so a long edge TTL is safe.

A player that fetches the files from another origin needs the bucket or CDN to allow cross-origin
`GET` from the frontend.

The scrub preview in the admin fetches manifests and chunks from the media host, so the bucket needs the read-only CORS rule (`GET`, `HEAD`) and the admin CSP must allow the host in `connect-src` (Strapi's default `connect-src` already allows `https:`).

## Permissions

Admin actions, under **Settings → Administration panel → Roles → Plugins** (Super Admin has all):

| Action | Allows |
|---|---|
| `plugin::sequences-video-kit.read` | Open the page, see assets and the status card |
| `plugin::sequences-video-kit.manage` | Create, upload, retry, cancel, delete (grant with `read`) |
| `plugin::sequences-video-kit.settings` | See the presets, on the settings page and in the create dialog. Without it, an asset gets every enabled preset |

Content API: `plugin::sequences-video-kit.sequence.findOne`. Grant it to the **Public** role
(**Settings → Users & Permissions plugin → Roles**) or to the frontend's API token.

## Content API

```
GET /api/sequences-video-kit/sequences/:slug
```

```json
{ "slug": "about", "title": "About", "fps": 30, "totalFrames": 239, "duration": 7.97,
  "width": 3840, "height": 2160,
  "posterUrl": "https://cdn/.../poster_x.jpg",
  "fallbackUrl": "https://cdn/.../fallback_x.mp4",
  "variants": [
    { "id": "1920-h264", "width": 1920, "height": 1080, "codec": "h264",
      "codecString": "avc1.640028", "bytes": 2900000,
      "manifestUrl": "https://cdn/.../manifest_x.json" } ] }
```

Top-level `width`, `height` and `duration` describe the master. Relative URLs (local provider) are
resolved against `server.url`, or the request's origin when it is empty. The answer is `404` when
the slug is unknown, is not a sequence or has no live variant.

Link content to an asset by storing its **slug in a plain text field**, never a relation or custom
field: Strapi does not boot when a content type references a disabled plugin.

[`front/`](packages/plugin/front/README.md) has a frame engine and Nuxt components that do this. A
front with its own `VideoScroller` must accept a slug, fetch this response and pick a variant by codec
and canvas width. Its `removeStaleChunks()` must keep an index of chunk URLs per cache key (slug
and variant id) instead of clearing the chunk directory, because with the local provider all files
share `/uploads/` and each scene would wipe the others.

### Frontend cache

A frontend that caches this response must drop it when the sequence changes: a re-encode switches
the manifests at once, a replaced poster and fallback are deleted at once, and a retired revision
is deleted after `retiredTtlHours`. The plugin emits `cloudflare-purge.content-changed`
(`{ source: 'sequences-video-kit', reason, slug }`) on the event hub when a job publishes, an
asset is deleted, obsolete variants are pruned or the title changes. With
[`strapi-cloudflare-purge`](https://www.npmjs.com/package/strapi-cloudflare-purge) 0.2.0 or later
installed this purges the frontend cache (then Cloudflare); without it nothing listens, so keep
the frontend's cache of this route shorter than `retiredTtlHours`.

## Processor CLI

The plugin runs `svk` for you. It also works alone (`pnpm add -g sequences-video-kit-processor`).

| Command | Does | Exit codes |
|---|---|---|
| `svk --version` | Prints the version | `0` |
| `svk doctor [--json]` | Reports processor, protocol, ffmpeg, ffprobe, encoders and Node | `0` ffmpeg and `libx264` found, else `1` |
| `svk probe <file> [--json]` | Reports size, fps, duration, frames, codec, audio and bytes | `0`; `2` unreadable or no video stream |
| `svk encode --spec <job.json> --out <dir>` | Encodes one job into a bundle directory | see below |
| `svk run --server <url> --job <id> [--json]` | `local-cli` mode: claims a queued job, encodes it, uploads the bundle, waits for the publish | see [Run jobs with Claude Code](#run-jobs-with-claude-code) |

- `encode` options: `--source <path>` encodes a local file instead of downloading the spec's
  `source.url`; `--progress ndjson` prints events on stdout (without it, readable progress goes to
  stderr and the bundle path to stdout). `--out` must be empty or not exist.
- Global options: `--ffmpeg` and `--ffprobe` (else `SVK_FFMPEG`, `SVK_FFPROBE`, then `PATH`).
  `--work-dir` is accepted but not used by these commands.
- `encode` exits `0` when done (also when only some outputs failed), `1` on a retryable failure,
  `2` on a permanent one (such as an invalid spec) or wrong usage, `130` when cancelled.
- The job spec (protocol 1), the bundle types and their validators are exported as
  `sequences-video-kit-processor/protocol`.

NDJSON events, one object per line with an `event` field:

| `event` | Fields |
|---|---|
| `start` | `jobId`, `outputs`, `processor`, `ffmpeg` |
| `probe` | `width`, `height`, `fps`, `duration`, `frames`, `hasAudio`, `videoCodec`, `bytes` |
| `progress` | `output`, `stage` (`encode` or `pack`), `percent`, `fps?` |
| `output` | `output`, `status` (`ok`, `skipped`, `failed`), `reason?` |
| `log` | `level`, `message` |
| `done` | `status` (`ok` or `partial`), `bundle` (path of `bundle.json`) |
| `error` | `message`, `retryable` |

## Run jobs with Claude Code

In `local-cli` mode the admin shows, on every queued job, the command that runs it:
`svk run --server <url> --job <id> --json`. Claude Code can run that command on a developer
machine, so an editor only has to say "run job 42". The agent needs the short instruction block
below in the project's `CLAUDE.md`, not the source.

### Setup (once, by a person)

1. Install the processor globally: `pnpm add -g sequences-video-kit-processor` (command `svk`),
   with `ffmpeg` and `ffprobe` on `PATH`.
2. In Strapi create an API token of type **Custom**, and under **Sequences-video-kit** tick every
   action of **worker** and nothing else.
3. Put the token in `SVK_TOKEN` in the environment Claude Code is started from, for example the
   `env` of `.claude/settings.local.json` (not committed), or keep it in a file only you can read
   and pass `--token-file` yourself. Do not commit the token.

### Block for the project's `CLAUDE.md`

Replace `<STRAPI_URL>` with the address of Strapi (no trailing slash):

```markdown
## Video Kit jobs (Strapi at <STRAPI_URL>)
- The API token is in `SVK_TOKEN`. Never print it, never pass it as an argument, never write it to a file.
- Once per session run `svk doctor --json --server <STRAPI_URL>`. Exit 0 = ready; otherwise report `problems` to the user and stop.
- To run a queued job use exactly `svk run --server <STRAPI_URL> --job <ID> --json` (the line the admin shows for the job).
- It takes minutes: run it with a 10 minute timeout or in the background. Never run it twice at once for one job.
- Read the result from the last stdout line (`"event":"summary"`): `status`, `message`, `uploaded`. Ignore the progress lines.
- Exit codes:
  - 0: report it is done. If `status` is `partial`, say which outputs failed (from `message`).
  - 1: run the same command again, it resumes. At most 3 attempts, then report.
  - 2: report the failure. Do not retry.
  - 3: report what to fix (token, its worker actions, processor version, ffmpeg) and stop.
  - 4: report that the job is not claimable (taken, finished, cancelled or not in `local-cli` mode) and stop.
  - 130: report that it was cancelled.
- Never touch `~/.svk/runs/` (resume state). Never edit the job in Strapi.
```

### Check that it works

```bash
svk doctor --json --server https://cms.example.com
```

Exit `0` and `"ok":true` mean the tools, the token and the protocol are fine. Otherwise `problems`
says what to fix, and the exit code is `1` for a missing tool or `3` for the token, the server or
the protocol.

## Development

```bash
pnpm install
pnpm -r build
pnpm -r test
pnpm -r test:ts
pnpm --filter strapi-sequences-video-kit verify
```

Tests that need ffmpeg or the legacy scripts are skipped unless these are set:

```bash
# real ffmpeg
SVK_FFMPEG=ffmpeg pnpm --filter sequences-video-kit-processor test
# also compare the output with the legacy encode-af.cjs and pack-sequence.mjs
SVK_FFMPEG=ffmpeg SVK_LEGACY_SCRIPTS=/path/to/frontend/scripts \
  pnpm --filter sequences-video-kit-processor test
```

## License

[MIT](LICENSE)
