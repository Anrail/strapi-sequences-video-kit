import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Version of this package, read from package.json (works from src/ and dist/). */
export const PROCESSOR_VERSION: string = JSON.parse(
  readFileSync(join(__dirname, '..', 'package.json'), 'utf8')
).version;
