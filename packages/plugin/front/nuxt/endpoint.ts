import { useRuntimeConfig } from '#imports';

/** The URL of a public endpoint of the plugin. Must run where `useRuntimeConfig` can. */
export const svkEndpoint = (kind: 'sequences' | 'streams', slug: string) => {
  const config = useRuntimeConfig().public.sequencesVideoKit as { strapiUrl?: string } | undefined;
  const strapiUrl = config?.strapiUrl?.replace(/\/+$/, '');
  if (!strapiUrl) {
    throw new Error(
      '[svk] strapiUrl is not set: add `runtimeConfig.public.sequencesVideoKit.strapiUrl` ' +
        'to nuxt.config or set NUXT_PUBLIC_SEQUENCES_VIDEO_KIT_STRAPI_URL.'
    );
  }
  return `${strapiUrl}/api/sequences-video-kit/${kind}/${encodeURIComponent(slug)}`;
};
