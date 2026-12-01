import { Layouts, Page } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';
import { Route, Routes } from 'react-router-dom';

import { ACTION_READ } from '../api';
import { getTranslation } from '../utils/getTranslation';
import HomePage from './HomePage';

const PERMISSIONS = [{ action: ACTION_READ, subject: null }];

/** Stands in for the detail view of Task 1.17. */
const AssetPlaceholder = () => {
  const { formatMessage } = useIntl();
  const title = formatMessage({ id: getTranslation('asset.title') });

  return (
    <>
      <Page.Title>{title}</Page.Title>
      <Layouts.Root>
        <Layouts.Header
          title={title}
          subtitle={formatMessage({ id: getTranslation('asset.later') })}
        />
      </Layouts.Root>
    </>
  );
};

const App = () => (
  <Page.Protect permissions={PERMISSIONS}>
    <Routes>
      <Route index element={<HomePage />} />
      <Route path="assets/:id" element={<AssetPlaceholder />} />
    </Routes>
  </Page.Protect>
);

export default App;
