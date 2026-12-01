import settings from './settings';
import status from './status';
import uploads from './uploads';

const services: Record<string, unknown> = { settings, status, uploads };

export default services;
