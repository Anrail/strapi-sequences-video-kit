# strapi-sequences-video-kit

A Strapi 5 plugin that turns an uploaded master video into a scroll sequence (ActiveFrame): chunked
resumable upload in the admin, encoding with ffmpeg on your server, files stored by the project's
upload provider, and a content API that a frontend reads by slug.
Streaming (HLS) is not in this version, and only the `server` processor mode works.

## Requirements

Strapi 5, Node 20–24, `ffmpeg` and `ffprobe` 6.1 or newer with `libx264` and `libx265`, and a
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
(`pnpm build`) and restart Strapi. Grant `sequence.findOne` to the Public role or to the frontend's
API token.

## Documentation

See the [README at the root of the repository](../../README.md) for configuration, installation as
a local plugin, upload limits, storage, CDN rules, permissions and the content API.

License: MIT.
