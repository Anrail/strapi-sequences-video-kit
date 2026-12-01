import { Page } from '@strapi/strapi/admin';
import { Route, Routes } from 'react-router-dom';

import { ACTION_READ } from '../api';
import AssetPage from './AssetPage';
import HomePage from './HomePage';

const PERMISSIONS = [{ action: ACTION_READ, subject: null }];

const App = () => (
  <Page.Protect permissions={PERMISSIONS}>
    <Routes>
      <Route index element={<HomePage />} />
      <Route path="assets/:id" element={<AssetPage />} />
    </Routes>
  </Page.Protect>
);

export default App;
