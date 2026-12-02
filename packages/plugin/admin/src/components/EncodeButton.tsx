import { useState } from 'react';
import { Button } from '@strapi/design-system';
import { Play, Stop } from '@strapi/icons';
import { useFetchClient, useNotification } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { assetEncodeUrl, errorMessage, jobCancelUrl } from '../api';
import type { AssetRow } from '../api';
import { galleryControls } from '../utils/encodeControls';
import { getTranslation } from '../utils/getTranslation';

interface Props {
  asset: AssetRow;
  fullWidth?: boolean;
  /** Called after an action, to read the assets again. */
  onChanged: () => void;
}

/** The compact Start or Stop of a card or a table row; nothing when neither applies. */
export const EncodeButton = ({ asset, fullWidth, onChanged }: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string) => formatMessage({ id: getTranslation(id) });
  const { post } = useFetchClient();
  const { toggleNotification } = useNotification();
  const [pending, setPending] = useState(false);
  const { start, stopJobId } = galleryControls(asset);

  const act = async (url: string, body: object, done: string) => {
    setPending(true);
    try {
      await post(url, body);
      toggleNotification({ type: 'success', message: t(done) });
    } catch (err) {
      toggleNotification({ type: 'danger', message: errorMessage(err, t('encode.error')) });
    }
    setPending(false);
    // After a failure too: the asset may have changed meanwhile.
    onChanged();
  };

  if (stopJobId !== null) {
    return (
      <Button
        variant="danger-light"
        size="S"
        startIcon={<Stop />}
        fullWidth={fullWidth}
        loading={pending}
        onClick={() => void act(jobCancelUrl(stopJobId), {}, 'encode.stopped')}
      >
        {t('encode.stop')}
      </Button>
    );
  }
  if (!start) return null;
  return (
    <Button
      variant="secondary"
      size="S"
      startIcon={<Play />}
      fullWidth={fullWidth}
      loading={pending}
      onClick={() => void act(assetEncodeUrl(asset.id), { mode: 'update' }, 'encode.queued')}
    >
      {t('encode.start')}
    </Button>
  );
};
