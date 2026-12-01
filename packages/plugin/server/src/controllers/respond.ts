import { PluginError } from '../errors';

/** What `handle` touches of a Koa context. */
export interface ResponseContext {
  status: number;
  body?: unknown;
}

/** Runs a controller action and turns a `PluginError` into the response. */
export const handle = async (ctx: ResponseContext, fn: () => Promise<void>): Promise<void> => {
  try {
    await fn();
  } catch (error) {
    if (!(error instanceof PluginError)) throw error;
    const { status, name, message, details } = error;
    ctx.status = status;
    ctx.body = { data: null, error: { status, name, message, details } };
  }
};
