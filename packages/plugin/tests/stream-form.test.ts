import { describe, expect, it } from 'vitest';

import type { Variant } from '../admin/src/api';
import { galleryControls } from '../admin/src/utils/encodeControls';
import {
  toForm,
  toValues,
  validateEncoding,
  type EncodingForm,
} from '../admin/src/utils/encodingForm';
import {
  addRung,
  toForm as toSettingsForm,
  toSettings,
  validateForm,
  type SettingsForm,
} from '../admin/src/utils/settingsForm';
import {
  formatBitrate,
  hlsEngine,
  levelLabel,
  rungLabel,
  streamSource,
} from '../admin/src/utils/stream';
import { DEFAULT_SETTINGS, parseSettings, type Settings } from '../server/src/core/settings';
import { desiredOutputs } from '../server/src/core/spec';

const ladder = (): Settings['streamLadder'] => structuredClone(DEFAULT_SETTINGS).streamLadder;

const streamForm = (overrides: Parameters<typeof toForm>[0]['overrides'] = null): EncodingForm =>
  toForm({ presetIds: null, overrides }, [], ladder());

/** An empty stream form with one change. */
const formWith = (change: (form: EncodingForm) => void): EncodingForm => {
  const form = streamForm();
  change(form);
  return form;
};

const valuesOf = (form: EncodingForm) => toValues(form, [], 'stream').overrides;

describe('the stream settings as a form', () => {
  it('is empty for a stream without overrides: every rung on, every field the default', () => {
    expect(streamForm()).toMatchObject({
      posterTime: '',
      stream: {
        mode: 'background',
        audio: false,
        maxFps: '',
        rungs: {
          360: { on: true, crf: '' },
          480: { on: true, crf: '' },
          720: { on: true, crf: '' },
          1080: { on: true, crf: '' },
        },
      },
    });
  });

  it('sends nothing for an untouched form', () => {
    expect(toValues(streamForm(), [], 'stream')).toEqual({ presetIds: null, overrides: {} });
  });

  it('sends only the filled keys', () => {
    expect(valuesOf(formWith((f) => (f.stream.maxFps = '25')))).toEqual({ maxFps: 25 });
    expect(valuesOf(formWith((f) => (f.stream.audio = true)))).toEqual({ audio: true });
    expect(valuesOf(formWith((f) => (f.stream.mode = 'player')))).toEqual({ mode: 'player' });
    expect(valuesOf(formWith((f) => (f.posterTime = '1.5')))).toEqual({ posterTime: 1.5 });
  });

  it('sends the rungs as a ladder once one is off or has its own CRF', () => {
    const form = formWith((f) => {
      f.stream.rungs[1080].on = false;
      f.stream.rungs[720].crf = '25';
    });

    expect(valuesOf(form)).toEqual({
      ladder: [{ height: 360 }, { height: 480 }, { height: 720, crf: 25 }],
    });
    expect(valuesOf(formWith((f) => (f.stream.rungs[480].crf = '28')))).toEqual({
      ladder: [{ height: 360 }, { height: 480, crf: 28 }, { height: 720 }, { height: 1080 }],
    });
  });

  it('drops the CRF of a rung that is off', () => {
    const form = formWith((f) => {
      f.stream.rungs[480] = { on: false, crf: '30' };
    });

    expect(valuesOf(form)).toEqual({
      ladder: [{ height: 360 }, { height: 720 }, { height: 1080 }],
    });
  });

  it('never sends a sequence key for a stream', () => {
    const form = formWith((f) => {
      f.fps = '24';
      f.chunkKiB = '512';
      f.fallback.enabled = false;
      f.posterTime = '3';
    });

    expect(valuesOf(form)).toEqual({ posterTime: 3 });
  });

  it('never sends a stream key for a sequence', () => {
    const form = formWith((f) => {
      f.stream.audio = true;
      f.stream.mode = 'player';
      f.stream.maxFps = '25';
      f.stream.rungs[480].on = false;
    });

    expect(toValues(form, [], 'sequence').overrides).toEqual({});
  });

  it('round trips the stored overrides', () => {
    const overrides = {
      mode: 'player',
      audio: true,
      maxFps: 24,
      posterTime: 2,
      ladder: [{ height: 480 }, { height: 720, crf: 25 }],
    };

    expect(valuesOf(streamForm(overrides))).toEqual(overrides);
  });

  it('reads the stored defaults as an empty form', () => {
    const overrides = {
      mode: 'background',
      audio: false,
      ladder: [{ height: 360 }, { height: 480 }, { height: 720 }, { height: 1080 }],
    };

    expect(valuesOf(streamForm(overrides))).toEqual({});
  });

  it('drops a stored rung that the settings no longer have', () => {
    const form = streamForm({ ladder: [{ height: 240 }, { height: 720 }] });

    expect(Object.keys(form.stream.rungs)).toEqual(['360', '480', '720', '1080']);
    expect(valuesOf(form)).toEqual({ ladder: [{ height: 720 }] });
  });

  it('gives the server the rungs the form shows', () => {
    const form = formWith((f) => {
      f.stream.rungs[1080].on = false;
      f.stream.rungs[720].crf = '25';
      f.stream.audio = true;
      f.stream.maxFps = '25';
    });
    const asset = { kind: 'stream' as const, overrides: valuesOf(form) };

    expect(desiredOutputs(asset, DEFAULT_SETTINGS)[0]).toEqual({
      id: 'hls',
      type: 'hls',
      ladder: [
        { height: 360, crf: 27, maxrateKbps: 700 },
        { height: 480, crf: 26, maxrateKbps: 1200 },
        { height: 720, crf: 25, maxrateKbps: 2800 },
      ],
      small: 480,
      audio: true,
      maxFps: 25,
      segmentSeconds: 2,
    });
  });
});

describe('the stream settings while typing', () => {
  it('accepts an untouched form', () => {
    expect(validateEncoding(streamForm(), [], 'stream')).toEqual({});
  });

  it('requires at least one rung', () => {
    const form = formWith((f) => {
      for (const rung of Object.values(f.stream.rungs)) rung.on = false;
    });

    expect(validateEncoding(form, [], 'stream')).toEqual({ ladder: 'noRung' });
  });

  it('asks nothing about the rungs when the defaults could not be read', () => {
    const form = toForm({ presetIds: null, overrides: null }, []);

    expect(validateEncoding(form, [], 'stream')).toEqual({});
    expect(toValues(form, [], 'stream').overrides).toEqual({});
  });

  it.each(['0', '61', '29.97', 'x'])('rejects a max fps of %s', (maxFps) => {
    const form = formWith((f) => (f.stream.maxFps = maxFps));

    expect(validateEncoding(form, [], 'stream')).toEqual({ maxFps: 'fps' });
  });

  it('rejects a CRF out of range on the rung it belongs to, and a bad poster time', () => {
    const form = formWith((f) => {
      f.stream.rungs[720].crf = '52';
      f.posterTime = '-1';
    });

    expect(validateEncoding(form, [], 'stream')).toEqual({
      'ladder.720': 'crf',
      posterTime: 'posterTime',
    });
  });

  it('ignores the sequence fields of a stream', () => {
    const form = formWith((f) => {
      f.fps = '99';
      f.chunkKiB = '1';
    });

    expect(validateEncoding(form, [], 'stream')).toEqual({});
  });
});

describe('the stream of an asset', () => {
  const variant = (patch: Partial<Variant>): Variant => ({
    outputId: 'hls',
    rev: 1,
    signature: 's',
    entryUrl: '/uploads/master_1.m3u8',
    smallEntryUrl: '/uploads/master-small_1.m3u8',
    meta: { rungs: [480, 720] },
    ...patch,
  });

  it('labels a rung by its height', () => {
    expect(rungLabel(720)).toBe('720p');
  });

  it('formats a bitrate', () => {
    expect(formatBitrate(850000)).toBe('850 kbit/s');
    expect(formatBitrate(2816000)).toBe('2.8 Mbit/s');
  });

  it('labels a level with its rung and bitrate', () => {
    expect(levelLabel({ height: 480, bitrate: 1234000 })).toBe('480p · 1.2 Mbit/s');
  });

  it('prefers hls.js over native HLS wherever MSE exists', () => {
    expect(hlsEngine(true, '')).toBe('hls.js');
    expect(hlsEngine(true, 'maybe')).toBe('hls.js'); // Chrome with built-in HLS
    expect(hlsEngine(false, 'maybe')).toBe('native'); // iPhone Safari
    expect(hlsEngine(false, 'probably')).toBe('native');
    expect(hlsEngine(false, '')).toBe('hls.js'); // reports "unsupported"
  });

  it('takes the newest live hls variant as the source', () => {
    const variants = [
      variant({ rev: 1, retiredAt: '2026-12-01T00:00:00.000Z', entryUrl: '/uploads/old.m3u8' }),
      variant({ rev: 2 }),
      variant({ outputId: 'poster', entryUrl: '/uploads/poster.jpg', meta: {} }),
    ];

    expect(streamSource(variants)).toEqual({
      hlsUrl: '/uploads/master_1.m3u8',
      smallUrl: '/uploads/master-small_1.m3u8',
      rungs: [480, 720],
    });
  });

  it('has no source without a live hls variant that has its master', () => {
    expect(streamSource([])).toBeNull();
    expect(streamSource([variant({ retiredAt: '2026-12-01T00:00:00.000Z' })])).toBeNull();
    expect(streamSource([variant({ entryUrl: null })])).toBeNull();
  });

  it('has no small master and no rungs when the variant reports none', () => {
    expect(streamSource([variant({ smallEntryUrl: undefined, meta: null })])).toEqual({
      hlsUrl: '/uploads/master_1.m3u8',
      smallUrl: null,
      rungs: [],
    });
  });

  it('offers Start and Stop as for a sequence', () => {
    const row = { hasMaster: true, status: 'draft' as const, outdated: false, job: null };

    expect(galleryControls(row)).toEqual({ start: true, stopJobId: null });
    expect(galleryControls({ ...row, status: 'ready' })).toEqual({ start: false, stopJobId: null });
    expect(galleryControls({ ...row, status: 'ready', outdated: true })).toEqual({
      start: true,
      stopJobId: null,
    });
    expect(galleryControls({ ...row, job: { id: 3, status: 'encoding', progress: null } })).toEqual(
      { start: false, stopJobId: 3 }
    );
  });
});

describe('the stream ladder of the settings page', () => {
  const form = (change?: (form: SettingsForm) => void): SettingsForm => {
    const made = toSettingsForm(structuredClone(DEFAULT_SETTINGS));
    change?.(made);
    return made;
  };

  it('shows the ladder as text and stores it as numbers', () => {
    const made = form();

    expect(
      made.streamLadder.map(({ height, crf, maxrateKbps }) => [height, crf, maxrateKbps])
    ).toEqual([
      ['360', '27', '700'],
      ['480', '26', '1200'],
      ['720', '24', '2800'],
      ['1080', '23', '5000'],
    ]);
    expect(made.streamSmallHeight).toBe('480');
    expect(made.streamMaxFps).toBe('30');
    expect(toSettings(made)).toEqual(DEFAULT_SETTINGS);
    expect(validateForm(made)).toEqual({});
  });

  it('adds an empty rung with a key of its own', () => {
    const made = addRung(form());

    expect(made.streamLadder).toHaveLength(5);
    expect(made.streamLadder[4]).toMatchObject({ height: '', crf: '', maxrateKbps: '' });
    expect(new Set(made.streamLadder.map(({ key }) => key)).size).toBe(5);
  });

  it('rejects what the server would reject', () => {
    const made = form((f) => {
      f.streamLadder[0].height = '481';
      f.streamLadder[1].height = '1080';
      f.streamLadder[1].crf = '52';
      f.streamLadder[3].maxrateKbps = '0';
      f.streamSmallHeight = '0';
      f.streamMaxFps = '121';
    });
    const errors = validateForm(made);

    expect(errors).toEqual({
      'streamLadder[0].height': 'height',
      'streamLadder[1].crf': 'crf',
      'streamLadder[3].height': 'heightDuplicate',
      'streamLadder[3].maxrateKbps': 'bitrate',
      streamSmallHeight: 'smallHeight',
      streamMaxFps: 'streamFps',
    });
    expect(parseSettings(toSettings(made))).toMatchObject({ ok: false });
  });

  it('needs 1 to 6 rungs', () => {
    expect(validateForm(form((f) => (f.streamLadder = [])))).toEqual({
      streamLadder: 'ladderCount',
    });
    let seven = form((f) => (f.streamLadder = []));
    for (let i = 0; i < 7; i += 1) {
      seven = addRung(seven);
      Object.assign(seven.streamLadder[i], {
        height: String(240 + i * 2),
        crf: '26',
        maxrateKbps: '1000',
      });
    }

    expect(validateForm(seven)).toEqual({ streamLadder: 'ladderCount' });
  });
});
