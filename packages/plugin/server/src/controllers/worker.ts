import type { IncomingHttpHeaders } from 'node:http';
import type { Readable } from 'node:stream';
import type { Core } from '@strapi/strapi';
import { PROTOCOL } from 'sequences-video-kit-processor/protocol';

import { PLUGIN_ID } from '../constants';
import { protocolHeaderOk } from '../core/worker-lease';
import { badRequest, PluginError } from '../errors';
import { handle, type ResponseContext } from './respond';

interface Context extends ResponseContext {
  params: Record<string, string>;
  request: { type: string; body?: unknown; headers: IncomingHttpHeaders };
  /** The raw request, which `strapi::body` leaves unread for a part. */
  req: Readable;
  state: { auth?: { strategy?: { name?: string } } };
}

const header = (ctx: Context, name: string): string | undefined => {
  const value = ctx.request.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/** 426 unless the worker's protocol is one this plugin speaks. */
const checkProtocol = (ctx: Context) => {
  const value = header(ctx, 'x-svk-protocol');
  if (protocolHeaderOk(value)) return;
  const received = value !== undefined && /^\d+$/.test(value.trim()) ? Number(value) : undefined;
  const pluginOlder = received !== undefined && received > PROTOCOL.max;
  const upgrade = pluginOlder ? 'strapi-sequences-video-kit' : 'sequences-video-kit-processor';
  throw new PluginError(
    426,
    `X-SVK-Protocol ${value ?? '(missing)'} is outside the supported ` +
      `${PROTOCOL.min}..${PROTOCOL.max}: upgrade ${upgrade}`,
    { protocol: { min: PROTOCOL.min, max: PROTOCOL.max } }
  );
};

/** Strapi 5.48 names its API-token strategy `content-api-token`; earlier 5.x used `api-token`. */
const API_TOKEN_STRATEGIES = ['content-api-token', 'api-token'];

const checkAuth = (ctx: Context) => {
  if (!API_TOKEN_STRATEGIES.includes(ctx.state.auth?.strategy?.name ?? '')) {
    throw new PluginError(403, 'worker routes accept only an API token');
  }
};

const PART_TYPE = 'application/octet-stream';

const integer = (ctx: Context, name: string) => {
  const text = ctx.params[name];
  const value = Number(text);
  if (!/^\d+$/.test(text ?? '') || !Number.isSafeInteger(value)) {
    throw badRequest(`${name} must be an integer`);
  }
  return value;
};

const jobId = (ctx: Context) => {
  const text = ctx.params.id;
  const value = Number(text);
  if (!/^\d+$/.test(text ?? '') || !Number.isSafeInteger(value) || value < 1) {
    throw badRequest('id must be a positive integer');
  }
  return value;
};

/** The worker routes (spec 8, D21). */
const worker = ({ strapi }: { strapi: Core.Strapi }) => {
  const service = () => strapi.plugin(PLUGIN_ID).service('worker');

  const caller = (ctx: Context) => ({
    processor: header(ctx, 'x-svk-processor'),
    token: /^Bearer (.+)$/i.exec(header(ctx, 'authorization') ?? '')?.[1],
  });

  /** Protocol, then the auth strategy, then the action. */
  const guarded = (action: (ctx: Context) => Promise<void>) => (ctx: Context) =>
    handle(ctx, async () => {
      checkProtocol(ctx);
      checkAuth(ctx);
      await action(ctx);
    });

  return {
    hello: guarded(async (ctx) => {
      ctx.status = 200;
      ctx.body = await service().hello({
        ...caller(ctx),
        processorId: header(ctx, 'x-svk-processor-id'),
      });
    }),

    claim: guarded(async (ctx) => {
      const claimed = await service().claim(ctx.request.body, caller(ctx));
      if (!claimed) {
        ctx.status = 204;
        return;
      }
      ctx.status = 200;
      ctx.body = claimed;
    }),

    heartbeat: guarded(async (ctx) => {
      const id = jobId(ctx);
      ctx.status = 200;
      ctx.body = await service().heartbeat(id, ctx.request.body, caller(ctx));
    }),

    files: guarded(async (ctx) => {
      const id = jobId(ctx);
      ctx.status = 200;
      ctx.body = await service().files(id, ctx.request.body);
    }),

    filePart: guarded(async (ctx) => {
      if (ctx.request.type.trim().toLowerCase() !== PART_TYPE) {
        throw new PluginError(415, `a part must be sent as ${PART_TYPE}`);
      }
      const id = jobId(ctx);
      const uploadId = integer(ctx, 'uploadId');
      const n = integer(ctx, 'n');
      await service().filePart(id, uploadId, n, ctx.req, ctx.request.headers);
      ctx.status = 204;
    }),

    fileComplete: guarded(async (ctx) => {
      const id = jobId(ctx);
      const uploadId = integer(ctx, 'uploadId');
      ctx.status = 200;
      ctx.body = await service().fileComplete(id, uploadId, ctx.request.body);
    }),

    complete: guarded(async (ctx) => {
      const id = jobId(ctx);
      ctx.status = 202;
      ctx.body = await service().complete(id, ctx.request.body, {
        ...caller(ctx),
        processorId: header(ctx, 'x-svk-processor-id'),
      });
    }),

    fail: guarded(async (ctx) => {
      const id = jobId(ctx);
      ctx.status = 200;
      ctx.body = await service().fail(id, ctx.request.body, caller(ctx));
    }),
  };
};

export default worker;
