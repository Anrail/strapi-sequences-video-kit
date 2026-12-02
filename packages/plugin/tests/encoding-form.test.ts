import { describe, expect, it } from 'vitest';

import {
  frameCount,
  selectedPresets,
  toForm,
  toValues,
  validateEncoding,
  type EncodingForm,
} from '../admin/src/utils/encodingForm';
import { DEFAULT_SETTINGS, type Settings } from '../server/src/core/settings';
import { desiredOutputs } from '../server/src/core/spec';

const presets = (): Settings['sequencePresets'] =>
  structuredClone(DEFAULT_SETTINGS).sequencePresets;

/** An empty form of the default presets, with one change. */
const formWith = (change: (form: EncodingForm) => void): EncodingForm => {
  const form = toForm({ presetIds: null, overrides: null }, presets());
  change(form);
  return form;
};

describe('toForm', () => {
  it('is empty for an asset without overrides: every field shows its default', () => {
    const form = toForm({ presetIds: null, overrides: null }, presets());

    expect(form).toMatchObject({
      fps: '',
      presetIds: null,
      chunkKiB: '',
      posterTime: '',
      fallback: { enabled: true, maxWidth: '', crf: '' },
    });
    expect(Object.keys(form.presets)).toEqual(['720', '1280', '1920', '2560']);
    // The codec switches show what the preset has.
    expect(form.presets['1920']).toEqual({
      h264: true,
      h265: true,
      crf: { h264: '', h265: '' },
      gop: '',
    });
    expect(form.presets['720'].h265).toBe(false);
  });

  it('reads an empty preset list as the defaults, like the server', () => {
    expect(toForm({ presetIds: [], overrides: null }, presets()).presetIds).toBeNull();
  });

  it('drops a preset that the defaults no longer have', () => {
    const form = toForm({ presetIds: ['720', 'gone'], overrides: null }, presets());

    expect(form.presetIds).toEqual(['720']);
  });
});

describe('toValues', () => {
  it('sends no override and `presetIds: null` for an untouched form', () => {
    const form = toForm({ presetIds: null, overrides: null }, presets());

    expect(toValues(form, presets())).toEqual({ presetIds: null, overrides: {} });
  });

  it('round-trips every override', () => {
    const saved = {
      presetIds: ['720', '2560'],
      overrides: {
        fps: 24,
        crf: { '720-h264': 20, '2560-h265': 30, fallback: 28 },
        posterTime: 1.5,
        codecs: { '720': { h265: true }, '2560': { h264: false } },
        gop: { '2560': 6 },
        chunkBytes: 524288,
        fallback: { maxWidth: 480 },
      },
    };

    expect(toValues(toForm(saved, presets()), presets())).toEqual(saved);
  });

  it('sends only the filled keys', () => {
    const form = formWith((f) => {
      f.fps = ' 24 ';
      f.presets['1920'].crf.h265 = '30';
      f.presets['1280'].gop = ' ';
    });

    expect(toValues(form, presets())).toEqual({
      presetIds: null,
      overrides: { fps: 24, crf: { '1920-h265': 30 } },
    });
  });

  it('sends a codec switch only where it differs from the preset', () => {
    const form = formWith((f) => {
      f.presets['720'].h265 = true;
      f.presets['1920'].h265 = false;
      f.presets['1280'].h264 = true;
    });

    expect(toValues(form, presets()).overrides).toEqual({
      codecs: { '720': { h265: true }, '1920': { h265: false } },
    });
  });

  it('leaves out what belongs to a preset or a codec that is not used', () => {
    const form = formWith((f) => {
      f.presetIds = ['720'];
      f.presets['1920'] = { h264: false, h265: true, crf: { h264: '20', h265: '30' }, gop: '6' };
      f.presets['720'].crf.h265 = '31';
    });

    expect(toValues(form, presets())).toEqual({ presetIds: ['720'], overrides: {} });
  });

  it('keeps the chosen presets in the order of the defaults', () => {
    const form = formWith((f) => (f.presetIds = ['2560', '720']));

    expect(toValues(form, presets()).presetIds).toEqual(['720', '2560']);
  });

  it('stores the chunk size in bytes', () => {
    const form = formWith((f) => (f.chunkKiB = '512'));

    expect(toValues(form, presets()).overrides).toEqual({ chunkBytes: 524288 });
  });

  it('turns the fallback off and then drops its width and CRF', () => {
    const form = formWith((f) => (f.fallback = { enabled: false, maxWidth: '480', crf: '30' }));

    expect(toValues(form, presets()).overrides).toEqual({ fallback: { enabled: false } });
  });

  it('keeps what the form does not edit', () => {
    const saved = { presetIds: null, overrides: { audio: true, mode: 'x', posterTime: 2 } };

    expect(toValues(toForm(saved, presets()), presets())).toEqual(saved);
  });

  it('sends only the poster time of a stream', () => {
    const form = formWith((f) => {
      f.fps = '24';
      f.posterTime = '3';
      f.untouched = { audio: true };
    });

    expect(toValues(form, presets(), 'stream').overrides).toEqual({ audio: true, posterTime: 3 });
  });

  it('gives the server the outputs the form shows', () => {
    const form = formWith((f) => {
      f.presetIds = ['720', '2560'];
      f.presets['720'].h265 = true;
      f.presets['2560'].h264 = false;
      f.fallback.enabled = false;
    });
    const asset = { kind: 'sequence' as const, ...toValues(form, presets()) };

    expect(desiredOutputs(asset, DEFAULT_SETTINGS).map(({ id }) => id)).toEqual([
      '720-h264',
      '720-h265',
      '2560-h265',
      'poster',
    ]);
  });
});

describe('selectedPresets', () => {
  it('is the enabled presets while the asset uses the defaults', () => {
    const form = toForm({ presetIds: null, overrides: null }, presets());

    expect(selectedPresets(form, presets()).map(({ id }) => id)).toEqual(['720', '1280', '1920']);
  });

  it('includes a preset that is off by default once it is chosen', () => {
    const form = formWith((f) => (f.presetIds = ['2560']));

    expect(selectedPresets(form, presets()).map(({ id }) => id)).toEqual(['2560']);
  });
});

describe('validateEncoding', () => {
  it('accepts an empty form and the limits of every range', () => {
    expect(
      validateEncoding(toForm({ presetIds: null, overrides: null }, presets()), presets())
    ).toEqual({});
    for (const [fps, crf, chunkKiB, width] of [
      ['1', '0', '256', '320'],
      ['60', '51', '16384', '3840'],
    ]) {
      const form = formWith((f) => {
        f.fps = fps;
        f.presets['720'].crf.h264 = crf;
        f.presets['720'].gop = '1';
        f.chunkKiB = chunkKiB;
        f.posterTime = '0';
        f.fallback = { enabled: true, maxWidth: width, crf };
      });
      expect(validateEncoding(form, presets())).toEqual({});
    }
  });

  it.each<[string, string, (form: EncodingForm) => void]>([
    ['fps', 'fps', (f) => (f.fps = '0')],
    ['fps', 'fps', (f) => (f.fps = '61')],
    ['fps', 'fps', (f) => (f.fps = '29.97')],
    ['fps', 'fps', (f) => (f.fps = 'abc')],
    ['crf.720-h264', 'crf', (f) => (f.presets['720'].crf.h264 = '52')],
    ['crf.1920-h265', 'crf', (f) => (f.presets['1920'].crf.h265 = '-1')],
    ['gop.720', 'gop', (f) => (f.presets['720'].gop = '0')],
    ['gop.720', 'gop', (f) => (f.presets['720'].gop = '1.5')],
    ['chunkBytes', 'chunk', (f) => (f.chunkKiB = '255')],
    ['chunkBytes', 'chunk', (f) => (f.chunkKiB = '16385')],
    ['posterTime', 'posterTime', (f) => (f.posterTime = '-1')],
    ['posterTime', 'posterTime', (f) => (f.posterTime = 'x')],
    ['fallback.maxWidth', 'width', (f) => (f.fallback.maxWidth = '481')],
    ['fallback.maxWidth', 'width', (f) => (f.fallback.maxWidth = '318')],
    ['fallback.maxWidth', 'width', (f) => (f.fallback.maxWidth = '3842')],
    ['crf.fallback', 'crf', (f) => (f.fallback.crf = '52')],
  ])('flags %s as %s', (field, error, change) => {
    expect(validateEncoding(formWith(change), presets())).toEqual({ [field]: error });
  });

  it('ignores a field that is not sent', () => {
    const form = formWith((f) => {
      f.presetIds = ['720'];
      f.presets['1920'].gop = '0';
      f.presets['720'].crf.h265 = '99';
      f.fallback = { enabled: false, maxWidth: '1', crf: '99' };
    });

    expect(validateEncoding(form, presets())).toEqual({});
  });

  it('asks for at least one sequence output', () => {
    const noPreset = formWith((f) => (f.presetIds = []));
    const noCodec = formWith((f) => {
      f.presetIds = ['720'];
      f.presets['720'].h264 = false;
    });

    expect(validateEncoding(noPreset, presets())).toEqual({ presets: 'noOutput' });
    expect(validateEncoding(noCodec, presets())).toEqual({ presets: 'noOutput' });
  });

  it('leaves the outputs to the server when the presets are unknown', () => {
    const form = toForm({ presetIds: null, overrides: null }, []);

    expect(validateEncoding(form, [])).toEqual({});
  });

  it('checks only the poster time of a stream', () => {
    const form = formWith((f) => {
      f.fps = '0';
      f.presetIds = [];
      f.posterTime = '-1';
    });

    expect(validateEncoding(form, presets(), 'stream')).toEqual({ posterTime: 'posterTime' });
  });
});

describe('frameCount', () => {
  const master = { duration: 4.5, fps: 60 };

  it('uses the default frame rate while the field is empty', () => {
    expect(frameCount(master, '', 30)).toEqual({ fps: 30, frames: 135 });
  });

  it('follows the field', () => {
    expect(frameCount(master, '24', 30)).toEqual({ fps: 24, frames: 108 });
  });

  it('never exceeds the frame rate of the master', () => {
    expect(frameCount({ duration: 10, fps: 23.976 }, '30', 30)).toEqual({
      fps: 23.976,
      frames: 240,
    });
  });

  it('is unknown for a frame rate that is not valid', () => {
    expect(frameCount(master, '0', 30)).toBeNull();
    expect(frameCount(master, 'abc', 30)).toBeNull();
  });
});
