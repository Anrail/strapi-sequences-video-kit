import { useEffect, useState } from 'react';
import { Box, Flex, Table, Tbody, Td, Th, Thead, Tr, Typography } from '@strapi/design-system';
import { Layouts, Page, useFetchClient, useRBAC } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { ACTION_READ, ACTION_SETTINGS, SETTINGS_URL, errorMessage } from '../api';
import type { CodecSettings, Settings } from '../api';
import { StatusCard } from '../components/StatusCard';
import { getTranslation } from '../utils/getTranslation';

// Any one of the two actions opens the page (the admin matches permissions with "some").
const PERMISSIONS = [
  { action: ACTION_READ, subject: null },
  { action: ACTION_SETTINGS, subject: null },
];

const COLUMNS = ['id', 'maxWidth', 'gop', 'h264', 'h265', 'enabled'] as const;

/** The current sequence presets, read-only in phase 1. */
const PresetSummary = () => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, number>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const { get } = useFetchClient();

  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fallback = t('presets.error');

  useEffect(() => {
    let stopped = false;
    get<{ data: Settings }>(SETTINGS_URL)
      .then(({ data }) => {
        if (!stopped) setSettings(data.data);
      })
      .catch((err: unknown) => {
        if (!stopped) setError(errorMessage(err, fallback));
      });
    return () => {
      stopped = true;
    };
  }, [get, fallback]);

  const codec = ({ enabled, crf }: CodecSettings) =>
    enabled ? t('presets.crf', { crf }) : t('presets.off');

  return (
    <Box padding={6} background="neutral0" shadow="tableShadow" hasRadius>
      <Flex direction="column" alignItems="stretch" gap={4}>
        <Typography variant="delta" tag="h2">
          {t('presets.title')}
        </Typography>
        {error && (
          <Typography textColor="danger600" role="alert">
            {error}
          </Typography>
        )}
        {settings && (
          <Table colCount={COLUMNS.length} rowCount={settings.sequencePresets.length + 1}>
            <Thead>
              <Tr>
                {COLUMNS.map((column) => (
                  <Th key={column}>
                    <Typography variant="sigma">{t(`presets.${column}`)}</Typography>
                  </Th>
                ))}
              </Tr>
            </Thead>
            <Tbody>
              {settings.sequencePresets.map((preset) => (
                <Tr key={preset.id}>
                  {[
                    preset.id,
                    preset.maxWidth,
                    preset.gop,
                    codec(preset.h264),
                    codec(preset.h265),
                    t(preset.enabled ? 'presets.yes' : 'presets.no'),
                  ].map((value, index) => (
                    <Td key={COLUMNS[index]}>
                      <Typography>{value}</Typography>
                    </Td>
                  ))}
                </Tr>
              ))}
            </Tbody>
          </Table>
        )}
      </Flex>
    </Box>
  );
};

const SettingsPage = () => {
  const { formatMessage } = useIntl();
  const title = formatMessage({ id: getTranslation('plugin.name') });
  const { allowedActions, isLoading } = useRBAC(PERMISSIONS);

  if (isLoading) return <Page.Loading />;

  return (
    <Page.Protect permissions={PERMISSIONS}>
      <Page.Title>{title}</Page.Title>
      <Layouts.Root>
        <Layouts.Header
          title={title}
          subtitle={formatMessage({ id: getTranslation('settings.subtitle') })}
        />
        <Layouts.Content>
          <Flex direction="column" alignItems="stretch" gap={4}>
            {/* Each request needs its own action. */}
            {allowedActions.canRead && <StatusCard />}
            {allowedActions.canSettings && <PresetSummary />}
          </Flex>
        </Layouts.Content>
      </Layouts.Root>
    </Page.Protect>
  );
};

export default SettingsPage;
