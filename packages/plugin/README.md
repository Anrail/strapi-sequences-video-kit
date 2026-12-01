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
