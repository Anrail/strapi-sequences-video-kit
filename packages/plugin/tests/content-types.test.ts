import { describe, expect, it } from 'vitest';

import { ASSET_UID, JOB_UID, PLUGIN_ID, UPLOAD_SESSION_UID } from '../server/src/constants';
import contentTypes from '../server/src/content-types';
import { asset } from '../server/src/content-types/asset';
import { job } from '../server/src/content-types/job';
import { uploadSession } from '../server/src/content-types/upload-session';

const enumeration = (values: string[], extra: Record<string, unknown> = {}) => ({
  type: 'enumeration',
  enum: values,
  ...extra,
});
const string = { type: 'string' };
const integer = { type: 'integer' };
const json = { type: 'json' };
const text = { type: 'text' };
const datetime = { type: 'datetime' };

describe('content types', () => {
  it('are registered under the names of their uids', () => {
    expect(contentTypes).toEqual({ asset, job, 'upload-session': uploadSession });
    expect(Object.keys(contentTypes).map((name) => `plugin::${PLUGIN_ID}.${name}`)).toEqual([
      ASSET_UID,
      JOB_UID,
      UPLOAD_SESSION_UID,
    ]);
  });

  it.each([
    ['svk_assets', 'asset', 'assets', asset],
    ['svk_jobs', 'job', 'jobs', job],
    ['svk_upload_sessions', 'upload-session', 'upload-sessions', uploadSession],
  ])('%s is a hidden collection type', (collectionName, singularName, pluralName, { schema }) => {
    expect(schema.kind).toBe('collectionType');
    expect(schema.collectionName).toBe(collectionName);
    expect(schema.info).toMatchObject({
      singularName,
      pluralName,
      displayName: expect.any(String),
    });
    // No `timestamps: false`: createdAt orders the queue.
    expect(schema.options).toEqual({ draftAndPublish: false });
    expect(schema.pluginOptions).toEqual({
      'content-manager': { visible: false },
      'content-type-builder': { visible: false },
    });
  });

  it('asset has the attributes of spec 9.1', () => {
    expect(asset.schema.attributes).toEqual({
      kind: enumeration(['sequence', 'stream'], { required: true }),
      title: { type: 'string', required: true },
      slug: { type: 'string', required: true, unique: true },
      status: enumeration(
        ['draft', 'uploading', 'queued', 'processing', 'ready', 'failed', 'broken'],
        { default: 'draft' }
      ),
      folderId: integer,
      sourceFileId: integer,
      posterFileId: integer,
      fallbackFileId: integer,
      probe: json,
      common: json,
      presetIds: json,
      overrides: json,
      variants: json,
      error: text,
    });
  });

  it('job has the attributes of spec 9.1', () => {
    expect(job.schema.attributes).toEqual({
      assetId: { type: 'integer', required: true },
      kind: enumeration(['sequence', 'stream']),
      spec: json,
      status: enumeration(
        [
          'queued',
          'claimed',
          'encoding',
          'uploading',
          'publishing',
          'done',
          'partial',
          'failed',
          'cancelled',
        ],
        { default: 'queued' }
      ),
      mode: enumeration(['server', 'local-cli', 'remote']),
      priority: { type: 'integer', default: 0 },
      attempts: { type: 'integer', default: 0 },
      claimedBy: string,
      lease: string,
      leaseUntil: datetime,
      cancelRequested: { type: 'boolean', default: false },
      progress: json,
      logTail: text,
      error: text,
      startedAt: datetime,
      finishedAt: datetime,
    });
  });

  it('upload-session has the attributes of spec 9.1', () => {
    expect(uploadSession.schema.attributes).toEqual({
      purpose: enumeration(['master', 'job-output']),
      assetId: integer,
      jobId: integer,
      output: string,
      filename: string,
      mime: string,
      bytes: { type: 'biginteger' },
      partBytes: integer,
      sha256: string,
      status: enumeration(
        ['open', 'assembled', 'storing', 'done', 'failed', 'expired', 'aborted'],
        { default: 'open' }
      ),
      createdBy: integer,
      touchedAt: datetime,
      error: text,
    });
  });
});
