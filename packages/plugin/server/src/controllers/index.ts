import admin from './admin';
import sequence from './sequence';
import stream from './stream';
import uploads from './uploads';
import worker from './worker';

const controllers: Record<string, unknown> = { admin, sequence, stream, uploads, worker };

export default controllers;
