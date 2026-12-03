import { Flex } from '@strapi/design-system';
import { Layouts, Page, useRBAC } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { ACTION_READ, ACTION_SETTINGS } from '../api';
import { ConvertPanel } from '../components/ConvertPanel';
import { SettingsForm } from '../components/SettingsForm';
import { StatusCard } from '../components/StatusCard';
import { getTranslation } from '../utils/getTranslation';

// Any one of the two actions opens the page (the admin matches permissions with "some").
const PERMISSIONS = [
  { action: ACTION_READ, subject: null },
  { action: ACTION_SETTINGS, subject: null },
];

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
            {/* The status needs its own action. */}
            {allowedActions.canRead && <StatusCard />}
            <SettingsForm canEdit={Boolean(allowedActions.canSettings)} />
            {/* The conversion routes ask for the settings action. */}
            {allowedActions.canSettings && <ConvertPanel />}
          </Flex>
        </Layouts.Content>
      </Layouts.Root>
    </Page.Protect>
  );
};

export default SettingsPage;
