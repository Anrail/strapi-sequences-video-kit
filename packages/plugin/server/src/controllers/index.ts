import admin from './admin';
import sequence from './sequence';
import uploads from './uploads';
import worker from './worker';

const controllers: Record<string, unknown> = { admin, sequence, uploads, worker };

export default controllers;
