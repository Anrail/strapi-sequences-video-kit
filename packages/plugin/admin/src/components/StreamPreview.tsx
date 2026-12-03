import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Button,
  Flex,
  SingleSelect,
  SingleSelectOption,
  Typography,
} from '@strapi/design-system';
import type Hls from 'hls.js';
import { useIntl } from 'react-intl';

import { getTranslation } from '../utils/getTranslation';
import { hlsEngine, levelLabel, rungLabel } from '../utils/stream';
import type { StreamLevel, StreamSource } from '../utils/stream';

const HLS_MIME = 'application/vnd.apple.mpegurl';
/** The value of the rung select that leaves the choice to the player. */
const AUTO = -1;

interface Props {
  source: StreamSource;
  posterUrl: string | null;
  /** The pixels of the master, for the shape of the video before it loads. */
  width: number;
  height: number;
}

/**
 * Plays a stream as a site would (spec 12.2): nothing but the master playlist is loaded before the
 * first play. The video is never taller than the tallest rung and never wider than its section.
 */
export const StreamPreview = ({ source, posterUrl, width, height }: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    formatMessage({ id: getTranslation(id) }, values);

  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [small, setSmall] = useState(false);
  /** The rungs of the loaded master, ascending; empty until it is parsed, and with native HLS. */
  const [levels, setLevels] = useState<StreamLevel[]>([]);
  /** The rung the editor forces. */
  const [forced, setForced] = useState(AUTO);
  /** The rung that is playing; null before the first fragment. */
  const [current, setCurrent] = useState<number | null>(null);
  /** The height native HLS plays, which reports nothing else. */
  const [nativeHeight, setNativeHeight] = useState<number | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const engine = useMemo(
    () =>
      hlsEngine(
        typeof MediaSource !== 'undefined',
        document.createElement('video').canPlayType(HLS_MIME)
      ),
    []
  );
  const url = small && source.smallUrl ? source.smallUrl : source.hlsUrl;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    setLevels([]);
    setForced(AUTO);
    setCurrent(null);
    setNativeHeight(null);
    setFailure(null);

    if (engine === 'native') {
      const resized = () => setNativeHeight(video.videoHeight || null);
      video.addEventListener('resize', resized);
      video.src = url;
      return () => {
        video.removeEventListener('resize', resized);
        video.removeAttribute('src');
        video.load();
      };
    }

    let stopped = false;
    let hls: Hls | null = null;
    const start = () => hls?.startLoad();
    // Loaded only when a preview mounts: the library is not part of the gallery.
    void import('hls.js').then(({ default: HlsJs }) => {
      if (stopped) return;
      if (!HlsJs.isSupported()) {
        setFailure(t('stream.unsupported'));
        return;
      }
      // Only the master is fetched until the first play, as on a site.
      hls = new HlsJs({ autoStartLoad: false });
      hlsRef.current = hls;
      hls.on(HlsJs.Events.MANIFEST_PARSED, (_event, data) =>
        setLevels(data.levels.map(({ height: rung, bitrate }) => ({ height: rung, bitrate })))
      );
      hls.on(HlsJs.Events.LEVEL_SWITCHED, (_event, data) => setCurrent(data.level));
      hls.on(HlsJs.Events.ERROR, (_event, data) => {
        if (data.fatal) setFailure(t('stream.failed', { reason: data.details }));
      });
      hls.loadSource(url);
      hls.attachMedia(video);
      // Play may have been pressed while the library was loading.
      if (video.paused) video.addEventListener('play', start, { once: true });
      else start();
    });

    return () => {
      stopped = true;
      video.removeEventListener('play', start);
      hls?.destroy();
      hlsRef.current = null;
    };
    // `t` changes with every render; the messages it gives do not.
  }, [engine, url]);

  const force = (level: number) => {
    setForced(level);
    // Switches at once and drops what was buffered of the other rung.
    if (hlsRef.current) hlsRef.current.currentLevel = level;
  };

  const tallest = Math.max(
    0,
    ...(levels.length ? levels.map((level) => level.height) : source.rungs)
  );
  // Before anything says how tall the stream is, the master does.
  const shownHeight = tallest || height;
  const shownWidth = Math.round((shownHeight * width) / height);
  const playing =
    current !== null && levels[current]
      ? levelLabel(levels[current])
      : nativeHeight
        ? rungLabel(nativeHeight)
        : null;

  const toggle = (on: boolean) => ({
    size: 'S' as const,
    variant: on ? ('secondary' as const) : ('tertiary' as const),
    'aria-pressed': on,
  });

  return (
    <Flex direction="column" alignItems="stretch" gap={3}>
      <Flex justifyContent="space-between" alignItems="center" gap={3} wrap="wrap">
        <Flex role="group" aria-label={t('stream.master')} gap={1}>
          <Button
            {...toggle(!small)}
            title={t('stream.master.fullHint')}
            onClick={() => setSmall(false)}
          >
            {t('stream.master.full')}
          </Button>
          <Button
            {...toggle(small)}
            title={t('stream.master.smallHint')}
            disabled={!source.smallUrl}
            onClick={() => setSmall(true)}
          >
            {t('stream.master.small')}
          </Button>
        </Flex>
        <Box width="24rem">
          <SingleSelect
            size="S"
            aria-label={t('stream.rung')}
            value={forced}
            disabled={levels.length === 0}
            onChange={(value: string | number) => force(Number(value))}
          >
            <SingleSelectOption value={AUTO}>{t('stream.rung.auto')}</SingleSelectOption>
            {levels.map((level, index) => (
              <SingleSelectOption key={level.height} value={index}>
                {levelLabel(level)}
              </SingleSelectOption>
            ))}
          </SingleSelect>
        </Box>
      </Flex>
      <Box
        background="neutral150"
        hasRadius
        overflow="hidden"
        style={{
          width: `min(100%, ${shownWidth}px)`,
          aspectRatio: `${width} / ${height}`,
          margin: '0 auto',
        }}
      >
        <video
          ref={videoRef}
          controls
          playsInline
          poster={posterUrl ?? undefined}
          aria-label={t('stream.video')}
          style={{ display: 'block', width: '100%', height: '100%' }}
        />
      </Box>
      {failure && (
        <Typography textColor="danger600" role="alert">
          {failure}
        </Typography>
      )}
      <Flex justifyContent="space-between" gap={3} wrap="wrap">
        <Typography textColor="neutral600">
          {playing ? t('stream.playing', { rung: playing }) : t('stream.notStarted')}
        </Typography>
        {engine === 'native' && (
          <Typography textColor="neutral600">{t('stream.nativeNote')}</Typography>
        )}
      </Flex>
    </Flex>
  );
};
