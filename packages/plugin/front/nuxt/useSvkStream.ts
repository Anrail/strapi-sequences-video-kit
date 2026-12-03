import type { AsyncData, NuxtError } from '#app';
import { useFetch } from '#imports';

import type { SvkStreamResponse } from '../types';
import { svkEndpoint } from './endpoint';

/** One self-hosted stream, by slug. */
export const useSvkStream = (
  slug: string
): AsyncData<SvkStreamResponse | undefined, NuxtError | undefined> =>
  useFetch<SvkStreamResponse>(svkEndpoint('streams', slug), { key: `svk-stream-${slug}` });
