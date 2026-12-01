/** An error of the processor; `retryable` tells whether running the job again can help. */
export class SvkError extends Error {
  retryable: boolean;

  constructor(message: string, { retryable }: { retryable: boolean }) {
    super(message);
    this.name = 'SvkError';
    this.retryable = retryable;
  }
}

export class FfmpegError extends SvkError {
  /** Exit code; null when the process did not start or was ended by a signal. */
  code: number | null;
  stderrTail: string;

  constructor(
    message: string,
    { retryable, code, stderrTail }: { retryable: boolean; code: number | null; stderrTail: string }
  ) {
    super(message, { retryable });
    this.name = 'FfmpegError';
    this.code = code;
    this.stderrTail = stderrTail;
  }
}

export class ProbeError extends SvkError {
  constructor(message: string) {
    super(message, { retryable: false });
    this.name = 'ProbeError';
  }
}

export class CancelledError extends SvkError {
  constructor(message = 'cancelled') {
    super(message, { retryable: false });
    this.name = 'CancelledError';
  }
}
