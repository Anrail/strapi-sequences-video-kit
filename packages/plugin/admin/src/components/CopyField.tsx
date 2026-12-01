import { Box, Flex, IconButton, Typography } from '@strapi/design-system';
import { Duplicate } from '@strapi/icons';
import { useNotification } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import type { AssetDetail } from '../api';
import { variantLabel } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';

interface Row {
  key: string;
  label: string;
  value: string;
}

/** What a developer pastes into a project, each with a copy button (spec 12.3). */
export const CopyField = ({ copy }: { copy: AssetDetail['copy'] }) => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const { toggleNotification } = useNotification();

  const rows: Row[] = [
    { key: 'slug', label: t('copy.slug'), value: copy.slug },
    { key: 'apiUrl', label: t('copy.apiUrl'), value: copy.apiUrl },
    ...copy.entries.map(({ id, url }) => ({
      key: `entry-${id}`,
      label: t('copy.entry', { id: variantLabel(id) }),
      value: url,
    })),
    { key: 'snippet', label: t('copy.snippet'), value: copy.snippet },
  ];

  const write = async ({ label, value }: Row) => {
    try {
      // Undefined outside a secure context, which ends up in the catch as well.
      await navigator.clipboard.writeText(value);
      toggleNotification({ type: 'success', message: t('copy.done', { name: label }) });
    } catch {
      toggleNotification({ type: 'danger', message: t('copy.error') });
    }
  };

  return (
    <Flex direction="column" alignItems="stretch" gap={3}>
      {rows.map((row) => (
        <Flex key={row.key} alignItems="flex-start" gap={3}>
          <Box width="18rem" shrink={0}>
            <Typography fontWeight="bold">{row.label}</Typography>
          </Box>
          <Box flex="1" minWidth={0} padding={2} background="neutral100" hasRadius>
            {row.key === 'snippet' ? (
              <Typography
                tag="pre"
                textColor="neutral800"
                style={{
                  fontFamily: 'monospace',
                  whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere',
                }}
              >
                {row.value}
              </Typography>
            ) : (
              <Typography textColor="neutral800" style={{ overflowWrap: 'anywhere' }}>
                {row.value}
              </Typography>
            )}
          </Box>
          <IconButton label={t('copy.button', { name: row.label })} onClick={() => void write(row)}>
            <Duplicate />
          </IconButton>
        </Flex>
      ))}
    </Flex>
  );
};
