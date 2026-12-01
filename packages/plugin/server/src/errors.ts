/** An expected failure with an HTTP status; controllers map it to the response. */
export class PluginError extends Error {
  status: number;
  details?: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.name = 'PluginError';
    this.status = status;
    this.details = details;
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new PluginError(400, message, details);

export const notFound = (message: string) => new PluginError(404, message);

export const conflict = (message: string, details?: unknown) =>
  new PluginError(409, message, details);

export const payloadTooLarge = (message: string) => new PluginError(413, message);
