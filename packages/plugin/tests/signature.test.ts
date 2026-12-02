import { createHash } from 'node:crypto';
import { RECIPE_VERSION, type Output } from 'sequences-video-kit-processor/protocol';
import { describe, expect, it } from 'vitest';

import { DEFAULT_SETTINGS } from '../server/src/core/settings';
import { canonicalJson, diffVariants, signatureOf } from '../server/src/core/signature';
import { desiredOutputs, type Asset } from '../server/src/core/spec';

const asset: Asset = {
  kind: 'sequence',
  common: { fps: 30 },
  presetIds: ['720', '1920'],
};

const signatures = (target: Asset) =>
  Object.fromEntries(
    desiredOutputs(target, DEFAULT_SETTINGS).map((output) => [
      output.id,
      signatureOf(output, target.common),
    ])
  );

/** One live variant per desired output, as a publisher would record them. */
const upToDate = (target: Asset) =>
  Object.entries(signatures(target)).map(([outputId, signature]) => ({ outputId, signature }));

describe('canonicalJson', () => {
  it('sorts object keys recursively and keeps the order of arrays', () => {
    const value = { b: [{ d: 1, c: 2 }, 3, 1], a: { f: null, e: 'x' } };

    expect(canonicalJson(value)).toBe('{"a":{"e":"x","f":null},"b":[{"c":2,"d":1},3,1]}');
  });
});

describe('signatureOf', () => {
  const output: Output = { id: 'fallback', type: 'mp4', maxWidth: 720, crf: 26 };

  it('is the sha256 of the output, the frame rate and the recipe version', () => {
    const json =
      `{"fps":30,"output":{"crf":26,"id":"fallback","maxWidth":720,"type":"mp4"},` +
      `"recipe":${RECIPE_VERSION}}`;

    expect(signatureOf(output, { fps: 30 })).toBe(createHash('sha256').update(json).digest('hex'));
  });

  it('treats a missing common frame rate as null', () => {
    expect(signatureOf(output, undefined)).toBe(signatureOf(output, {}));
    expect(signatureOf(output, null)).toBe(signatureOf(output, {}));
    expect(signatureOf(output, {})).not.toBe(signatureOf(output, { fps: 30 }));
  });

  it('ignores the key order of the output', () => {
    const reordered: Output = { crf: 26, maxWidth: 720, type: 'mp4', id: 'fallback' };

    expect(signatureOf(reordered, { fps: 30 })).toBe(signatureOf(output, { fps: 30 }));
  });

  it('changes with the recipe number', () => {
    expect(signatureOf(output, {}, RECIPE_VERSION)).toBe(signatureOf(output, {}));
    expect(signatureOf(output, {}, RECIPE_VERSION + 1)).not.toBe(signatureOf(output, {}));
  });

  it('leaves the frame rate out for outputs that do not use it (poster, hls)', () => {
    const poster: Output = {
      id: 'poster',
      type: 'poster',
      time: 0,
      maxWidth: 1920,
      smallWidth: 854,
      quality: 80,
    };
    const hls: Output = {
      id: 'hls',
      type: 'hls',
      ladder: [{ height: 480, crf: 26, maxrateKbps: 1200 }],
      small: 480,
      audio: false,
      maxFps: 30,
      segmentSeconds: 2,
    };

    expect(signatureOf(poster, { fps: 30 })).toBe(signatureOf(poster, { fps: 25 }));
    expect(signatureOf(poster, { fps: 30 })).toBe(signatureOf(poster, {}));
    expect(signatureOf(hls, { fps: 30 })).toBe(signatureOf(hls, { fps: 24 }));
    expect(signatureOf(output, { fps: 30 })).not.toBe(signatureOf(output, { fps: 25 }));
  });

  it('names maxWidth, quality and smallWidth for a poster recorded as a JPEG', () => {
    const jpeg = { id: 'poster', type: 'poster', time: 0 } as Output;
    const live = {
      outputId: 'poster',
      signature: signatureOf(jpeg, {}),
      output: jpeg,
    };
    const { stale } = diffVariants({ kind: 'stream', variants: [live] }, DEFAULT_SETTINGS);
    expect(stale).toHaveLength(1);
    expect(stale[0]!.id).toBe('poster');
    expect([...stale[0]!.changed].sort()).toEqual(['maxWidth', 'quality', 'smallWidth']);
  });

  it('changes only for the output whose crf is overridden', () => {
    const before = signatures(asset);
    const after = signatures({ ...asset, overrides: { crf: { '1920-h265': 30 } } });

    expect(Object.keys(after)).toEqual(Object.keys(before));
    expect(Object.keys(after).filter((id) => after[id] !== before[id])).toEqual(['1920-h265']);
  });
});

describe('diffVariants', () => {
  it('reports every desired output as missing for an asset without variants', () => {
    const diff = diffVariants(asset, DEFAULT_SETTINGS);

    expect(diff).toEqual({
      missing: desiredOutputs(asset, DEFAULT_SETTINGS),
      stale: [],
      obsolete: [],
    });
  });

  it('reports nothing for an up to date asset', () => {
    const diff = diffVariants({ ...asset, variants: upToDate(asset) }, DEFAULT_SETTINGS);

    expect(diff).toEqual({ missing: [], stale: [], obsolete: [] });
  });

  it('classifies a missing, a stale and an obsolete variant and ignores retired ones', () => {
    const variants = upToDate(asset)
      .filter(({ outputId }) => outputId !== '720-h264')
      .map((variant) =>
        variant.outputId === '1920-h264' ? { ...variant, signature: 'old' } : variant
      );
    const retiredAt = '2026-12-01T00:00:00.000Z';

    const diff = diffVariants(
      {
        ...asset,
        variants: [
          ...variants,
          { outputId: '1280-h264', signature: 'old' },
          // Retired: neither makes 720-h264 live nor counts as obsolete or stale.
          { outputId: '720-h264', signature: signatures(asset)['720-h264'], retiredAt },
          { outputId: '2560-h264', signature: 'old', retiredAt },
          { outputId: 'poster', signature: 'old', retiredAt },
        ],
      },
      DEFAULT_SETTINGS
    );

    expect(diff.missing.map(({ id }) => id)).toEqual(['720-h264']);
    expect(diff.stale).toEqual([{ id: '1920-h264', changed: ['unknown'] }]);
    expect(diff.obsolete).toEqual(['1280-h264']);
  });

  /** One live variant per desired output, with the output it was encoded from. */
  const recorded = (target: Asset, settings = DEFAULT_SETTINGS) =>
    desiredOutputs(target, settings).map((output) => ({
      outputId: output.id,
      signature: signatureOf(output, target.common),
      output: structuredClone(output),
    }));

  it('names every key of a stale output that differs from the recorded one', () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    const preset = settings.sequencePresets.find(({ id }) => id === '720')!;
    preset.maxWidth = 960;
    preset.h264.crf = 20;

    const diff = diffVariants({ ...asset, variants: recorded(asset) }, settings);

    expect(diff.stale).toEqual([{ id: '720-h264', changed: ['maxWidth', 'crf'] }]);
  });

  it('compares nested values, whatever the order of their keys', () => {
    const stream: Asset = { kind: 'stream', common: { fps: 30 } };
    const variants = recorded(stream).map((variant) =>
      variant.output.type === 'hls'
        ? {
            ...variant,
            output: {
              ...variant.output,
              ladder: variant.output.ladder.map(({ height, crf, maxrateKbps }) => ({
                maxrateKbps,
                crf,
                height,
              })),
            },
          }
        : variant
    );
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.streamMaxFps = 25;

    expect(diffVariants({ ...stream, variants }, settings).stale).toEqual([
      { id: 'hls', changed: ['maxFps'] },
    ]);

    settings.streamLadder[0].crf = 30;
    expect(diffVariants({ ...stream, variants }, settings).stale).toEqual([
      { id: 'hls', changed: ['ladder', 'maxFps'] },
    ]);
  });

  it('reports a frame-rate change on the outputs that use it and leaves the poster fresh', () => {
    // The frame rate is part of the signature of `af` and `mp4` outputs, not of their output.
    const variants = recorded(asset).map((variant) => ({ ...variant, fps: 30 }));
    const diff = diffVariants({ ...asset, common: { fps: 25 }, variants }, DEFAULT_SETTINGS);
    const usesFps = desiredOutputs(asset, DEFAULT_SETTINGS).filter(
      ({ type }) => type === 'af' || type === 'mp4'
    );

    expect(usesFps.length).toBeGreaterThan(1);
    expect(diff.stale).toEqual(usesFps.map(({ id }) => ({ id, changed: ['fps'] })));
  });

  it('reads the frame rate of an older variant from its meta', () => {
    const variants = recorded(asset).map((variant) => ({ ...variant, meta: { fps: 30 } }));
    const diff = diffVariants({ ...asset, common: { fps: 25 }, variants }, DEFAULT_SETTINGS);

    expect(diff.stale.length).toBeGreaterThan(0);
    expect(diff.stale.every(({ changed }) => changed.join() === 'fps')).toBe(true);
  });

  it('reports an unknown change when only the recipe version differs', () => {
    const variants = desiredOutputs(asset, DEFAULT_SETTINGS).map((output) => ({
      outputId: output.id,
      signature: signatureOf(output, asset.common, RECIPE_VERSION - 1),
      output: structuredClone(output),
      fps: 30,
    }));
    const diff = diffVariants({ ...asset, variants }, DEFAULT_SETTINGS);

    expect(diff.stale.map(({ changed }) => changed)).toEqual(
      desiredOutputs(asset, DEFAULT_SETTINGS).map(() => ['unknown'])
    );
  });
});

describe('diffVariants after a master replacement', () => {
  it('reports a live variant marked stale for the master even when its signature matches', () => {
    const variants = upToDate(asset).map((variant) =>
      variant.outputId === '720-h264' ? { ...variant, staleReason: 'master' as const } : variant
    );

    const diff = diffVariants({ ...asset, variants }, DEFAULT_SETTINGS);

    expect(diff.stale).toEqual([{ id: '720-h264', changed: ['master'] }]);
    expect(diff.missing).toEqual([]);
  });

  it('ignores the mark of a retired variant and of a variant without one', () => {
    const variants = [
      ...upToDate(asset).map((variant) => ({ ...variant, staleReason: null })),
      {
        outputId: '720-h264',
        signature: 'old',
        retiredAt: '2026-01-01',
        staleReason: 'master' as const,
      },
    ];

    expect(diffVariants({ ...asset, variants }, DEFAULT_SETTINGS).stale).toEqual([]);
  });
});
