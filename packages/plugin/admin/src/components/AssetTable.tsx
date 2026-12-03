import type { MouseEvent } from 'react';
import {
  Badge,
  Button,
  Flex,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  Typography,
} from '@strapi/design-system';
import { Images } from '@strapi/icons';
import { useIntl } from 'react-intl';
import { Link, useNavigate } from 'react-router-dom';

import type { AssetKind, AssetRow } from '../api';
import { assetStatus } from '../utils/encodeControls';
import { formatBytes, formatDimensions, formatFps, variantLabel } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';
import { rungLabel } from '../utils/stream';
import type { StreamFacts } from '../utils/stream';
import { EncodeButton } from './EncodeButton';
import { KindBadge } from './KindBadge';
import { ToneBadge } from './ToneBadge';

const COLUMNS = [
  'title',
  'status',
  'resolution',
  'fps',
  'duration',
  'frames',
  'variants',
  'weight',
];
/** A stream has no frame count, and its variants are the rungs of one ladder. */
const STREAM_COLUMNS = COLUMNS.map(
  (column) => ({ frames: 'audio', variants: 'rungs' })[column] ?? column
);
/** Both kinds in one table: each column names what either kind shows in it. */
const MIXED_COLUMNS = COLUMNS.map(
  (column) => ({ frames: 'framesAudio', variants: 'variantsRungs' })[column] ?? column
);
/** Outputs that have no size of their own. */
const PLAIN_OUTPUTS = ['poster', 'fallback'];

interface Props {
  /** Without one, the assets are of both kinds. */
  kind?: AssetKind;
  assets: AssetRow[];
  /** The rungs and the sound of each stream, by asset id, once they are read. */
  canManage: boolean;
  onResume: (asset: AssetRow) => void;
  /** Called after a start or a stop, to read the assets again. */
  onChanged: () => void;
}

/** The gallery as a table: one line per asset, for when there are many. */
export const AssetTable = ({ kind, assets, canManage, onResume, onChanged }: Props) => {
  const { formatMessage, formatNumber } = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const navigate = useNavigate();
  const decimal = (value: number) => formatNumber(value, { maximumFractionDigits: 1 });
  const columns = !kind ? MIXED_COLUMNS : kind === 'stream' ? STREAM_COLUMNS : COLUMNS;

  return (
    <Table colCount={columns.length + 2} rowCount={assets.length + 1}>
      <Thead>
        <Tr>
          <Th>
            <Typography variant="sigma">{t('asset.poster')}</Typography>
          </Th>
          {columns.map((column) => (
            <Th key={column}>
              <Typography variant="sigma">{t(`table.${column}`)}</Typography>
            </Th>
          ))}
          <Th />
        </Tr>
      </Thead>
      <Tbody>
        {assets.map((asset) => {
          const { job, status } = asset;
          const isStream = asset.kind === 'stream';
          const stream = asset.stream ?? undefined;
          const sizes = isStream
            ? (stream?.rungs ?? []).map(rungLabel)
            : asset.variantIds.filter((id) => !PLAIN_OUTPUTS.includes(id)).map(variantLabel);
          const failed = status === 'failed' || status === 'broken';
          const badge = assetStatus(status, asset.hasMaster);
          const facts = [
            formatDimensions(asset.width, asset.height),
            formatFps(asset.fps),
            asset.duration ? t('card.seconds', { seconds: decimal(asset.duration) }) : '—',
            isStream
              ? stream
                ? t(stream.audio ? 'asset.audio.yes' : 'asset.audio.no')
                : '—'
              : asset.frames === null
                ? '—'
                : formatNumber(asset.frames),
          ];

          return (
            <Tr
              key={asset.id}
              style={{ cursor: 'pointer' }}
              onClick={() => navigate(`assets/${asset.id}`)}
            >
              <Td>
                <Flex
                  justifyContent="center"
                  background="neutral150"
                  color="neutral500"
                  width="6.4rem"
                  height="3.6rem"
                  overflow="hidden"
                  hasRadius
                >
                  {(asset.posterUrlSmall ?? asset.posterUrl) ? (
                    <img
                      src={asset.posterUrlSmall ?? asset.posterUrl ?? undefined}
                      alt=""
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                  ) : (
                    <Images aria-hidden />
                  )}
                </Flex>
              </Td>
              <Td>
                <Flex direction="column" alignItems="flex-start">
                  <Link
                    to={`assets/${asset.id}`}
                    style={{ textDecoration: 'none', color: 'inherit' }}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <Typography fontWeight="bold" textColor="neutral800">
                      {asset.title}
                    </Typography>
                  </Link>
                  {!kind && <KindBadge kind={asset.kind} />}
                  {failed && asset.error && (
                    <Typography variant="pi" textColor="danger600" title={asset.error}>
                      {asset.error}
                    </Typography>
                  )}
                </Flex>
              </Td>
              <Td>
                <Flex gap={1} wrap="wrap">
                  <ToneBadge tone={badge.tone}>{t(`status.${badge.label}`)}</ToneBadge>
                  {asset.outdated && <ToneBadge tone="warning">{t('card.outdated')}</ToneBadge>}
                  {job && (
                    <Typography variant="pi" textColor="neutral600">
                      {`${Math.round(job.progress?.percent ?? 0)}% · ${job.progress?.stage ?? job.status}`}
                    </Typography>
                  )}
                </Flex>
              </Td>
              {facts.map((fact, index) => (
                <Td key={columns[index + 2]}>
                  <Typography textColor="neutral800">{fact}</Typography>
                </Td>
              ))}
              <Td>
                <Flex gap={1} wrap="wrap">
                  {sizes.map((size) => (
                    <Badge key={size} size="S">
                      {size}
                    </Badge>
                  ))}
                </Flex>
              </Td>
              <Td>
                <Typography textColor="neutral800">
                  {asset.bytes > 0 ? formatBytes(asset.bytes) : '—'}
                </Typography>
              </Td>
              <Td onClick={(event: MouseEvent) => event.stopPropagation()}>
                {canManage && status === 'uploading' && (
                  <Button variant="secondary" size="S" onClick={() => onResume(asset)}>
                    {t('card.resume')}
                  </Button>
                )}
                {canManage && <EncodeButton asset={asset} onChanged={onChanged} />}
              </Td>
            </Tr>
          );
        })}
      </Tbody>
    </Table>
  );
};
