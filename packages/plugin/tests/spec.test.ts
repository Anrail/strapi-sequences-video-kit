import { validateJobSpec } from 'sequences-video-kit-processor/protocol';
import { describe, expect, it } from 'vitest';

import { DEFAULT_SETTINGS, type Settings } from '../server/src/core/settings';
import { buildJobSpec, desiredOutputs, type Asset } from '../server/src/core/spec';

/** The defaults with the 2560 preset enabled. */
const makeSettings = (): Settings => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.sequencePresets[3].enabled = true;
  return settings;
};

const probe = (width: number) => ({
  width,
  height: Math.round((width * 9) / 16),
  fps: 30,
  duration: 8,
  frames: 240,
  hasAudio: false,
});

const sequence = (patch: Partial<Asset> = {}): Asset => ({
  kind: 'sequence',
  probe: probe(1920),
  common: { fps: 30 },
  presetIds: ['720', '1920', '2560'],
  ...patch,
});

const ids = (asset: Asset, settings = makeSettings()) =>
  desiredOutputs(asset, settings).map((output) => output.id);

describe('desiredOutputs of a sequence', () => {
  it('lists the fitting outputs of the selected presets, the poster and the fallback', () => {
    expect(ids(sequence())).toEqual(['720-h264', '1920-h264', '1920-h265', 'poster', 'fallback']);
  });

  it('builds the outputs from the presets and the settings', () => {
    const outputs = desiredOutputs(sequence(), makeSettings());

    expect(outputs).toEqual([
      {
        id: '720-h264',
        type: 'af',
        maxWidth: 720,
        codec: 'h264',
        crf: 23,
        gop: 12,
        chunkBytes: 1048576,
      },
      {
        id: '1920-h264',
        type: 'af',
        maxWidth: 1920,
        codec: 'h264',
        crf: 23,
        gop: 12,
        chunkBytes: 1048576,
      },
      {
        id: '1920-h265',
        type: 'af',
        maxWidth: 1920,
        codec: 'h265',
        crf: 27,
        gop: 12,
        chunkBytes: 1048576,
      },
      { id: 'poster', type: 'poster', time: 0 },
      { id: 'fallback', type: 'mp4', maxWidth: 720, crf: 26 },
    ]);
  });

  it('applies the overrides of the asset', () => {
    const asset = sequence({
      presetIds: ['720'],
      overrides: { crf: { '720-h264': 20, fallback: 30 }, posterTime: 1.5 },
    });

    expect(desiredOutputs(asset, makeSettings())).toEqual([
      expect.objectContaining({ id: '720-h264', crf: 20 }),
      { id: 'poster', type: 'poster', time: 1.5 },
      { id: 'fallback', type: 'mp4', maxWidth: 720, crf: 30 },
    ]);
  });

  it.each([[null], [[]], [undefined]])(
    'takes every enabled preset for presetIds %j',
    (presetIds) => {
      const asset = sequence({ presetIds, probe: probe(3840) });

      expect(ids(asset, structuredClone(DEFAULT_SETTINGS))).toEqual([
        '720-h264',
        '1280-h264',
        '1920-h264',
        '1920-h265',
        'poster',
        'fallback',
      ]);
    }
  );

  it('leaves a selected preset out while it is disabled', () => {
    const asset = sequence({ probe: probe(3840) });

    expect(ids(asset, structuredClone(DEFAULT_SETTINGS))).not.toContain('2560-h264');
  });

  it('keeps the narrowest too-wide output of a codec that has none that fits', () => {
    const asset = sequence({ probe: probe(1280), presetIds: ['720', '1920', '2560'] });

    expect(ids(asset)).toEqual(['720-h264', '1920-h265', 'poster', 'fallback']);
  });

  it('does not filter by width without a probe', () => {
    expect(ids(sequence({ probe: null }))).toEqual([
      '720-h264',
      '1920-h264',
      '1920-h265',
      '2560-h264',
      '2560-h265',
      'poster',
      'fallback',
    ]);
  });
});

describe('desiredOutputs of a stream', () => {
  it('lists the hls output and the poster', () => {
    const outputs = desiredOutputs({ kind: 'stream' }, structuredClone(DEFAULT_SETTINGS));

    expect(outputs).toEqual([
      {
        id: 'hls',
        type: 'hls',
        ladder: DEFAULT_SETTINGS.streamLadder,
        small: 480,
        audio: false,
        maxFps: 30,
      },
      { id: 'poster', type: 'poster', time: 0 },
    ]);
  });

  it('applies the audio and poster time overrides', () => {
    const asset: Asset = { kind: 'stream', overrides: { audio: true, posterTime: 2 } };

    expect(desiredOutputs(asset, makeSettings())).toEqual([
      expect.objectContaining({ id: 'hls', audio: true }),
      { id: 'poster', type: 'poster', time: 2 },
    ]);
  });
});

describe('buildJobSpec', () => {
  it('builds a spec the processor accepts', () => {
    const asset = sequence();
    const outputs = desiredOutputs(asset, makeSettings());

    const spec = buildJobSpec({
      asset,
      jobId: 81,
      outputs,
      sourceUrl: 'https://cdn.example/1/2/about.mov',
      sourceBytes: 912345678,
      sourceName: 'about.mov',
      limits: { threads: 0, nice: 19 },
    });

    expect(validateJobSpec(spec)).toEqual({ ok: true, spec });
    expect(spec).toStrictEqual({
      protocol: 1,
      jobId: '81',
      kind: 'sequence',
      source: {
        url: 'https://cdn.example/1/2/about.mov',
        bytes: 912345678,
        name: 'about.mov',
      },
      common: { fps: 30 },
      outputs,
      limits: { threads: 0, nice: 19 },
    });
  });

  it('omits the unknown source fields and defaults common', () => {
    const asset: Asset = { kind: 'stream' };

    const spec = buildJobSpec({
      asset,
      jobId: '82',
      outputs: desiredOutputs(asset, makeSettings()),
      limits: { threads: 2, nice: 0 },
    });

    expect(validateJobSpec(spec).ok).toBe(true);
    expect(spec.source).toStrictEqual({});
    expect(spec.common).toStrictEqual({});
    expect(spec.limits).toStrictEqual({ threads: 2, nice: 0 });
  });
});
