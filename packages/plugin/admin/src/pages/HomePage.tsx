import { Box, EmptyStateLayout, Tabs } from '@strapi/design-system';
import { Layouts, Page } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { Gallery } from '../components/Gallery';
import { getTranslation } from '../utils/getTranslation';

const HomePage = () => {
  const { formatMessage } = useIntl();
  const t = (id: string) => formatMessage({ id: getTranslation(id) });

  return (
    <>
      <Page.Title>{t('plugin.name')}</Page.Title>
      <Layouts.Root>
        <Layouts.Header title={t('plugin.name')} />
        <Layouts.Content>
          <Tabs.Root defaultValue="sequences">
            <Tabs.List aria-label={t('home.tabs')}>
              <Tabs.Trigger value="sequences">{t('home.sequences')}</Tabs.Trigger>
              <Tabs.Trigger value="streaming">{t('home.streaming')}</Tabs.Trigger>
            </Tabs.List>
            <Tabs.Content value="sequences">
              <Box paddingTop={4}>
                <Gallery kind="sequence" />
              </Box>
            </Tabs.Content>
            <Tabs.Content value="streaming">
              <Box paddingTop={4}>
                <EmptyStateLayout content={t('home.streaming.later')} />
              </Box>
            </Tabs.Content>
          </Tabs.Root>
        </Layouts.Content>
      </Layouts.Root>
    </>
  );
};

export default HomePage;
