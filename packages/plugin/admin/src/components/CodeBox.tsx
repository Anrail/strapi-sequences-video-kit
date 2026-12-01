import { Box, Flex, IconButton, Typography } from '@strapi/design-system';
import { Duplicate } from '@strapi/icons';
import { useNotification } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { getTranslation } from '../utils/getTranslation';

interface Props {
  /** What the copy button and its notification call the value. */
  name: string;
  value: string;
  /** Monospace; off for a plain value such as a slug. */
  code?: boolean;
}

/** A value to paste somewhere else, with its copy button. */
export const CodeBox = ({ name, value, code = true }: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const { toggleNotification } = useNotification();

  const write = async () => {
    try {
      // Undefined outside a secure context, which ends up in the catch as well.
      await navigator.clipboard.writeText(value);
      toggleNotification({ type: 'success', message: t('copy.done', { name }) });
    } catch {
      toggleNotification({ type: 'danger', message: t('copy.error') });
    }
  };

  return (
    <Flex alignItems="flex-start" gap={2}>
      <Box
        flex="1"
        minWidth={0}
        paddingTop={2}
        paddingBottom={2}
        paddingLeft={3}
        paddingRight={3}
        background="neutral100"
        borderColor="neutral200"
        hasRadius
      >
        <Typography
          tag={code ? 'pre' : 'span'}
          textColor="neutral800"
          style={{
            display: 'block',
            margin: 0,
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            ...(code && { fontFamily: 'monospace' }),
          }}
        >
          {value}
        </Typography>
      </Box>
      <IconButton label={t('copy.button', { name })} onClick={() => void write()}>
        <Duplicate />
      </IconButton>
    </Flex>
  );
};
