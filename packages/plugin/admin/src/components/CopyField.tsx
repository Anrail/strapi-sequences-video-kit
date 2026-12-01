import { Box, Flex, Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import type { AssetDetail } from '../api';
import { variantLabel } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';
import { CodeBox } from './CodeBox';

/** What a developer pastes into a project, each with a copy button (spec 12.3). */
export const CopyField = ({ copy }: { copy: AssetDetail['copy'] }) => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    formatMessage({ id: getTranslation(id) }, values);

  const rows = [
    { key: 'slug', label: t('copy.slug'), value: copy.slug },
    { key: 'apiUrl', label: t('copy.apiUrl'), value: copy.apiUrl },
    ...copy.entries.map(({ id, url }) => ({
      key: `entry-${id}`,
      label: t('copy.entry', { id: variantLabel(id) }),
      value: url,
    })),
    { key: 'snippet', label: t('copy.snippet'), value: copy.snippet },
  ];

  return (
    <Box
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(40rem, 100%), 1fr))',
        gap: '1.2rem 1.6rem',
      }}
    >
      {rows.map((row) => (
        <Flex
          key={row.key}
          direction="column"
          alignItems="stretch"
          gap={1}
          // The snippet may be long: it gets the whole row.
          style={row.key === 'snippet' ? { gridColumn: '1 / -1' } : undefined}
        >
          <Typography variant="sigma" textColor="neutral600">
            {row.label}
          </Typography>
          <CodeBox name={row.label} value={row.value} code={row.key === 'snippet'} />
        </Flex>
      ))}
    </Box>
  );
};
