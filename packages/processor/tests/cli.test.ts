import { describe, expect, it } from 'vitest';
import { main } from '../src/cli';

const capture = () => {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: { write: (s: string) => out.push(s) }, err: { write: (s: string) => err.push(s) } }, out, err };
};

describe('svk cli', () => {
  it('prints the package version', async () => {
    const c = capture();
    expect(await main(['--version'], c.io)).toBe(0);
    expect(c.out.join('')).toBe('0.1.0\n');
  });

  it('exits 2 with usage on an unknown command', async () => {
    const c = capture();
    expect(await main(['nope'], c.io)).toBe(2);
    expect(c.err.join('')).toContain('Usage');
  });
});
