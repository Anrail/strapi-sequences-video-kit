import { describe, expect, it } from 'vitest';

import {
  AVAILABLE_MODES,
  addPreset,
  previewSnippet,
  toForm,
  toSettings,
  validateForm,
} from '../admin/src/utils/settingsForm';
import { DEFAULT_SETTINGS, parseSettings, type Settings } from '../server/src/core/settings';

const defaults = (): Settings => structuredClone(DEFAULT_SETTINGS);

/** The defaults with one change. */
const changed = (change: (settings: Settings) => void): Settings => {
  const settings = defaults();
  change(settings);
  return settings;
};

describe('toForm and toSettings', () => {
  it('turn the defaults into a form and back without a change', () => {
    expect(toSettings(toForm(defaults()))).toEqual(DEFAULT_SETTINGS);
  });

  it('keep a chunk size that is not a whole number of KiB', () => {
    const settings = changed((s) => (s.chunkBytes = 262145));

    expect(toSettings(toForm(settings))).toEqual(settings);
  });

  it('carry the frame rate of a sequence', () => {
    const settings = changed((s) => (s.sequenceFps = 24));

    expect(toForm(settings).sequenceFps).toBe('24');
    expect(toSettings(toForm(settings))).toEqual(settings);
  });

  it('show the chunk size in KiB and store it in bytes', () => {
    const form = toForm(defaults());

    expect(form.chunkKiB).toBe('1024');
    expect(toSettings({ ...form, chunkKiB: '512' }).chunkBytes).toBe(524288);
  });

  it('mark every loaded preset as saved, each with its own key', () => {
    const { sequencePresets } = toForm(defaults());

    expect(sequencePresets.map(({ isNew }) => isNew)).toEqual([false, false, false, false]);
    expect(new Set(sequencePresets.map(({ key }) => key)).size).toBe(4);
  });
});

describe('addPreset', () => {
  it('appends a new row with a free key, which only needs an id and a width', () => {
    const form = addPreset(addPreset(toForm(defaults())));
    const { sequencePresets } = form;

    expect(sequencePresets).toHaveLength(6);
    expect(sequencePresets[5]).toMatchObject({ isNew: true, id: '', maxWidth: '' });
    expect(new Set(sequencePresets.map(({ key }) => key)).size).toBe(6);
    expect(Object.keys(validateForm(addPreset(toForm(defaults()))))).toEqual([
      'sequencePresets[4].id',
      'sequencePresets[4].maxWidth',
    ]);
  });
});

describe('validateForm', () => {
  it('accepts the defaults', () => {
    expect(validateForm(toForm(defaults()))).toEqual({});
  });

  it.each<[string, string, Settings]>([
    [
      'an odd maxWidth',
      'sequencePresets[0].maxWidth',
      changed((s) => (s.sequencePresets[0].maxWidth = 721)),
    ],
    [
      'a maxWidth over 3840',
      'sequencePresets[0].maxWidth',
      changed((s) => (s.sequencePresets[0].maxWidth = 3842)),
    ],
    ['a duplicate id', 'sequencePresets[1].id', changed((s) => (s.sequencePresets[1].id = '720'))],
    [
      'an id with a capital letter',
      'sequencePresets[0].id',
      changed((s) => (s.sequencePresets[0].id = 'Wide')),
    ],
    [
      'an id of 49 characters',
      'sequencePresets[0].id',
      changed((s) => (s.sequencePresets[0].id = 'a'.repeat(49))),
    ],
    ['a GOP of 0', 'sequencePresets[0].gop', changed((s) => (s.sequencePresets[0].gop = 0))],
    ['crf 60', 'sequencePresets[0].h264.crf', changed((s) => (s.sequencePresets[0].h264.crf = 60))],
    [
      'a wrong crf of a codec that is off',
      'sequencePresets[0].h265.crf',
      changed((s) => (s.sequencePresets[0].h265.crf = 52)),
    ],
    ['a frame rate of 0', 'sequenceFps', changed((s) => (s.sequenceFps = 0))],
    ['a frame rate of 61', 'sequenceFps', changed((s) => (s.sequenceFps = 61))],
    ['a fractional frame rate', 'sequenceFps', changed((s) => (s.sequenceFps = 29.97))],
    ['chunkBytes 1000', 'chunkBytes', changed((s) => (s.chunkBytes = 1000))],
    ['chunkBytes over the limit', 'chunkBytes', changed((s) => (s.chunkBytes = 16777217))],
    ['an odd fallback width', 'fallback.maxWidth', changed((s) => (s.fallback.maxWidth = 721))],
    ['a fallback crf of 60', 'fallback.crf', changed((s) => (s.fallback.crf = 60))],
    [
      'no enabled preset',
      'sequencePresets',
      changed((s) => {
        for (const preset of s.sequencePresets) preset.enabled = false;
      }),
    ],
    [
      'no enabled codec',
      'sequencePresets',
      changed((s) => {
        for (const preset of s.sequencePresets) {
          preset.h264.enabled = false;
          preset.h265.enabled = false;
        }
      }),
    ],
    ['an empty preset list', 'sequencePresets', changed((s) => (s.sequencePresets = []))],
  ])('flags %s as the server does', (_case, field, settings) => {
    expect(Object.keys(validateForm(toForm(settings)))).toEqual([field]);
    expect(parseSettings(settings)).toEqual({
      ok: false,
      errors: [expect.stringContaining(`${field} `)],
    });
  });

  it('accepts an id of 48 characters', () => {
    const settings = changed((s) => (s.sequencePresets[0].id = 'a'.repeat(48)));

    expect(validateForm(toForm(settings))).toEqual({});
  });

  it.each(['', ' ', 'abc', '1.5'])('flags the number input %j', (text) => {
    const form = toForm(defaults());
    form.sequencePresets[0].h264.crf = text;
    form.sequencePresets[0].gop = text;

    expect(Object.keys(validateForm(form))).toEqual([
      'sequencePresets[0].gop',
      'sequencePresets[0].h264.crf',
    ]);
  });

  it('flags an empty crf although 0 is allowed', () => {
    const form = toForm(defaults());
    form.fallback.crf = '';

    expect(Object.keys(validateForm(form))).toEqual(['fallback.crf']);
  });
});

describe('previewSnippet', () => {
  it('replaces the three placeholders everywhere and leaves other text alone', () => {
    const template =
      '<A slug="{{slug}}" url="{{apiUrl}}" title="{{title}}">{{slug}} {{other}} {{ slug }} $& {x}';

    expect(previewSnippet('sequence', template)).toBe(
      '<A slug="about" url="https://example.com/api/sequences-video-kit/sequences/about" ' +
        'title="About">about {{other}} {{ slug }} $& {x}'
    );
  });

  it('uses the stream route for the stream snippet', () => {
    expect(previewSnippet('stream', '{{apiUrl}}')).toBe(
      'https://example.com/api/sequences-video-kit/streams/about'
    );
  });
});

describe('AVAILABLE_MODES', () => {
  it('has server and local-cli, not remote', () => {
    expect(AVAILABLE_MODES).toContain('server');
    expect(AVAILABLE_MODES).toContain('local-cli');
    expect(AVAILABLE_MODES).not.toContain('remote');
  });
});
