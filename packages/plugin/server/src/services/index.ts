import assets from './assets';
import cleanup from './cleanup';
import publisher from './publisher';
import runner from './runner';
import settings from './settings';
import status from './status';
import uploads from './uploads';

const services: Record<string, unknown> = {
  assets,
  cleanup,
  publisher,
  runner,
  settings,
  status,
  uploads,
};

export default services;
