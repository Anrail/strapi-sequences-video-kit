/** Leases of worker jobs (spec 8): tokens, expiry, the protocol header and log redaction. */
import { randomBytes } from 'node:crypto';
import { PROTOCOL } from 'sequences-video-kit-processor/protocol';

const LEASED = ['claimed', 'encoding', 'uploading'];
const LOG_TAIL_BYTES = 8 * 1024;
const REDACTED = '[redacted]';

export const newLease = (): string => randomBytes(32).toString('hex');

export const leaseUntil = (now: Date, leaseSeconds: number): Date =>
  new Date(now.getTime() + leaseSeconds * 1000);

/** A leased job whose lease has run out; `publishing` belongs to the server and never expires. */
export const isExpired = (
  job: { status: string; leaseUntil?: Date | string | null },
  now: Date
): boolean =>
  LEASED.includes(job.status) &&
  Boolean(job.leaseUntil) &&
  new Date(job.leaseUntil as Date | string).getTime() < now.getTime();

/** Whether the header is an integer inside the range. */
export const protocolHeaderOk = (
  value: string | undefined,
  range: { min: number; max: number } = PROTOCOL
): boolean => {
  if (value === undefined || !/^\d+$/.test(value.trim())) return false;
  const protocol = Number(value);
  return protocol >= range.min && protocol <= range.max;
};

/** The text without the token, cut to its last 8 KB without splitting a character. */
export const redactToken = (text: string, token: string): string => {
  const clean = token ? text.split(token).join(REDACTED) : text;
  const kept = Buffer.from(clean).subarray(-LOG_TAIL_BYTES);
  let start = 0;
  while (start < kept.length && (kept[start] & 0xc0) === 0x80) start += 1;
  return kept.toString('utf8', start);
};
