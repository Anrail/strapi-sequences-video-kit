/**
 * Reads the video samples of an encoded MP4 with mp4box, slice by slice (spec section 4.2). The
 * values are those of the legacy `encode-af.cjs`.
 */
import { createReadStream } from 'node:fs';
import {
  createFile,
  DataStream,
  Endianness,
  MP4BoxBuffer,
  type MultiBufferStream,
  type VisualSampleEntry,
} from 'mp4box';

export interface Sample {
  data: Uint8Array;
  /** Presentation time in microseconds. */
  t: number;
  key: boolean;
}

export interface SampleSource {
  codec: string;
  width: number;
  height: number;
  /** The `avcC` or `hvcC` box without its header, base64. */
  description: string;
  measuredFps: number;
  count: number;
  /** In decoding order; can be iterated once. */
  samples: AsyncIterable<Sample>;
}

const SLICE_BYTES = 1024 * 1024;
const BATCH_SAMPLES = 100;
const BOX_HEADER_BYTES = 8;

/**
 * The file must have its `moov` box before the media data (`+faststart`): mp4box drops the media
 * data it has passed, so the samples of a later `moov` are reported as missing.
 */
export const readSamples = async (mp4Path: string): Promise<SampleSource> => {
  const file = createFile();
  const queue: Sample[] = [];
  let head: Omit<SampleSource, 'samples'> | undefined;
  let failure: Error | undefined;
  let delivered = 0;
  let offset = 0;

  const fail = (message: string) => {
    failure ??= new Error(`${mp4Path}: ${message}`);
  };

  file.onError = (module, message) => fail(`${module}: ${message}`);

  file.onReady = (info) => {
    const track = info.videoTracks[0];
    if (!track?.video) return fail('no video track');
    const entry = file.getTrackById(track.id).mdia.minf.stbl.stsd.entries[0] as VisualSampleEntry;
    const config = entry.hvcC ?? entry.avcC;
    if (!config) return fail('missing codec configuration box');

    const stream = new DataStream(undefined, 0, Endianness.BIG_ENDIAN);
    // The typings ask for the subclass; writing a box needs only a DataStream.
    config.write(stream as MultiBufferStream);
    head = {
      codec: track.codec,
      width: track.video.width,
      height: track.video.height,
      description: Buffer.from(new Uint8Array(stream.buffer, BOX_HEADER_BYTES)).toString('base64'),
      measuredFps: track.nb_samples / (track.duration / track.timescale),
      count: track.nb_samples,
    };
    file.setExtractionOptions(track.id, null, { nbSamples: BATCH_SAMPLES });
    file.start();
  };

  file.onSamples = (trackId, _user, batch) => {
    for (const sample of batch) {
      queue.push({
        // A copy: mp4box lets go of its own bytes below.
        data: new Uint8Array(sample.data!),
        t: Math.round((sample.cts / sample.timescale) * 1e6),
        key: sample.is_sync,
      });
    }
    delivered += batch.length;
    // Sample numbers start at 0 and the argument is exclusive.
    file.releaseUsedSamples(trackId, batch[batch.length - 1]!.number + 1);
  };

  /** Hands the file to mp4box from `offset` on, one slice at a time. */
  async function* feed() {
    const slices = createReadStream(mp4Path, { start: offset, highWaterMark: SLICE_BYTES });
    for await (const slice of slices as AsyncIterable<Buffer>) {
      const buffer = new MP4BoxBuffer(slice.length);
      new Uint8Array(buffer).set(slice);
      buffer.fileStart = offset;
      offset += slice.length;
      file.appendBuffer(buffer);
      if (failure) throw failure;
      yield;
    }
  }

  // Up to the slice that completes the `moov` box; `samples` goes on from there.
  const header = feed();
  while (!head && !(await header.next()).done);
  await header.return();
  if (!head) throw new Error(`${mp4Path}: no moov box found`);
  const { count } = head;

  async function* samples() {
    yield* queue.splice(0);
    for await (const _ of feed()) yield* queue.splice(0);
    file.flush();
    if (failure) throw failure;
    yield* queue.splice(0);
    if (delivered !== count) {
      throw new Error(`${mp4Path}: read ${delivered} of ${count} samples`);
    }
  }

  return { ...head, samples: samples() };
};
