import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import { Box, Button, Flex, IconButton, Typography } from '@strapi/design-system';
import { Collapse, Expand } from '@strapi/icons';
import { useIntl } from 'react-intl';
import { useTheme } from 'styled-components';

import { ActiveFrameEngine } from '../player/engine';
import { hardwareAcceleration, preferredCodec } from '../player/codec';
import type { PreviewOption } from '../utils/preview';
import { getTranslation } from '../utils/getTranslation';
import { formatBytes, formatDimensions, variantLabel } from '../utils/format';

/** The canvas of a variant whose size the processor did not report, until its manifest is read. */
const FALLBACK_SIZE = { width: 1280, height: 720 };
/**
 * The most of the window's height the fitted frame takes outside full screen: three quarters, and
 * less when the page header, the buttons above it and the slider below would not fit with it.
 */
const MAX_HEIGHT = 'max(28rem, min(75vh, 100vh - 42rem))';
const COVER: CSSProperties = {
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  objectFit: 'contain',
};

type Mode = 'fit' | 'actual';

interface Props {
  options: PreviewOption[];
  posterUrl: string | null;
}

/**
 * Scrubs through a live sequence variant with the ActiveFrame engine (spec 12.2). The canvas has
 * the pixels of the variant, so nothing is scaled before the browser shows it: "Fit" scales it to
 * the width at hand, "1:1" shows one pixel of the variant on one pixel of the screen: the whole
 * height of the frame, scrolling sideways only when the frame is wider than the page.
 */
export const ScrubPreview = ({ options, posterUrl }: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const theme = useTheme();

  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<ActiveFrameEngine | null>(null);
  const frameRef = useRef(0);
  const drawnRef = useRef(false);
  /** Where a drag in the 1:1 view started. */
  const panRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [frame, setFrame] = useState(0);
  const [total, setTotal] = useState(0);
  const [drawn, setDrawn] = useState(false);
  /** The last frame of the variant shown before, kept until the new one has drawn its own. */
  const [held, setHeld] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('actual');
  const [fullscreen, setFullscreen] = useState(false);
  /** The pixels of the canvas: those of the variant. */
  const [size, setSize] = useState(FALLBACK_SIZE);
  /** The CSS pixels of the box the frame is fitted into. */
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const [pixelRatio, setPixelRatio] = useState(() => window.devicePixelRatio || 1);
  const hasDecoder = typeof VideoDecoder !== 'undefined';

  const markDrawn = (value: boolean) => {
    drawnRef.current = value;
    setDrawn(value);
    if (value) setHeld(null);
  };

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
  const metaWidth = option?.width || FALLBACK_SIZE.width;
  const metaHeight = option?.height || FALLBACK_SIZE.height;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !manifestUrl || !hasDecoder) return;

    let stopped = false;
    // Resizing the canvas clears it: what it showed stays as a picture until the next draw.
    if (drawnRef.current) {
      try {
        setHeld(canvas.toDataURL('image/jpeg', 0.92));
      } catch {
        setHeld(null);
      }
    }
    canvas.width = metaWidth;
    canvas.height = metaHeight;
    setSize({ width: metaWidth, height: metaHeight });
    drawnRef.current = false;
    setDrawn(false);
    setFailure(null);
    setTotal(metaFrames);
    const fail = (reason: string) => {
      setHeld(null);
      setFailure(reason);
    };
    let engine: ActiveFrameEngine;
    try {
      // The local provider stores relative URLs (`/uploads/...`); the engine needs an absolute one.
      engine = new ActiveFrameEngine(new URL(manifestUrl, window.location.href).href, {
        canvas,
        hardwareAcceleration: hardwareAcceleration(),
        cacheKey: manifestUrl,
      });
    } catch (err) {
      fail((err as Error).message);
      return;
    }
    engineRef.current = engine;

    engine.loading.then(
      () => {
        if (stopped) return;
        const { manifest } = engine;
        if (manifest && (manifest.width !== canvas.width || manifest.height !== canvas.height)) {
          engine.resize(manifest.width, manifest.height);
          setSize({ width: manifest.width, height: manifest.height });
        }
        const frames = manifest?.totalFrames ?? metaFrames;
        setTotal(frames);
        // The frame stays over a change of variant, so that two variants compare at one frame.
        const current = Math.min(frameRef.current, Math.max(0, frames - 1));
        frameRef.current = current;
        setFrame(current);
        engine.setFrame(current);
        void engine.whenFrame(Math.round(current)).then(() => {
          if (!stopped && engine.frame !== null) markDrawn(true);
        });
      },
      (err: unknown) => {
        if (!stopped) fail(err instanceof Error ? err.message : String(err));
      }
    );

    return () => {
      stopped = true;
      engineRef.current = null;
      engine.destroy();
    };
  }, [manifestUrl, metaFrames, metaWidth, metaHeight, hasDecoder]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === containerRef.current);
    // Zooming the page changes the ratio and fires `resize`.
    const onResize = () => setPixelRatio(window.devicePixelRatio || 1);
    document.addEventListener('fullscreenchange', onChange);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  useEffect(() => {
    const element = stageRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setStage({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const scrub = (value: number) => {
    frameRef.current = value;
    setFrame(value);
    engineRef.current?.setFrame(value);
    // The first draw may come after the slider was moved.
    const engine = engineRef.current;
    if (engine && !drawn)
      void engine.whenFrame(value).then(() => engine.frame !== null && markDrawn(true));
  };

  const toggleFullscreen = () => {
    const element = containerRef.current;
    if (!element) return;
    if (document.fullscreenElement === element) void document.exitFullscreen();
    else void element.requestFullscreen().catch(() => undefined);
  };

  const startPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    // A press on the scrollbar scrolls by itself.
    const { left, top } = element.getBoundingClientRect();
    const onContent =
      event.clientX - left < element.clientWidth && event.clientY - top < element.clientHeight;
    if (mode !== 'actual' || event.button !== 0 || !onContent) return;
    element.setPointerCapture(event.pointerId);
    panRef.current = {
      x: event.clientX,
      y: event.clientY,
      left: element.scrollLeft,
      top: element.scrollTop,
    };
  };

  const pan = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = panRef.current;
    if (!start) return;
    event.currentTarget.scrollLeft = start.left - (event.clientX - start.x);
    event.currentTarget.scrollTop = start.top - (event.clientY - start.y);
  };

  const endPan = () => {
    panRef.current = null;
  };

  const other = option ? options.find(({ codec }) => codec !== option.codec) : undefined;
  const message = !hasDecoder
    ? t('preview.noWebCodecs')
    : failure
      ? failure === 'Decoder not supported' && option
        ? t('preview.unsupported', { codec: option.codec })
        : t('preview.failed', { reason: failure })
      : null;

  const actual = mode === 'actual';
  /** Device pixels per pixel of the variant. */
  const scale = actual
    ? 1
    : Math.min(stage.width / size.width, stage.height / size.height) * pixelRatio;
  const facts = option && [
    formatDimensions(size.width, size.height),
    option.codecString,
    ...(option.bytes === null ? [] : [formatBytes(option.bytes)]),
    ...(scale > 0 ? [t('preview.scale', { percent: Math.round(scale * 100) })] : []),
  ];

  const stageStyle: CSSProperties = {
    position: 'relative',
    ...(fullscreen
      ? { flex: '1 1 0', minHeight: 0 }
      : // 1:1 is as tall as the frame, so the page scrolls and the preview never does.
        !actual && { maxHeight: MAX_HEIGHT, aspectRatio: `${size.width} / ${size.height}` }),
    ...(actual && {
      // Full screen may be smaller than the frame in both directions.
      overflowX: 'auto',
      overflowY: fullscreen ? 'auto' : 'hidden',
      cursor: 'grab',
      touchAction: 'none',
      scrollbarColor: `${theme.colors.neutral400} ${theme.colors.neutral150}`,
    }),
  };
  const frameStyle: CSSProperties = actual
    ? {
        position: 'relative',
        // One pixel of the canvas on one pixel of the device, whatever the zoom or the display.
        width: `${size.width / pixelRatio}px`,
        height: `${size.height / pixelRatio}px`,
        margin: '0 auto',
      }
    : { position: 'absolute', inset: 0 };

  const toggle = (on: boolean) => ({
    size: 'S' as const,
    variant: on ? ('secondary' as const) : ('tertiary' as const),
    'aria-pressed': on,
  });

  return (
    <Flex
      ref={containerRef}
      direction="column"
      alignItems="stretch"
      gap={3}
      // The element that goes full screen brings its own page background.
      {...(fullscreen && { background: 'neutral100', padding: 4 })}
    >
      <Flex justifyContent="space-between" alignItems="flex-start" gap={3} wrap="wrap">
        <Flex role="group" aria-label={t('preview.variant')} gap={1} wrap="wrap">
          {options.map(({ id }) => (
            <Button key={id} {...toggle(id === selected)} onClick={() => setSelected(id)}>
              {variantLabel(id)}
            </Button>
          ))}
        </Flex>
        <Flex gap={2}>
          <Flex role="group" aria-label={t('preview.mode')} gap={1}>
            <Button
              {...toggle(!actual)}
              title={t('preview.fitHint')}
              onClick={() => setMode('fit')}
            >
              {t('preview.fit')}
            </Button>
            <Button
              {...toggle(actual)}
              title={t('preview.actualHint')}
              onClick={() => setMode('actual')}
            >
              {t('preview.actual')}
            </Button>
          </Flex>
          {document.fullscreenEnabled && (
            <IconButton
              label={t(fullscreen ? 'preview.exitFullscreen' : 'preview.fullscreen')}
              onClick={toggleFullscreen}
            >
              {fullscreen ? <Collapse /> : <Expand />}
            </IconButton>
          )}
        </Flex>
      </Flex>
      <Box
        ref={stageRef}
        background="neutral150"
        hasRadius
        overflow="hidden"
        style={stageStyle}
        onPointerDown={startPan}
        onPointerMove={pan}
        onPointerUp={endPan}
        onPointerCancel={endPan}
      >
        <div style={frameStyle}>
          <canvas
            ref={canvasRef}
            role="img"
            aria-label={t('preview.canvas')}
            style={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain' }}
          />
          {held && <img src={held} alt="" draggable={false} style={COVER} />}
          {!drawn && !held && posterUrl && (
            <img src={posterUrl} alt="" draggable={false} style={COVER} />
          )}
        </div>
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
      <Flex direction="column" alignItems="stretch" gap={1}>
        <input
          type="range"
          aria-label={t('preview.slider')}
          min={0}
          max={Math.max(0, total - 1)}
          step={1}
          value={frame}
          disabled={Boolean(message) || total < 2}
          onChange={(event) => scrub(Number(event.target.value))}
          style={{ width: '100%', accentColor: theme.colors.primary600 }}
        />
        <Flex justifyContent="space-between" gap={3} wrap="wrap">
          <Typography textColor="neutral600">
            {t('preview.frame', { frame, total: Math.max(0, total - 1) })}
          </Typography>
          {facts && <Typography textColor="neutral600">{facts.join(' · ')}</Typography>}
        </Flex>
      </Flex>
    </Flex>
  );
};
