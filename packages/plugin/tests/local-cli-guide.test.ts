import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import en from '../admin/src/translations/en.json';
import {
  CLAUDE_BLOCK,
  EXIT_CODES,
  FLOW_STEPS,
  TOKEN_SNIPPETS,
  claudeBlock,
  doctorCommand,
  runCommand,
  serverUrlOf,
} from '../admin/src/utils/localCliGuide';

const README = readFileSync(resolve(__dirname, '../../../README.md'), 'utf8');

/** The fenced block under "Block for the project's `CLAUDE.md`". */
const readmeBlock = () => {
  const section = README.slice(README.indexOf("### Block for the project's `CLAUDE.md`"));
  const match = /```markdown\r?\n([\s\S]*?)\r?\n```/.exec(section);
  if (!match) throw new Error('the README has no CLAUDE.md block');
  return match[1].replace(/\r\n/g, '\n');
};

describe('local-cli guide', () => {
  it('shows the CLAUDE.md block of the root README', () => {
    expect(CLAUDE_BLOCK).toBe(readmeBlock());
  });

  it('puts the server address into the block, without a trailing slash', () => {
    const block = claudeBlock('https://cms.example.com/');
    expect(block).not.toContain('<STRAPI_URL>');
    expect(block).toContain('## Video Kit jobs (Strapi at https://cms.example.com)');
    expect(block).toContain('`svk doctor --json --server https://cms.example.com`');
    expect(block).toContain('`svk run --server https://cms.example.com --job <ID> --json`');
  });

  it('builds the commands of D21', () => {
    expect(runCommand('https://cms.example.com/', 42)).toBe(
      'svk run --server https://cms.example.com --job 42 --json'
    );
    expect(runCommand('https://cms.example.com')).toBe(
      'svk run --server https://cms.example.com --job <id> --json'
    );
    expect(doctorCommand('https://cms.example.com/')).toBe(
      'svk doctor --json --server https://cms.example.com'
    );
  });

  it('reads the server address back from a run command', () => {
    expect(serverUrlOf(runCommand('http://localhost:1337', 7))).toBe('http://localhost:1337');
    expect(serverUrlOf('svk doctor')).toBeNull();
  });

  it('lists the exit codes of svk run', () => {
    expect(EXIT_CODES.map(({ code }) => code)).toEqual([0, 1, 2, 3, 4, 130]);
  });

  it('never puts the token on a command line', () => {
    for (const { value } of TOKEN_SNIPPETS) expect(value).not.toContain('svk ');
  });

  it('has a text for every step, exit code and token tab', () => {
    const keys = [
      ...FLOW_STEPS.flatMap(({ id }) => [`guide.flow.${id}`, `guide.flow.${id}.text`]),
      ...EXIT_CODES.flatMap(({ code }) => [`guide.exit.${code}`, `guide.exit.${code}.action`]),
      ...TOKEN_SNIPPETS.map(({ id }) => `guide.token.${id}`),
    ];
    for (const key of keys) expect(en, key).toHaveProperty([key]);
  });
});
