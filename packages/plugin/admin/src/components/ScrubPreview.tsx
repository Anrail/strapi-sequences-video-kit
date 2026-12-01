import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Button,
  Flex,
  SingleSelect,
  SingleSelectOption,
  Typography,
} from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { ActiveFrameEngine } from '../player/engine';
import { hardwareAcceleration, preferredCodec } from '../player/codec';
import type { PreviewOption } from '../utils/preview';
import { getTranslation } from '../utils/getTranslation';
import { variantLabel } from '../utils/format';

const CANVAS_WIDTH = 1280;
const CANVAS_HEIGHT = 720;

interface Props {
  options: PreviewOption[];
  posterUrl: string | null;
}

/** Scrubs through a live sequence variant with the ActiveFrame engine (spec 12.2). */
export const ScrubPreview = ({ options, posterUrl }: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    formatMessage({ id: getTranslation(id) }, values);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<ActiveFrameEngine | null>(null);
  const frameRef = useRef(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [frame, setFrame] = useState(0);
  const [total, setTotal] = useState(0);
  const [drawn, setDrawn] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const hasDecoder = typeof VideoDecoder !== 'undefined';

  // The first variant of the codec this browser prefers, else the first one.
  useEffect(() => {
    if (selected && options.some(({ id }) => id === selected)) return;
    let stopped = false;
    void preferredCodec().then((codec) => {
      if (stopped) return;
      setSelected((options.find((option) => option.codec === codec) ?? options[0])?.id ?? null);
    });
    return () => {
      stopped = true;
    };
  }, [options, selected]);

  const option = useMemo(
    () => options.find(({ id }) => id === selected) ?? null,
    [options, selected]
  );
  const manifestUrl = option?.manifestUrl;
  const metaFrames = option?.totalFrames ?? 0;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !manifestUrl || !hasDecoder) return;

    let stopped = false;
    setDrawn(false);
    setFailure(null);
    setTotal(metaFrames);
    let engine: ActiveFrameEngine;
    try {
      // The local provider stores relative URLs (`/uploads/...`); the engine needs an absolute one.
      engine = new ActiveFrameEngine(new URL(manifestUrl, window.location.href).href, {
        canvas,
        hardwareAcceleration: hardwareAcceleration(),
        cacheKey: manifestUrl,
      });
    } catch (err) {
      setFailure((err as Error).message);
      return;
    }
    engineRef.current = engine;

    engine.loading.then(
      () => {
        if (stopped) return;
        setTotal(engine.manifest?.totalFrames ?? metaFrames);
        engine.setFrame(frameRef.current);
        void engine.whenFrame(Math.round(frameRef.current)).then(() => {
          if (!stopped && engine.frame !== null) setDrawn(true);
        });
      },
      (err: unknown) => {
        if (!stopped) setFailure(err instanceof Error ? err.message : String(err));
      }
    );

    return () => {
      stopped = true;
      engineRef.current = null;
      engine.destroy();
    };
  }, [manifestUrl, metaFrames, hasDecoder]);

  const scrub = (value: number) => {
    frameRef.current = value;
    setFrame(value);
    engineRef.current?.setFrame(value);
    // The first draw may come after the slider was moved.
    const engine = engineRef.current;
    if (engine && !drawn)
      void engine.whenFrame(value).then(() => engine.frame !== null && setDrawn(true));
  };

  const other = option ? options.find(({ codec }) => codec !== option.codec) : undefined;
  const message = !hasDecoder
    ? t('preview.noWebCodecs')
    : failure
      ? failure === 'Decoder not supported' && option
        ? t('preview.unsupported', { codec: option.codec })
        : t('preview.failed', { reason: failure })
      : null;

  return (
    <Flex direction="column" alignItems="stretch" gap={4}>
      {options.length > 1 && (
        <Box width="24rem">
          <SingleSelect
            aria-label={t('preview.variant')}
            value={selected ?? undefined}
            onChange={(value: string | number) => {
              frameRef.current = 0;
              setFrame(0);
              setSelected(String(value));
            }}
          >
            {options.map(({ id }) => (
              <SingleSelectOption key={id} value={id}>
                {variantLabel(id)}
              </SingleSelectOption>
            ))}
          </SingleSelect>
        </Box>
      )}
      <Box
        position="relative"
        background="neutral150"
        hasRadius
        overflow="hidden"
        style={{ aspectRatio: '16 / 9', maxWidth: '64rem', width: '100%' }}
      >
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={t('preview.canvas')}
          width={CANVAS_WIDTH}
          height={CANVAS_HEIGHT}
          style={{ width: '100%', height: '100%', display: 'block' }}
        />
        {!drawn && posterUrl && (
          <img
            src={posterUrl}
            alt=""
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
            }}
          />
        )}
      </Box>
      {message && (
        <Flex gap={3} alignItems="center" wrap="wrap">
          <Typography textColor="danger600" role="alert">
            {message}
          </Typography>
          {other && hasDecoder && (
            <Button variant="secondary" size="S" onClick={() => setSelected(other.id)}>
              {t('preview.tryOther', { codec: other.codec })}
            </Button>
          )}
        </Flex>
      )}
      <Flex direction="column" alignItems="stretch" gap={2} style={{ maxWidth: '64rem' }}>
        <input
          type="range"
          aria-label={t('preview.slider')}
          min={0}
          max={Math.max(0, total - 1)}
          step={1}
          value={frame}
          disabled={Boolean(message) || total < 2}
          onChange={(event) => scrub(Number(event.target.value))}
          style={{ width: '100%' }}
        />
        <Typography textColor="neutral600">
          {t('preview.frame', { frame, total: Math.max(0, total - 1) })}
        </Typography>
      </Flex>
    </Flex>
  );
};
