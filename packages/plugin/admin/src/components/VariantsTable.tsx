import { Flex, Table, Tbody, Td, Th, Thead, Tr, Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import type { Variant, VariantDiff } from '../api';
import { DATE_TIME, formatBytes, formatDimensions, variantRows } from '../utils/format';
import type { VariantMark } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';
import { ToneBadge } from './ToneBadge';

const COLUMNS = [
  'id',
  'size',
  'codec',
  'weight',
  'files',
  'revision',
  'processor',
  'ffmpeg',
  'marks',
] as const;

const MARK_TONES: Record<VariantMark, 'warning' | 'danger' | 'neutral'> = {
  stale: 'warning',
  missing: 'danger',
  obsolete: 'neutral',
};

interface Props {
  variants: Variant[];
  diff: VariantDiff;
}

/** Live and retired variants, and the outputs that are still missing (spec 11 and 12.2). */
export const VariantsTable = ({ variants, diff }: Props) => {
  const { formatMessage, formatDate } = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const rows = variantRows(variants, diff);
  const reason = (changed: string[]) =>
    changed
      .map((key) =>
        key === 'unknown' ? t('variants.changedUnknown') : t('variants.changed', { key })
      )
      .join(', ');

  if (rows.length === 0) {
    return <Typography textColor="neutral600">{t('variants.empty')}</Typography>;
  }

  return (
    <Table colCount={COLUMNS.length} rowCount={rows.length + 1}>
      <Thead>
        <Tr>
          {COLUMNS.map((column) => (
            <Th key={column}>
              <Typography variant="sigma">{t(`variants.${column}`)}</Typography>
            </Th>
          ))}
        </Tr>
      </Thead>
      <Tbody>
        {rows.map(({ key, outputId, variant, marks, changed }) => {
          const { meta, bytes, fileIds, rev, processor, ffmpeg, retiredAt } = variant ?? {};
          const color = retiredAt ? 'neutral500' : 'neutral800';
          const cells = [
            outputId,
            formatDimensions(meta?.width, meta?.height),
            typeof meta?.codec === 'string' ? meta.codec : '—',
            bytes === undefined ? '—' : formatBytes(bytes),
            fileIds?.length ?? '—',
            rev ?? '—',
            processor ?? '—',
            ffmpeg ?? '—',
          ];

          return (
            <Tr key={key}>
              {cells.map((cell, index) => (
                <Td key={COLUMNS[index]}>
                  <Typography textColor={color}>{cell}</Typography>
                </Td>
              ))}
              <Td>
                <Flex gap={2}>
                  {marks.map((mark) => (
                    <ToneBadge key={mark} tone={MARK_TONES[mark]}>
                      {t(`variants.mark.${mark}`)}
                    </ToneBadge>
                  ))}
                  {changed && <Typography textColor={color}>{reason(changed)}</Typography>}
                  {retiredAt && (
                    <Typography textColor={color}>
                      {t('variants.retired', { date: formatDate(retiredAt, DATE_TIME) })}
                    </Typography>
                  )}
                </Flex>
              </Td>
            </Tr>
          );
        })}
      </Tbody>
    </Table>
  );
};
