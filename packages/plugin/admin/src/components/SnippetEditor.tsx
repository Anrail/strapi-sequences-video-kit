import type { ChangeEvent } from 'react';
import { Box, Field, Flex, Textarea, Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import type { AssetKind } from '../api';
import { getTranslation } from '../utils/getTranslation';
import { previewSnippet } from '../utils/settingsForm';

interface Props {
  kind: AssetKind;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}

/** One snippet template and what it renders to (spec 12.3). */
export const SnippetEditor = ({ kind, value, disabled, onChange }: Props) => {
  const { formatMessage } = useIntl();
  // The braces of the hint are text, not ICU arguments.
  const t = (id: string, values?: Record<string, string>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const hint = t('snippets.hint', {
    slug: '{{slug}}',
    apiUrl: '{{apiUrl}}',
    title: '{{title}}',
  });

  return (
    <Flex direction="column" alignItems="stretch" gap={2}>
      <Field.Root name={`snippets.${kind}`} hint={hint}>
        <Field.Label>{t(`snippets.${kind}`)}</Field.Label>
        <Textarea
          value={value}
          disabled={disabled}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>) => onChange(event.target.value)}
        />
        <Field.Hint />
      </Field.Root>
      <Typography variant="pi" fontWeight="bold">
        {t('snippets.preview')}
      </Typography>
      <Box padding={2} background="neutral100" hasRadius>
        <Typography
          tag="pre"
          textColor="neutral800"
          style={{ fontFamily: 'monospace', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
        >
          {previewSnippet(kind, value)}
        </Typography>
      </Box>
    </Flex>
  );
};
