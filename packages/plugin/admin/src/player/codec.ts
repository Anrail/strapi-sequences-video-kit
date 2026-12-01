// Codec choice for the preview, ported from the frontend's ActiveFrame.ts
// (getPreferredVideoCodec, needsSoftwareH264, hardwareAcceleration).

export type PreviewCodec = 'h264' | 'h265';

const userAgentOf = (): string | undefined =>
  typeof navigator === 'undefined' ? undefined : navigator.userAgent;

/** Windows and Android decode H.264 in software and have no dependable H.265. */
export const needsSoftwareH264 = (userAgent: string | undefined = userAgentOf()): boolean =>
  userAgent !== undefined && (/Windows/i.test(userAgent) || /Android/i.test(userAgent));

/** The codecs to try, in order, each with the codec strings that prove support. */
export const codecOrder = (
  userAgent: string | undefined = userAgentOf()
): Array<[PreviewCodec, string[]]> =>
  needsSoftwareH264(userAgent)
    ? [['h264', ['avc1.640028', 'avc1.640033', 'avc1.42c033']]]
    : [
        ['h265', ['hvc1.1.6.L120.90', 'hvc1.1.6.L120.B0', 'hvc1.1.6.L123.90']],
        ['h264', ['avc1.640028', 'avc1.640033']],
      ];

export const hardwareAccelerationFor = (
  userAgent: string | undefined = userAgentOf()
): HardwareAcceleration => (needsSoftwareH264(userAgent) ? 'prefer-software' : 'prefer-hardware');

export const hardwareAcceleration = (): HardwareAcceleration => hardwareAccelerationFor();

/** Whether this browser can decode the codec string of a manifest. */
export const canDecode = async (codecString: string): Promise<boolean> => {
  if (typeof VideoDecoder === 'undefined') return false;
  try {
    return Boolean((await VideoDecoder.isConfigSupported({ codec: codecString })).supported);
  } catch {
    return false;
  }
};

let preferred: Promise<PreviewCodec | null> | undefined;

/** The codec this browser decodes best, or null without WebCodecs or a supported codec. */
export const preferredCodec = (): Promise<PreviewCodec | null> => {
  preferred ??= (async () => {
    if (typeof VideoDecoder === 'undefined') return null;
    for (const [codec, ids] of codecOrder()) {
      for (const id of ids) {
        if (await canDecode(id)) return codec;
      }
    }
    return null;
  })();
  return preferred;
};
