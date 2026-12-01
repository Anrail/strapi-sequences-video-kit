import { asset } from './asset';
import { job } from './job';
import { uploadSession } from './upload-session';

// Explicit annotation: avoids TS2742 under pnpm.
const contentTypes: Record<string, unknown> = { asset, job, 'upload-session': uploadSession };

export default contentTypes;
