import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { finished } from 'node:stream/promises';
import { describe, expect, it, vi } from 'vitest';
import { CancelledError, FfmpegError } from '../src/errors';
import { runFfmpeg } from '../src/ffmpeg/run';

const fakeChild = () =>
  Object.assign(new EventEmitter(), {
    pid: 4242,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => true),
  });

/** Ends both pipes, waits until they are drained, then closes the child. */
const close = async (child: ReturnType<typeof fakeChild>, code: number | null) => {
  child.stdout.end();
  child.stderr.end();
  await Promise.all([finished(child.stdout), finished(child.stderr)]);
  child.emit('close', code);
};

const start = (extra: Partial<Parameters<typeof runFfmpeg>[0]> = {}) => {
  const child = fakeChild();
  const spawn = vi.fn(() => child);
  const setPriority = vi.fn();
  const onProgress = vi.fn();
  const done = runFfmpeg({
    bin: 'ffmpeg',
    args: ['-i', 'in.mp4', 'out.mp4'],
    totalFrames: 240,
    nice: 19,
    onProgress,
    spawn,
    setPriority,
    ...extra,
  });
  return { child, spawn, setPriority, onProgress, done };
};

describe('runFfmpeg', () => {
  it('puts the progress options before the caller args', async () => {
    const run = start();
    expect(run.spawn).toHaveBeenCalledWith(
      'ffmpeg',
      ['-nostats', '-progress', 'pipe:1', '-i', 'in.mp4', 'out.mp4'],
      expect.objectContaining({ stdio: 'pipe', windowsHide: true })
    );
    await close(run.child, 0);
    await run.done;
  });

  it('reports the percent of the frame count', async () => {
    const run = start();
    run.child.stdout.write('frame=120\nfps=60.0\nprogress=continue\n');
    await close(run.child, 0);
    await run.done;
    expect(run.onProgress.mock.calls).toEqual([[50]]);
  });

  it('reports a percent only when it changes, caps it at 100 and sends 100 once', async () => {
    const run = start();
    run.child.stdout.write('frame=120\nframe=121\nframe=300\nprogress=end\n');
    await close(run.child, 0);
    await run.done;
    expect(run.onProgress.mock.calls).toEqual([[50], [100]]);
  });

  it('sends 100 on progress=end when the frames stopped short', async () => {
    const run = start();
    run.child.stdout.write('frame=120\nprogress=end\n');
    await close(run.child, 0);
    await run.done;
    expect(run.onProgress.mock.calls).toEqual([[50], [100]]);
  });

  it('parses a frame line split across two chunks', async () => {
    const run = start();
    run.child.stdout.write('fra');
    run.child.stdout.write('me=12');
    run.child.stdout.write('0\nprogress=continue\n');
    await close(run.child, 0);
    await run.done;
    expect(run.onProgress.mock.calls).toEqual([[50]]);
  });

  it('reports no progress without a frame count', async () => {
    const run = start({ totalFrames: 0 });
    run.child.stdout.write('frame=120\nprogress=end\n');
    await close(run.child, 0);
    await run.done;
    expect(run.onProgress).not.toHaveBeenCalled();
  });

  it('resolves on exit code 0', async () => {
    const run = start();
    await close(run.child, 0);
    await expect(run.done).resolves.toBeUndefined();
  });

  it('rejects with the exit code and the last 4096 bytes of stderr', async () => {
    const run = start();
    const head = 'a'.repeat(5000);
    const tail = `${'b'.repeat(4000)}${'c'.repeat(96)}`;
    run.child.stderr.write(head);
    run.child.stderr.write(tail.slice(0, 1000));
    run.child.stderr.write(tail.slice(1000));
    const failure = run.done.catch((error: unknown) => error);
    await close(run.child, 1);
    const error = (await failure) as FfmpegError;
    expect(error).toBeInstanceOf(FfmpegError);
    expect(error.name).toBe('FfmpegError');
    expect(error.code).toBe(1);
    expect(error.retryable).toBe(true);
    expect(error.stderrTail).toBe(tail);
  });

  it('kills the child with SIGTERM on abort and rejects once it closes', async () => {
    const controller = new AbortController();
    const run = start({ signal: controller.signal });
    let settled = false;
    const failure = run.done.catch((error: unknown) => {
      settled = true;
      return error;
    });
    controller.abort();
    expect(run.child.kill).toHaveBeenCalledWith('SIGTERM');
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    await close(run.child, null);
    const error = await failure;
    expect(error).toBeInstanceOf(CancelledError);
    expect((error as CancelledError).retryable).toBe(false);
  });

  it('does not spawn when the signal is already aborted', async () => {
    const run = start({ signal: AbortSignal.abort() });
    await expect(run.done).rejects.toBeInstanceOf(CancelledError);
    expect(run.spawn).not.toHaveBeenCalled();
  });

  it('sets the priority of the child', async () => {
    const run = start({ nice: 10 });
    await close(run.child, 0);
    await run.done;
    expect(run.setPriority).toHaveBeenCalledWith(4242, 10);
  });

  it('ignores a failure to set the priority', async () => {
    const setPriority = vi.fn(() => {
      throw new Error('not permitted');
    });
    const run = start({ setPriority });
    await close(run.child, 0);
    await expect(run.done).resolves.toBeUndefined();
    expect(setPriority).toHaveBeenCalledWith(4242, 19);
  });

  it('rejects a spawn error as permanent and names the binary', async () => {
    const run = start({ bin: '/missing/ffmpeg' });
    const failure = run.done.catch((error: unknown) => error);
    run.child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
    await close(run.child, -2);
    const error = (await failure) as FfmpegError;
    expect(error).toBeInstanceOf(FfmpegError);
    expect(error.code).toBeNull();
    expect(error.retryable).toBe(false);
    expect(error.message).toContain('/missing/ffmpeg');
  });
});
