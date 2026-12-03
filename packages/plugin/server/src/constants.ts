export const PLUGIN_ID = 'sequences-video-kit';

export const CONFIG_UID = 'plugin::sequences-video-kit';

export const ASSET_UID = 'plugin::sequences-video-kit.asset';
export const JOB_UID = 'plugin::sequences-video-kit.job';
export const UPLOAD_SESSION_UID = 'plugin::sequences-video-kit.upload-session';

/** The custom fields of D25, named after the kind of asset they take. */
export const CUSTOM_FIELD_KINDS = ['stream', 'sequence'] as const;

export const ACTION_READ = 'plugin::sequences-video-kit.read';
export const ACTION_MANAGE = 'plugin::sequences-video-kit.manage';
export const ACTION_SETTINGS = 'plugin::sequences-video-kit.settings';

/** Media Library folders. */
export const ROOT_FOLDER = 'Video Kit';
export const SEQUENCES_FOLDER = 'Sequences';
export const STREAMS_FOLDER = 'Streams';

/** Hard cap of an upload part: Cloudflare limits the body of a proxied request. */
export const MAX_PART_BYTES = 95 * 1024 * 1024;
export const MIN_PART_BYTES = 1024 * 1024;
