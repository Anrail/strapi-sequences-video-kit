import { PROTOCOL, type Bundle, type FileRole, type JobSpec, type Output } from './types';

type Fields = Record<string, unknown>;

const OUTPUT_TYPES: Record<JobSpec['kind'], Output['type'][]> = {
  sequence: ['af', 'poster', 'mp4'],
  stream: ['hls', 'poster'],
};
const ALL_OUTPUT_TYPES: Output['type'][] = ['af', 'poster', 'mp4', 'hls'];
const STATUSES = ['ok', 'skipped', 'failed'];
const REF_ROLES: FileRole[] = ['af-manifest', 'hls-playlist', 'hls-master'];
const ROLES: FileRole[] = ['chunk', 'media', 'poster', 'fallback', ...REF_ROLES];

const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const JOB_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

/** Output ids: they name directories of a bundle. */
export const isSafeId = (id: unknown): boolean =>
  typeof id === 'string' && id.length <= 64 && ID_PATTERN.test(id);

/** File names of a bundle. */
export const isSafeName = (name: unknown): boolean =>
  typeof name === 'string' && name.length <= 128 && NAME_PATTERN.test(name);

/** Job ids: they become directory names. */
export const isSafeJobId = (id: unknown): boolean =>
  typeof id === 'string' && JOB_ID_PATTERN.test(id);

const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isInt = (value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): boolean =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max;

const isEvenInt = (value: unknown, min: number, max: number): boolean =>
  isInt(value, min, max) && (value as number) % 2 === 0;

const isFrameRate = (value: unknown): boolean =>
  typeof value === 'number' && value > 0 && value <= 120;

const isOneOf = (list: readonly string[], value: unknown): boolean =>
  typeof value === 'string' && list.includes(value);

const checkHeader = (input: Fields, errors: string[]): void => {
  if (!isInt(input.protocol, PROTOCOL.min, PROTOCOL.max)) {
    errors.push(
      `unsupported protocol ${JSON.stringify(input.protocol)} ` +
        `(supported ${PROTOCOL.min}..${PROTOCOL.max})`
    );
  }
  if (!isSafeJobId(input.jobId)) {
    errors.push(`jobId must match ${JOB_ID_PATTERN.source}`);
  }
};

/** Checks that an output id is safe and not yet in `seen`. */
const checkOutputId = (id: unknown, path: string, seen: Set<unknown>, errors: string[]): void => {
  if (!isSafeId(id)) {
    errors.push(`${path}.id must match ${ID_PATTERN.source} (max 64 characters)`);
  } else if (seen.has(id)) {
    errors.push(`${path}.id duplicates ${id}`);
  }
  seen.add(id);
};

const checkCrf = (value: unknown, path: string, errors: string[]): void => {
  if (!isInt(value, 0, 51)) errors.push(`${path}.crf must be an integer from 0 to 51`);
};

const checkMaxWidth = (value: unknown, path: string, errors: string[]): void => {
  if (!isEvenInt(value, 320, 3840)) {
    errors.push(`${path}.maxWidth must be an even integer from 320 to 3840`);
  }
};

const checkLadder = (ladder: unknown, path: string, errors: string[]): void => {
  if (!Array.isArray(ladder) || ladder.length < 1 || ladder.length > 6) {
    errors.push(`${path} must be an array of 1 to 6 rungs`);
    return;
  }
  const heights = new Set<unknown>();
  ladder.forEach((rung: unknown, index) => {
    const at = `${path}[${index}]`;
    if (!isObject(rung)) {
      errors.push(`${at} must be an object`);
      return;
    }
    if (!isEvenInt(rung.height, 144, 2160)) {
      errors.push(`${at}.height must be an even integer from 144 to 2160`);
    } else if (heights.has(rung.height)) {
      errors.push(`${at}.height duplicates ${rung.height}`);
    }
    heights.add(rung.height);
    checkCrf(rung.crf, at, errors);
    if (!isInt(rung.maxrateKbps, 1)) errors.push(`${at}.maxrateKbps must be a positive integer`);
  });
};

const OUTPUT_CHECKS: Record<
  Output['type'],
  (output: Fields, path: string, errors: string[]) => void
> = {
  af: (output, path, errors) => {
    checkMaxWidth(output.maxWidth, path, errors);
    if (!isOneOf(['h264', 'h265'], output.codec)) {
      errors.push(`${path}.codec must be h264 or h265`);
    }
    checkCrf(output.crf, path, errors);
    if (!isInt(output.gop, 1)) errors.push(`${path}.gop must be an integer of at least 1`);
    if (!isInt(output.chunkBytes, 262144, 16777216)) {
      errors.push(`${path}.chunkBytes must be an integer from 262144 to 16777216`);
    }
  },
  poster: (output, path, errors) => {
    const { time } = output;
    if (time !== undefined && !(Number.isFinite(time) && (time as number) >= 0)) {
      errors.push(`${path}.time must be a number of at least 0`);
    }
    const { maxWidth, smallWidth, quality } = output;
    if (!isEvenInt(maxWidth, 1, Number.MAX_SAFE_INTEGER)) {
      errors.push(`${path}.maxWidth must be a positive even integer`);
    }
    if (!isEvenInt(smallWidth, 1, Number.MAX_SAFE_INTEGER)) {
      errors.push(`${path}.smallWidth must be a positive even integer`);
    } else if (isInt(maxWidth, 1) && (smallWidth as number) > (maxWidth as number)) {
      errors.push(`${path}.smallWidth must not exceed maxWidth`);
    }
    if (!isInt(quality, 1) || (quality as number) > 100) {
      errors.push(`${path}.quality must be an integer from 1 to 100`);
    }
  },
  mp4: (output, path, errors) => {
    checkMaxWidth(output.maxWidth, path, errors);
    checkCrf(output.crf, path, errors);
  },
  hls: (output, path, errors) => {
    checkLadder(output.ladder, `${path}.ladder`, errors);
    if (!isInt(output.small, 1)) errors.push(`${path}.small must be a positive integer`);
    if (typeof output.audio !== 'boolean') errors.push(`${path}.audio must be a boolean`);
    if (!isFrameRate(output.maxFps)) {
      errors.push(`${path}.maxFps must be a number greater than 0 and at most 120`);
    }
    if (!isEvenInt(output.segmentSeconds, 1, Number.MAX_SAFE_INTEGER)) {
      errors.push(`${path}.segmentSeconds must be a positive even integer`);
    }
  },
};

export const validateJobSpec = (
  input: unknown
): { ok: true; spec: JobSpec } | { ok: false; errors: string[] } => {
  if (!isObject(input)) return { ok: false, errors: ['spec must be an object'] };
  const errors: string[] = [];
  checkHeader(input, errors);

  const { kind, source, common, limits, outputs } = input;
  const knownKind = kind === 'sequence' || kind === 'stream' ? kind : undefined;
  if (!knownKind) errors.push('kind must be sequence or stream');

  if (!isObject(source)) {
    errors.push('source must be an object');
  } else {
    if (source.url !== undefined && (typeof source.url !== 'string' || source.url === '')) {
      errors.push('source.url must be a non-empty string');
    }
    if (source.bytes !== undefined && !isInt(source.bytes, 0)) {
      errors.push('source.bytes must be a non-negative integer');
    }
  }

  if (common !== undefined) {
    if (!isObject(common)) {
      errors.push('common must be an object');
    } else if (common.fps !== undefined && !isFrameRate(common.fps)) {
      errors.push('common.fps must be a number greater than 0 and at most 120');
    }
  }

  if (limits !== undefined) {
    if (!isObject(limits)) {
      errors.push('limits must be an object');
    } else {
      if (limits.threads !== undefined && !isInt(limits.threads, 0)) {
        errors.push('limits.threads must be a non-negative integer');
      }
      if (limits.nice !== undefined && !isInt(limits.nice, -20, 19)) {
        errors.push('limits.nice must be an integer from -20 to 19');
      }
    }
  }

  if (!Array.isArray(outputs) || outputs.length === 0) {
    errors.push('outputs must be a non-empty array');
  } else {
    const ids = new Set<unknown>();
    outputs.forEach((output: unknown, index) => {
      const path = `outputs[${index}]`;
      if (!isObject(output)) {
        errors.push(`${path} must be an object`);
        return;
      }
      checkOutputId(output.id, path, ids, errors);
      if (!isOneOf(ALL_OUTPUT_TYPES, output.type)) {
        errors.push(`${path}.type must be one of ${ALL_OUTPUT_TYPES.join(', ')}`);
        return;
      }
      const type = output.type as Output['type'];
      if (knownKind && !OUTPUT_TYPES[knownKind].includes(type)) {
        errors.push(`${path}.type ${type} is not allowed in a ${knownKind} job`);
      }
      OUTPUT_CHECKS[type](output, path, errors);
    });
  }

  return errors.length ? { ok: false, errors } : { ok: true, spec: input as unknown as JobSpec };
};

const checkFiles = (files: unknown[], path: string, outputId: unknown, errors: string[]): void => {
  const names = new Set(files.map((file) => (isObject(file) ? file.name : undefined)));
  const seen = new Set<unknown>();
  files.forEach((file, index) => {
    const at = `${path}.files[${index}]`;
    if (!isObject(file)) {
      errors.push(`${at} must be an object`);
      return;
    }
    if (!isSafeName(file.name)) {
      errors.push(`${at}.name must match ${NAME_PATTERN.source} (max 128 characters)`);
    } else if (seen.has(file.name)) {
      errors.push(`${at}.name duplicates ${file.name}`);
    }
    seen.add(file.name);
    if (!isOneOf(ROLES, file.role)) errors.push(`${at}.role must be one of ${ROLES.join(', ')}`);
    if (!isInt(file.bytes, 0)) errors.push(`${at}.bytes must be a non-negative integer`);
    if (typeof file.sha256 !== 'string' || !SHA256_PATTERN.test(file.sha256)) {
      errors.push(`${at}.sha256 must be 64 lowercase hex characters`);
    }

    const { refs } = file;
    if (refs === undefined) return;
    if (!isOneOf(REF_ROLES, file.role)) {
      errors.push(`${at}.refs is allowed only on ${REF_ROLES.join(', ')}`);
    } else if (!Array.isArray(refs) || !refs.every((ref) => typeof ref === 'string')) {
      errors.push(`${at}.refs must be an array of file names`);
    } else {
      for (const ref of refs) {
        if (!names.has(ref)) {
          errors.push(`${at}.refs names ${ref}, which is not a file of output ${outputId}`);
        }
      }
    }
  });
};

export const validateBundle = (
  input: unknown
): { ok: true; bundle: Bundle } | { ok: false; errors: string[] } => {
  if (!isObject(input)) return { ok: false, errors: ['bundle must be an object'] };
  const errors: string[] = [];
  checkHeader(input, errors);
  if (typeof input.processor !== 'string') errors.push('processor must be a string');
  if (typeof input.ffmpeg !== 'string') errors.push('ffmpeg must be a string');
  if (!isObject(input.probe)) errors.push('probe must be an object');

  const { outputs } = input;
  if (!Array.isArray(outputs)) {
    errors.push('outputs must be an array');
  } else {
    const ids = new Set<unknown>();
    outputs.forEach((output: unknown, index) => {
      const path = `outputs[${index}]`;
      if (!isObject(output)) {
        errors.push(`${path} must be an object`);
        return;
      }
      checkOutputId(output.id, path, ids, errors);
      if (!isOneOf(ALL_OUTPUT_TYPES, output.type)) {
        errors.push(`${path}.type must be one of ${ALL_OUTPUT_TYPES.join(', ')}`);
      }
      if (!isOneOf(STATUSES, output.status)) {
        errors.push(`${path}.status must be one of ${STATUSES.join(', ')}`);
      }
      const { files } = output;
      if (output.status === 'ok' && (!Array.isArray(files) || files.length === 0)) {
        errors.push(`${path}.files must be a non-empty array`);
      } else if (Array.isArray(files)) {
        checkFiles(files, path, output.id, errors);
      } else if (files !== undefined) {
        errors.push(`${path}.files must be an array`);
      }
    });
  }

  return errors.length ? { ok: false, errors } : { ok: true, bundle: input as unknown as Bundle };
};
