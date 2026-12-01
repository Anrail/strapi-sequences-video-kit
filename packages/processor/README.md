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

## Documentation

See the [README at the root of the repository](../../README.md#processor-cli) for all options, exit
codes and the NDJSON events.

License: MIT.
