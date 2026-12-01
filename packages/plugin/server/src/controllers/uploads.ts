import type { IncomingHttpHeaders } from 'node:http';
import type { Readable } from 'node:stream';
import type { Core } from '@strapi/strapi';

import { PLUGIN_ID } from '../constants';
import { badRequest, PluginError } from '../errors';
import { handle, type ResponseContext } from './respond';

const PART_TYPE = 'application/octet-stream';

interface Context extends ResponseContext {
  params: Record<string, string>;
  request: { type: string; body?: unknown; headers: IncomingHttpHeaders };
  /** The raw request, which `strapi::body` leaves unread for a part. */
  req: Readable;
  state: { user?: { id: number } };
}

const integer = (ctx: Context, name: string) => {
  const text = ctx.params[name];
  const value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value)) {
    throw badRequest(`${name} must be an integer`);
  }
  return value;
};

/** The upload routes (spec 10.1). */
const uploads = ({ strapi }: { strapi: Core.Strapi }) => {
  const service = () => strapi.plugin(PLUGIN_ID).service('uploads');

  return {
    open: (ctx: Context) =>
      handle(ctx, async () => {
        const { assetId, filename, bytes, mime } = (ctx.request.body ?? {}) as Record<
          string,
          unknown
        >;
        const user = ctx.state.user;
        const opened = await service().open({ assetId, filename, bytes, mime, user });
        ctx.status = 200;
        ctx.body = opened;
      }),

    putPart: (ctx: Context) =>
      handle(ctx, async () => {
        if (ctx.request.type.trim().toLowerCase() !== PART_TYPE) {
          throw new PluginError(415, `a part must be sent as ${PART_TYPE}`);
        }
        const id = integer(ctx, 'id');
        const n = integer(ctx, 'n');
        await service().putPart(id, n, ctx.req, ctx.request.headers);
        ctx.status = 204;
      }),

    get: (ctx: Context) =>
      handle(ctx, async () => {
        const session = await service().get(integer(ctx, 'id'));
        ctx.status = 200;
        ctx.body = session;
      }),

    complete: (ctx: Context) =>
      handle(ctx, async () => {
        const result = await service().complete(integer(ctx, 'id'));
        ctx.status = 202;
        ctx.body = result;
      }),

    abort: (ctx: Context) =>
      handle(ctx, async () => {
        await service().abort(integer(ctx, 'id'));
        ctx.status = 204;
      }),
  };
};

export default uploads;
