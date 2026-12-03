import { Badge, Box, Card, Flex, ProgressBar, Typography } from '@strapi/design-system';
import { Images } from '@strapi/icons';
import { useIntl } from 'react-intl';
import { Link } from 'react-router-dom';

import type { AssetRow } from '../api';
import { assetStatus } from '../utils/encodeControls';
import { formatBytes, formatDimensions, formatFps, variantLabel } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';
import { rungLabel } from '../utils/stream';
import type { StreamFacts } from '../utils/stream';
import { KindBadge } from './KindBadge';
import { ToneBadge } from './ToneBadge';

/** Outputs that have no size of their own. */
const PLAIN_OUTPUTS = ['poster', 'fallback'];

interface Props {
  asset: AssetRow;
  /** Of a stream, once it is read: its rungs and its sound. */
  stream?: StreamFacts;
}

export const AssetCard = ({ asset, stream }: Props) => {
  const { formatMessage, formatNumber } = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    formatMessage({ id: getTranslation(id) }, values);

  const { job, status } = asset;
  const badge = assetStatus(status, asset.hasMaster);
  const isStream = asset.kind === 'stream';
  // A stream is one variant: its chips are the rungs that were encoded.
  const sizes = isStream
    ? (stream?.rungs ?? []).map(rungLabel)
    : asset.variantIds.filter((id) => !PLAIN_OUTPUTS.includes(id)).map(variantLabel);
  const percent = Math.round(job?.progress?.percent ?? 0);
  const failed = status === 'failed' || status === 'broken';
  /** What is known of the master and its variants; nothing for an asset without either. */
  const decimal = (value: number) => formatNumber(value, { maximumFractionDigits: 1 });
  const facts = [
    ...(asset.width && asset.height ? [formatDimensions(asset.width, asset.height)] : []),
    ...(asset.fps ? [formatFps(asset.fps)] : []),
    ...(asset.duration ? [t('card.seconds', { seconds: decimal(asset.duration) })] : []),
    // A stream has no frame count: HLS plays by time.
    ...(asset.frames === null || isStream ? [] : [t('card.frames', { count: asset.frames })]),
    ...(stream ? [t(stream.audio ? 'card.audio.on' : 'card.audio.off')] : []),
    ...(asset.bytes > 0 ? [formatBytes(asset.bytes)] : []),
  ];

  return (
    <Link
      to={`assets/${asset.id}`}
      style={{ display: 'flex', textDecoration: 'none', color: 'inherit' }}
    >
      <Card width="100%" overflow="hidden">
        <Flex
          justifyContent="center"
          background="neutral150"
          color="neutral500"
          position="relative"
          style={{ aspectRatio: '16 / 9' }}
        >
          <Box position="absolute" top={3} left={3}>
            <KindBadge kind={asset.kind} />
          </Box>
          {(asset.posterUrlSmall ?? asset.posterUrl) ? (
            <img
              src={asset.posterUrlSmall ?? asset.posterUrl ?? undefined}
              alt=""
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          ) : (
            <Images aria-hidden width="3.2rem" height="3.2rem" />
          )}
        </Flex>
        <Box padding={4}>
          <Flex direction="column" alignItems="stretch" gap={3}>
            <Flex direction="column" alignItems="stretch" gap={1}>
              <Flex justifyContent="space-between" alignItems="flex-start" gap={2}>
                <Typography variant="delta" tag="h3" ellipsis>
                  {asset.title}
                </Typography>
                <Flex shrink={0} gap={1}>
                  {asset.outdated && <ToneBadge tone="warning">{t('card.outdated')}</ToneBadge>}
                  <ToneBadge tone={badge.tone}>{t(`status.${badge.label}`)}</ToneBadge>
                </Flex>
              </Flex>
              {facts.length > 0 && (
                <Typography variant="pi" textColor="neutral600">
                  {facts.join(' · ')}
                </Typography>
              )}
            </Flex>
            {sizes.length > 0 && (
              <Flex
                role="list"
                aria-label={t(isStream ? 'card.rungs' : 'card.variants')}
                gap={1}
                wrap="wrap"
              >
                {sizes.map((size) => (
                  <Badge key={size} role="listitem" size="S">
                    {size}
                  </Badge>
                ))}
              </Flex>
            )}
            {job && (
              <Flex direction="column" alignItems="stretch" gap={1}>
                <ProgressBar value={percent} aria-label={t('card.progress')} />
                <Typography variant="pi" textColor="neutral600">
                  {`${percent}% · ${job.progress?.stage ?? job.status}`}
                </Typography>
              </Flex>
            )}
            {failed && asset.error && (
              <Typography variant="pi" textColor="danger600" ellipsis title={asset.error}>
                {asset.error}
              </Typography>
            )}
          </Flex>
        </Box>
      </Card>
    </Link>
  );
};
