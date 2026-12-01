import { Badge, Box, Card, Flex, ProgressBar, Typography } from '@strapi/design-system';
import { Images } from '@strapi/icons';
import { useIntl } from 'react-intl';
import { Link } from 'react-router-dom';

import type { AssetRow } from '../api';
import { formatBytes, statusTone, variantLabel } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';

const POSTER_HEIGHT = '14rem';
/** Outputs that have no size of their own. */
const PLAIN_OUTPUTS = ['poster', 'fallback'];

export const AssetCard = ({ asset }: { asset: AssetRow }) => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    formatMessage({ id: getTranslation(id) }, values);

  const { job, status } = asset;
  const sizes = asset.variantIds.filter((id) => !PLAIN_OUTPUTS.includes(id));
  const percent = Math.round(job?.progress?.percent ?? 0);
  const failed = status === 'failed' || status === 'broken';

  return (
    <Link
      to={`assets/${asset.id}`}
      style={{ display: 'flex', textDecoration: 'none', color: 'inherit' }}
    >
      <Card width="100%" overflow="hidden">
        <Flex justifyContent="center" background="neutral150" height={POSTER_HEIGHT}>
          {asset.posterUrl ? (
            <img
              src={asset.posterUrl}
              alt=""
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          ) : (
            <Images aria-hidden width="3.2rem" height="3.2rem" />
          )}
        </Flex>
        <Box padding={4}>
          <Flex direction="column" alignItems="stretch" gap={2}>
            <Typography variant="delta" tag="h3" ellipsis>
              {asset.title}
            </Typography>
            <Flex gap={2} wrap="wrap">
              <Badge variant={statusTone(status)}>{t(`status.${status}`)}</Badge>
              {asset.outdated && <Badge variant="warning">{t('card.outdated')}</Badge>}
            </Flex>
            {sizes.length > 0 && (
              <Typography variant="pi">{sizes.map(variantLabel).join(' · ')}</Typography>
            )}
            <Typography variant="pi" textColor="neutral600">
              {formatBytes(asset.bytes)}
              {asset.frames !== null && ` · ${t('card.frames', { count: asset.frames })}`}
            </Typography>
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
