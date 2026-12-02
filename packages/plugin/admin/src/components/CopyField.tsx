import { Box, Flex, Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import type { AssetDetail } from '../api';
import { variantLabel } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';
import { CodeBox } from './CodeBox';

const Row = ({ label, value, code }: { label: string; value: string; code?: boolean }) => (
  <Flex direction="column" alignItems="stretch" gap={1}>
    <Typography variant="sigma" textColor="neutral600">
      {label}
    </Typography>
    <CodeBox name={label} value={value} code={code ?? false} />
  </Flex>
);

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
  ];

  return (
    <Flex direction="column" alignItems="stretch" gap={3}>
      <Box
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(40rem, 100%), 1fr))',
          gap: '1.2rem 1.6rem',
        }}
      >
        {rows.map(({ key, label, value }) => (
          <Row key={key} label={label} value={value} />
        ))}
      </Box>
      {/* The snippet may be long: it gets a row of its own. */}
      <Row label={t('copy.snippet')} value={copy.snippet} code />
    </Flex>
  );
};
