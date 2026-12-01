import assets from './assets';
import publisher from './publisher';
import runner from './runner';
import settings from './settings';
import status from './status';
import uploads from './uploads';

const services: Record<string, unknown> = { assets, publisher, runner, settings, status, uploads };

export default services;
