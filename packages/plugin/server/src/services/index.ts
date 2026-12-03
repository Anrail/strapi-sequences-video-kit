import assets from './assets';
import cleanup from './cleanup';
import conversion from './conversion';
import publisher from './publisher';
import runner from './runner';
import settings from './settings';
import status from './status';
import uploads from './uploads';
import worker from './worker';

const services: Record<string, unknown> = {
  assets,
  cleanup,
  conversion,
  publisher,
  runner,
  settings,
  status,
  uploads,
  worker,
};

export default services;
