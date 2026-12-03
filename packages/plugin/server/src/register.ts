import type { Core } from '@strapi/strapi';

import { CUSTOM_FIELD_KINDS, PLUGIN_ID } from './constants';

/**
 * The custom fields "Video stream" and "Image sequence" (D25): a plain string that holds the slug
 * of an asset, named after the asset's kind.
 */
const register = ({ strapi }: { strapi: Core.Strapi }) => {
  strapi.customFields.register(
    CUSTOM_FIELD_KINDS.map((name) => ({ name, plugin: PLUGIN_ID, type: 'string' }))
  );
};

export default register;
