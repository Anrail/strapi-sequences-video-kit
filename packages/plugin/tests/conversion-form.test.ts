import { describe, expect, it } from 'vitest';

import type { ConvertibleModel } from '../admin/src/api';
import {
  modelsFor,
  resolveChoice,
  sourceFields,
  targetFields,
} from '../admin/src/utils/conversionForm';

const model = (uid: string, fields: Partial<ConvertibleModel>): ConvertibleModel => ({
  uid,
  displayName: uid,
  kind: 'collectionType',
  media: [],
  stream: [],
  sequence: [],
  ...fields,
});

const PAGE = model('api::page.page', { media: ['video', 'file'], stream: ['stream'] });
const HERO = model('sections.hero', { media: ['clip'], sequence: ['scroll'] });
const HOME = model('api::home.home', { media: ['video'] });
const MODELS = [HOME, PAGE, HERO];

describe('fields of a direction', () => {
  it('goes from media to the asset fields', () => {
    expect(sourceFields(PAGE, 'media-to-asset')).toEqual(['video', 'file']);
    expect(targetFields(PAGE, 'media-to-asset')).toEqual(['stream']);
  });

  it('goes from the asset fields to media', () => {
    expect(sourceFields(HERO, 'asset-to-media')).toEqual(['scroll']);
    expect(targetFields(HERO, 'asset-to-media')).toEqual(['clip']);
  });

  it('offers only the models that have a source and a target', () => {
    expect(modelsFor(MODELS, 'media-to-asset')).toEqual([PAGE, HERO]);
    expect(modelsFor(MODELS, 'asset-to-media')).toEqual([PAGE, HERO]);
    expect(modelsFor([HOME], 'media-to-asset')).toEqual([]);
  });
});

describe('resolveChoice', () => {
  it('takes the first valid values where nothing is chosen', () => {
    expect(resolveChoice(MODELS, 'media-to-asset', {})).toEqual({
      uid: PAGE.uid,
      from: 'video',
      to: 'stream',
    });
  });

  it('keeps what is chosen and still valid', () => {
    const choice = { uid: PAGE.uid, from: 'file', to: 'stream' };

    expect(resolveChoice(MODELS, 'media-to-asset', choice)).toEqual(choice);
  });

  it('replaces the fields that do not fit the direction', () => {
    const choice = { uid: HERO.uid, from: 'clip', to: 'scroll' };

    expect(resolveChoice(MODELS, 'asset-to-media', choice)).toEqual({
      uid: HERO.uid,
      from: 'scroll',
      to: 'clip',
    });
  });

  it('is null when nothing can be converted', () => {
    expect(resolveChoice([HOME], 'media-to-asset', {})).toBeNull();
  });
});
