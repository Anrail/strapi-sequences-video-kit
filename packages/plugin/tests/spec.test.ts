import { validateJobSpec } from 'sequences-video-kit-processor/protocol';
import { describe, expect, it } from 'vitest';

import { DEFAULT_SETTINGS, type Settings } from '../server/src/core/settings';
import { diffVariants, signatureOf } from '../server/src/core/signature';
import {
  buildJobSpec,
  desiredOutputs,
  isFpsLocked,
  sequenceFpsOf,
  type Asset,
} from '../server/src/core/spec';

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
      { id: 'poster', type: 'poster', time: 0, maxWidth: 1920, smallWidth: 854, quality: 80 },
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
      { id: 'poster', type: 'poster', time: 1.5, maxWidth: 1920, smallWidth: 854, quality: 80 },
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

  it('keeps a selected preset that is disabled in the defaults (D22)', () => {
    const asset = sequence({ probe: probe(3840) });

    expect(ids(asset, structuredClone(DEFAULT_SETTINGS))).toContain('2560-h264');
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
        segmentSeconds: 2,
      },
      { id: 'poster', type: 'poster', time: 0, maxWidth: 1920, smallWidth: 854, quality: 80 },
    ]);
  });

  it('applies the audio and poster time overrides', () => {
    const asset: Asset = { kind: 'stream', overrides: { audio: true, posterTime: 2 } };

    expect(desiredOutputs(asset, makeSettings())).toEqual([
      expect.objectContaining({ id: 'hls', audio: true }),
      { id: 'poster', type: 'poster', time: 2, maxWidth: 1920, smallWidth: 854, quality: 80 },
    ]);
  });
});

describe('desiredOutputs of a stream with overrides', () => {
  const hls = (asset: Asset) => desiredOutputs(asset, makeSettings())[0] as any;

  it('uses the chosen rungs ascending, with their CRF and the default maxrate', () => {
    const asset: Asset = {
      kind: 'stream',
      overrides: { ladder: [{ height: 720, crf: 20 }, { height: 480 }] },
    };

    expect(hls(asset).ladder).toEqual([
      { height: 480, crf: 26, maxrateKbps: 1200 },
      { height: 720, crf: 20, maxrateKbps: 2800 },
    ]);
  });

  it('takes the maxFps override and the small height of the settings', () => {
    const settings = makeSettings();
    settings.streamSmallHeight = 720;
    const outputs = desiredOutputs({ kind: 'stream', overrides: { maxFps: 24 } }, settings);

    expect(outputs[0]).toMatchObject({ small: 720, maxFps: 24 });
  });

  it('builds a spec the processor accepts', () => {
    const asset: Asset = {
      kind: 'stream',
      probe: probe(1920),
      common: { fps: 24 },
      overrides: { ladder: [{ height: 480, crf: 30 }], maxFps: 24, audio: true, posterTime: 1 },
    };
    const spec = buildJobSpec({
      asset,
      jobId: 1,
      outputs: desiredOutputs(asset, makeSettings()),
      limits: { threads: 1, nice: 10 },
    });

    expect(validateJobSpec(spec)).toMatchObject({ ok: true });
  });
});

describe('the signature of an hls output', () => {
  const sign = (asset: Asset) =>
    signatureOf(desiredOutputs(asset, makeSettings())[0], asset.common);
  const base: Asset = { kind: 'stream', common: { fps: 30 } };

  it.each([
    ['the ladder', { overrides: { ladder: [{ height: 480 }] } }],
    ['a rung CRF', { overrides: { ladder: [{ height: 480, crf: 20 }] } }],
    ['audio', { overrides: { audio: true } }],
    ['maxFps', { overrides: { maxFps: 24 } }],
  ])('follows %s', (_name, patch) => {
    expect(sign({ ...base, ...patch })).not.toBe(sign(base));
  });

  it('ignores the common frame rate: the rungs are encoded at min(master, maxFps)', () => {
    expect(sign({ ...base, common: { fps: 24 } })).toBe(sign(base));
  });

  it('ignores mode and the order of the chosen rungs', () => {
    const two = { overrides: { ladder: [{ height: 480 }, { height: 720 }] } };
    const swapped = { overrides: { ladder: [{ height: 720 }, { height: 480 }], mode: 'player' } };
    expect(sign({ ...base, ...swapped })).toBe(sign({ ...base, ...two }));
  });
});

describe('the segment length of an hls output', () => {
  it('is two seconds', () => {
    expect(desiredOutputs({ kind: 'stream' }, makeSettings())[0]).toMatchObject({
      segmentSeconds: 2,
    });
  });

  it('makes a variant recorded without it stale, with segmentSeconds named', () => {
    const asset: Asset = { kind: 'stream' };
    const { segmentSeconds: _dropped, ...recorded } = desiredOutputs(
      asset,
      makeSettings()
    )[0] as any;
    const { stale } = diffVariants(
      {
        ...asset,
        variants: [
          { outputId: 'hls', signature: signatureOf(recorded, undefined), output: recorded },
        ],
      },
      makeSettings()
    );
    expect(stale).toEqual([{ id: 'hls', changed: ['segmentSeconds'] }]);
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

describe('sequenceFpsOf', () => {
  const fpsProbe = (fps: number) => ({ ...probe(1920), fps });

  it('is the lower of the master rate and the override', () => {
    expect(
      sequenceFpsOf(sequence({ probe: fpsProbe(60), overrides: { fps: 24 } }), makeSettings())
    ).toBe(24);
  });

  it('falls back to the sequenceFps default', () => {
    const settings = makeSettings();
    expect(sequenceFpsOf(sequence({ probe: fpsProbe(25) }), settings)).toBe(25);
    expect(sequenceFpsOf(sequence({ probe: fpsProbe(60) }), settings)).toBe(30);
    settings.sequenceFps = 45;
    expect(sequenceFpsOf(sequence({ probe: fpsProbe(60) }), settings)).toBe(45);
  });

  it('keeps a fractional rate below the cap', () => {
    expect(sequenceFpsOf(sequence({ probe: fpsProbe(29.97) }), makeSettings())).toBe(29.97);
  });

  it('applies streamMaxFps to a stream and ignores the override', () => {
    const settings = makeSettings();
    settings.streamMaxFps = 20;
    const stream: Asset = { kind: 'stream', probe: fpsProbe(60), overrides: { fps: 50 } };
    expect(sequenceFpsOf(stream, settings)).toBe(20);
  });

  it('applies the maxFps override of a stream before streamMaxFps', () => {
    const stream: Asset = { kind: 'stream', probe: fpsProbe(60), overrides: { maxFps: 24 } };
    expect(sequenceFpsOf(stream, makeSettings())).toBe(24);
    expect(sequenceFpsOf({ ...stream, probe: fpsProbe(20) }, makeSettings())).toBe(20);
  });

  it('is undefined without a probe', () => {
    expect(sequenceFpsOf(sequence({ probe: null }), makeSettings())).toBeUndefined();
  });
});

describe('isFpsLocked', () => {
  const variant = (outputId: string, retiredAt?: string, type?: string) => ({
    outputId,
    signature: 's',
    retiredAt,
    ...(type && { output: { id: outputId, type } as any }),
  });

  it.each([
    ['no variants', [], false],
    ['a poster and a fallback only', [variant('poster'), variant('fallback')], false],
    ['a live sequence variant', [variant('720-h264')], true],
    ['a live stream variant', [variant('hls')], false],
    ['a live af variant that records its output', [variant('x', undefined, 'af')], true],
    ['a live hls variant that records its output', [variant('hls', undefined, 'hls')], false],
    ['only retired ones', [variant('720-h264', '2026-01-01')], false],
  ])('is decided by %s', (_name, variants, locked) => {
    expect(isFpsLocked(sequence({ variants }))).toBe(locked);
  });
});

describe('desiredOutputs with per-asset overrides', () => {
  const find = (asset: Asset, id: string, settings = makeSettings()) =>
    desiredOutputs(asset, settings).find((output) => output.id === id) as any;

  it('turns a codec on or off per preset', () => {
    const asset = sequence({
      presetIds: ['1280', '1920'],
      probe: probe(3000),
      overrides: { codecs: { '1280': { h265: true }, '1920': { h265: false } } },
    });

    expect(ids(asset)).toEqual(['1280-h264', '1280-h265', '1920-h264', 'poster', 'fallback']);
  });

  it('sets the GOP per preset and the chunk size', () => {
    const asset = sequence({ overrides: { gop: { '720': 1 }, chunkBytes: 262144 } });

    expect(find(asset, '720-h264')).toMatchObject({ gop: 1, chunkBytes: 262144 });
    expect(find(asset, '1920-h264')).toMatchObject({ gop: 12, chunkBytes: 262144 });
  });

  it('takes the CRF of the override over the default', () => {
    expect(find(sequence({ overrides: { crf: { '720-h264': 18 } } }), '720-h264').crf).toBe(18);
  });

  it('drops the fallback when it is turned off', () => {
    expect(ids(sequence({ overrides: { fallback: { enabled: false } } }))).not.toContain(
      'fallback'
    );
    expect(ids(sequence({ overrides: { fallback: { enabled: true } } }))).toContain('fallback');
  });

  it('sets the width of the fallback', () => {
    const asset = sequence({ overrides: { fallback: { maxWidth: 1280 }, crf: { fallback: 20 } } });

    expect(find(asset, 'fallback')).toEqual({
      id: 'fallback',
      type: 'mp4',
      maxWidth: 1280,
      crf: 20,
    });
  });

  it('lets an asset choose a preset that is disabled in the defaults', () => {
    const settings = structuredClone(DEFAULT_SETTINGS);

    expect(ids(sequence({ presetIds: ['1920', '2560'], probe: probe(3000) }), settings)).toEqual([
      '1920-h264',
      '1920-h265',
      '2560-h264',
      '2560-h265',
      'poster',
      'fallback',
    ]);
    // Without presetIds only the enabled presets count.
    expect(ids(sequence({ presetIds: null, probe: probe(3000) }), settings)).not.toContain(
      '2560-h264'
    );
  });

  it('ignores override keys of presets that no longer exist', () => {
    const asset = sequence({ overrides: { codecs: { '999': { h265: true } }, gop: { '999': 3 } } });

    expect(desiredOutputs(asset, makeSettings())).toEqual(
      desiredOutputs(sequence(), makeSettings())
    );
  });
});
