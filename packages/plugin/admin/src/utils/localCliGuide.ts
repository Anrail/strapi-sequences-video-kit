// What the `local-cli` guide shows that is not prose: commands, snippets and the CLAUDE.md block.
// The prose is in translations/en.json under `guide.`.

export const PROCESSOR_PACKAGE = 'sequences-video-kit-processor';
export const INSTALL_COMMAND = `pnpm add -g ${PROCESSOR_PACKAGE}`;
/** The admin route that creates an API token. */
export const TOKEN_ROUTE = '/settings/api-tokens/create';
/** What a user asks Claude Code. */
export const CLAUDE_REQUEST = 'Run the queued Video Kit job 42';

/** The stages of a job, in order, and where each one happens. */
export const FLOW_STEPS = [
  { id: 'queue', where: 'server' },
  { id: 'claim', where: 'machine' },
  { id: 'download', where: 'machine' },
  { id: 'encode', where: 'machine' },
  { id: 'upload', where: 'machine' },
  { id: 'publish', where: 'server' },
] as const;

/** The exit codes of `svk run` (D21 item 9) and the badge each one gets. */
export const EXIT_CODES = [
  { code: 0, tone: 'success' },
  { code: 1, tone: 'warning' },
  { code: 2, tone: 'danger' },
  { code: 3, tone: 'warning' },
  { code: 4, tone: 'neutral' },
  { code: 130, tone: 'neutral' },
] as const;

/** Where the token goes; never on the command line. */
export const TOKEN_SNIPPETS = [
  { id: 'bash', value: "export SVK_TOKEN='<token>'" },
  { id: 'powershell', value: "$env:SVK_TOKEN = '<token>'" },
  {
    id: 'claude',
    value: JSON.stringify({ env: { SVK_TOKEN: '<token>' } }, null, 2),
  },
] as const;

const trim = (serverUrl: string) => serverUrl.replace(/\/+$/, '');

export const doctorCommand = (serverUrl: string): string =>
  `svk doctor --json --server ${trim(serverUrl)}`;

/** The line the server puts on a queued job (`runCommand` of `GET /assets/:id`). */
export const runCommand = (serverUrl: string, jobId: number | string = '<id>'): string =>
  `svk run --server ${trim(serverUrl)} --job ${jobId} --json`;

/** The server address inside a job's run command. */
export const serverUrlOf = (command: string): string | null =>
  /--server (\S+)/.exec(command)?.[1] ?? null;

/** The block of the root README ("Block for the project's CLAUDE.md"); a test keeps them equal. */
export const CLAUDE_BLOCK = `## Video Kit jobs (Strapi at <STRAPI_URL>)
- The API token is in \`SVK_TOKEN\`. Never print it, never pass it as an argument, never write it to a file.
- Once per session run \`svk doctor --json --server <STRAPI_URL>\`. Exit 0 = ready; otherwise report \`problems\` to the user and stop.
- To run a queued job use exactly \`svk run --server <STRAPI_URL> --job <ID> --json\` (the line the admin shows for the job).
- It takes minutes: run it with a 10 minute timeout or in the background. Never run it twice at once for one job.
- Read the result from the last stdout line (\`"event":"summary"\`): \`status\`, \`message\`, \`uploaded\`. Ignore the progress lines.
- Exit codes:
  - 0: report it is done. If \`status\` is \`partial\`, say which outputs failed (from \`message\`).
  - 1: run the same command again, it resumes. At most 3 attempts, then report.
  - 2: report the failure. Do not retry.
  - 3: report what to fix (token, its worker actions, processor version, ffmpeg) and stop.
  - 4: report that the job is not claimable (taken, finished, cancelled or not in \`local-cli\` mode) and stop.
  - 130: report that it was cancelled.
- Never touch \`~/.svk/runs/\` (resume state). Never edit the job in Strapi.`;

/** The block with the address of this Strapi in it. */
export const claudeBlock = (serverUrl: string): string =>
  CLAUDE_BLOCK.split('<STRAPI_URL>').join(trim(serverUrl));
