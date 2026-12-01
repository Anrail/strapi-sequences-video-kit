import { PROCESSOR_VERSION } from './version';

export interface Io {
  out: { write(chunk: string): unknown };
  err: { write(chunk: string): unknown };
}

const USAGE = 'Usage: svk --version\n';

/** Entry point of the `svk` command. Resolves to the process exit code. */
export async function main(argv: string[], io: Io = { out: process.stdout, err: process.stderr }): Promise<number> {
  if (argv[0] === '--version' || argv[0] === '-v') {
    io.out.write(`${PROCESSOR_VERSION}\n`);
    return 0;
  }
  io.err.write(USAGE);
  return 2;
}
