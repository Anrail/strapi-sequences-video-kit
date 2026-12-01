import assets from './assets';
import runner from './runner';
import settings from './settings';
import status from './status';
import uploads from './uploads';

const services: Record<string, unknown> = { assets, runner, settings, status, uploads };

export default services;
