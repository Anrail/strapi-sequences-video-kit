# sequences-video-kit-processor

The encoder of `strapi-sequences-video-kit`: turns a master video into an ActiveFrame scroll
sequence (chunks and a manifest), a poster and a fallback MP4. It has no Strapi dependency. HLS
outputs are not supported by this version.

## Requirements

Node 20–24, and `ffmpeg` and `ffprobe` 6.1 or newer with `libx264` and `libx265`.

## Install

The Strapi plugin brings it as a dependency. To use the `svk` command alone:

```bash
pnpm add -g sequences-video-kit-processor
```

## Usage

```bash
svk doctor --json
svk probe master.mp4 --json
svk encode --spec job.json --out bundle --source master.mp4 --progress ndjson
```

`--ffmpeg` and `--ffprobe` (or `SVK_FFMPEG`, `SVK_FFPROBE`) select the executables. `encode` exits
with `0` when done, `1` on a retryable failure, `2` on a permanent failure or wrong usage and `130`
when cancelled.

The job spec and bundle types with their validators are exported as
`sequences-video-kit-processor/protocol`.

### Running a queued job (`svk run`)

```bash
export SVK_TOKEN=<custom API token with every action of Sequences-video-kit > worker>
svk run --server https://cms.example.com --job 42 --json
```

For a Strapi project in `local-cli` mode, `svk run` claims the queued job, downloads the master (or
uses `--source`), encodes it, uploads the bundle and waits until the server has published it. The
admin shows this command on each queued `local-cli` job. `svk run --help` prints all of this.

**Install:** `pnpm add -g sequences-video-kit-processor`, with `ffmpeg` and `ffprobe` on `PATH`.

**Token:** an API token of type Custom with every action of **Sequences-video-kit > worker**. It
comes from `SVK_TOKEN`, or from `--token-file <path>` (on POSIX a file that group or others can
read is refused). There is no `--token`: never pass it as an argument.

**Server:** `--server <url>` or `SVK_SERVER`.

| Option | Meaning |
|---|---|
| `--job <id>` | Job id, a positive integer. Required |
| `--server <url>` | Base URL of Strapi; else `SVK_SERVER` |
| `--source <path>` | Encode this local file instead of downloading the master |
| `--json` | NDJSON events on stdout, ending with the summary line |
| `--token-file <path>` | Read the token from a file |
| `--work-dir <dir>` | Where the state lives (default `~/.svk`) |
| `--ffmpeg`, `--ffprobe` | Executables; else `SVK_FFMPEG`, `SVK_FFPROBE`, then `PATH` |

**Resume:** the state of a job lives in `~/.svk/runs/<host>-<job>/` (the lease, the spec, the
downloaded master and the bundle). Run the same command again after exit `1` or an interruption:
it continues with the saved lease (or claims again if the server no longer honours it), reuses a
bundle made from an equal spec, and sends only the parts the server does not have. The directory
is removed when the job ends as `done`, `partial` or `cancelled`. Do not edit it.

**Events:** with `--json` stdout is one JSON object per line. Besides the encode events (`start`,
`probe`, `progress`, `output`, `log`, `error`, `done`) there are `claim` (`jobId`, `server`,
`resumed`), `upload` (`output`, `name`, `sentParts`, `skippedParts`, `totalParts`) and `publish`
(`status`). The last line is always the summary:

```json
{"event":"summary","ok":true,"exitCode":0,"jobId":"42","status":"done","uploaded":{"files":4,"sentParts":4,"skippedParts":0}}
```

`ok` is true only for exit `0`. `status` is `done`, `partial`, `failed`, `cancelled`, `interrupted`,
`lease-lost`, `not-claimable`, `setup-error` or `retryable-error`. `message` (optional) says why;
`uploaded` counts the files, the parts sent and the parts skipped on a resume. Without `--json`
the progress goes to stderr and the summary is one readable line on stdout.

| Exit | Meaning | Action |
|---|---|---|
| `0` | Published (`done` or `partial`) | Report the result; for `partial`, `message` names the failed outputs |
| `1` | Retryable: network, 5xx, ffmpeg crash, disk, lost lease | Run the same command again; it resumes |
| `2` | The job failed for good: invalid spec, unreadable source, bundle rejected | Report it; do not retry |
| `3` | Setup: token missing or rejected (401), lacks the worker actions (403), protocol mismatch (426), ffmpeg or libx264 missing, bad arguments | Fix the setup, then run again |
| `4` | Not claimable: taken, finished, cancelled, not queued or not in `local-cli` mode | Nothing to do |
| `130` | Cancelled by the editor, or interrupted by SIGINT or SIGTERM | Report it; run again to resume after an interruption |

### Checking the setup (`svk doctor --server`)

```bash
svk doctor --json --server https://cms.example.com
```

Every doctor report has `ok` and `problems`, a list of sentences that say what to fix. With
`--server` (or `SVK_SERVER`) it also calls `GET hello` once, with the token (`SVK_TOKEN` or
`--token-file`; 5 s timeout, no retries) and adds `server: { ok, url, plugin?, protocol?, error? }`.
The token is never printed. Exit `0` when `problems` is empty, `1` when ffmpeg or libx264 is
missing, `3` when only the server check failed (token, worker actions, protocol, unreachable).

## Documentation

See the [README at the root of the repository](../../README.md#processor-cli) for all options, exit
codes and the NDJSON events.

License: MIT.
