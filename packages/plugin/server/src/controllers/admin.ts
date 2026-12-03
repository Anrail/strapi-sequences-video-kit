import type { Core } from '@strapi/strapi';

import { PLUGIN_ID } from '../constants';
import { badRequest } from '../errors';
import type { CreateInput, ListInput, UpdateInput } from '../services/assets';
import { handle, type ResponseContext } from './respond';

interface Context extends ResponseContext {
  params: Record<string, string>;
  query: Record<string, unknown>;
  request: { body?: unknown; origin?: string };
  state: { user?: { id: number } };
}

const idOf = (ctx: Context) => {
  const text = ctx.params.id;
  const value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value)) {
    throw badRequest('id must be an integer');
  }
  return value;
};

/** The admin API (spec 12.1) next to the upload routes. */
const admin = ({ strapi }: { strapi: Core.Strapi }) => {
  const service = (name: string) => strapi.plugin(PLUGIN_ID).service(name);

  /** Runs an action and answers `{ data }` with what it returns. */
  const respond = (ctx: Context, action: () => Promise<unknown>, status = 200) =>
    handle(ctx, async () => {
      const data = await action();
      ctx.status = status;
      ctx.body = { data };
    });

  /** A job action, which answers with the id it was given. */
  const onJob = (ctx: Context, action: 'retry' | 'cancel') =>
    respond(ctx, async () => {
      const id = idOf(ctx);
      await service('runner')[action](id);
      return { id };
    });

  return {
    status: (ctx: Context) => respond(ctx, () => service('status').status()),

    getSettings: (ctx: Context) => respond(ctx, () => service('settings').get()),

    /** Only stores the settings: encoding is always asked for separately (spec 11). */
    updateSettings: (ctx: Context) => respond(ctx, () => service('settings').set(ctx.request.body)),

    /** What the proposed settings would change, without saving them. */
    settingsImpact: (ctx: Context) =>
      respond(ctx, () => service('settings').impact(ctx.request.body)),

    listAssets: (ctx: Context) =>
      respond(ctx, () => {
        const { kind, status, outdated, page, pageSize } = ctx.query as ListInput;
        return service('assets').list({ kind, status, outdated, page, pageSize });
      }),

    createAsset: (ctx: Context) =>
      respond(
        ctx,
        () => service('assets').create((ctx.request.body ?? {}) as CreateInput, ctx.state.user),
        201
      ),

    generateSlug: (ctx: Context) =>
      respond(ctx, () =>
        service('assets').generateSlug((ctx.request.body ?? {}) as { title?: unknown })
      ),

    checkSlug: (ctx: Context) =>
      respond(ctx, () =>
        service('assets').checkSlug((ctx.request.body ?? {}) as { slug?: unknown })
      ),

    getAsset: (ctx: Context) =>
      respond(ctx, async () => service('assets').get(idOf(ctx), ctx.request.origin ?? '')),

    updateAsset: (ctx: Context) =>
      respond(ctx, async () =>
        service('assets').update(idOf(ctx), (ctx.request.body ?? {}) as UpdateInput)
      ),

    deleteAsset: (ctx: Context) =>
      handle(ctx, async () => {
        await service('assets').remove(idOf(ctx));
        ctx.status = 204;
      }),

    encodeAsset: (ctx: Context) =>
      respond(ctx, async () => service('assets').encode(idOf(ctx), ctx.request.body ?? {})),

    bulkEncode: (ctx: Context) =>
      respond(ctx, () => service('assets').bulkEncode(ctx.request.body ?? {})),

    retryJob: (ctx: Context) => onJob(ctx, 'retry'),

    cancelJob: (ctx: Context) => onJob(ctx, 'cancel'),

    conversionFields: (ctx: Context) => respond(ctx, async () => service('conversion').fields()),

    /** Media fields into asset fields and back (D25 item 4). */
    runConversion: (ctx: Context) =>
      respond(ctx, () => service('conversion').run(ctx.request.body, ctx.state.user)),
  };
};

export default admin;
