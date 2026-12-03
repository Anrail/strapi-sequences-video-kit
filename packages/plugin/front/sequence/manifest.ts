import type { SvkSequenceManifest } from '../types';

export const loadManifest = async (url: string, signal?: AbortSignal) => {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`Manifest request failed: ${response.status}`);
  return (await response.json()) as SvkSequenceManifest;
};

const fromBase64 = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

/** The `VideoDecoder` configuration a manifest describes, without any browser preference. */
export const decoderConfig = (manifest: SvkSequenceManifest): VideoDecoderConfig => ({
  codec: manifest.codec,
  codedWidth: manifest.width,
  codedHeight: manifest.height,
  colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false },
  description: fromBase64(manifest.description),
});
