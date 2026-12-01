import { useState } from 'react';
import type { ReactElement } from 'react';
import { Button, Dialog, Flex, Tooltip, Typography } from '@strapi/design-system';
import { useFetchClient, useNotification } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { assetEncodeUrl, errorMessage } from '../api';
import type { AssetDetail, EncodeMode } from '../api';
import { isJobActive } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';

interface Props {
  asset: AssetDetail;
  /** Called after an action, to read the asset again. */
  onChanged: () => void;
}

/** The re-encode actions of one asset and the removal of its obsolete variants (spec 11). */
export const EncodeActions = ({ asset, onChanged }: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const { post } = useFetchClient();
  const { toggleNotification } = useNotification();
  /** The mode whose request is running. */
  const [pending, setPending] = useState<EncodeMode | null>(null);
  const [confirming, setConfirming] = useState(false);

  const { diff, noMaster } = asset;
  const busy = asset.jobs.some((job) => isJobActive(job.status));
  /** Why no action is possible at all. */
  const reason = noMaster ? t('asset.noMaster') : busy ? t('encode.busy') : null;
  const disabled = reason !== null || pending !== null;
  const outdated = diff.missing.length > 0 || diff.stale.length > 0;

  const run = async (mode: EncodeMode) => {
    setPending(mode);
    try {
      await post(assetEncodeUrl(asset.id), { mode });
      const done = mode === 'prune' ? 'encode.removed' : 'encode.queued';
      toggleNotification({ type: 'success', message: t(done) });
    } catch (err) {
      toggleNotification({ type: 'danger', message: errorMessage(err, t('encode.error')) });
    }
    setPending(null);
    setConfirming(false);
    // After a failure too: the asset may have changed meanwhile.
    onChanged();
  };

  /** A disabled button gets no events, so the tooltip needs an element around it. */
  const explained = (button: ReactElement) =>
    reason ? (
      <Tooltip label={reason}>
        <span tabIndex={0}>{button}</span>
      </Tooltip>
    ) : (
      button
    );

  return (
    <Flex gap={2} wrap="wrap">
      {explained(
        <Button
          loading={pending === 'update'}
          disabled={disabled || !outdated}
          onClick={() => void run('update')}
        >
          {t('encode.update')}
        </Button>
      )}
      {explained(
        <Button
          variant="secondary"
          loading={pending === 'all'}
          disabled={disabled}
          onClick={() => void run('all')}
        >
          {t('encode.all')}
        </Button>
      )}
      {explained(
        <Button
          variant="danger-light"
          disabled={disabled || diff.obsolete.length === 0}
          onClick={() => setConfirming(true)}
        >
          {t('encode.prune')}
        </Button>
      )}
      {/* The dialog stays until the server has answered. */}
      <Dialog.Root
        open={confirming}
        onOpenChange={(open: boolean) => pending === null && setConfirming(open)}
      >
        <Dialog.Content>
          <Dialog.Header>{t('prune.title')}</Dialog.Header>
          <Dialog.Body>
            <Typography>{t('prune.body', { variants: diff.obsolete.join(', ') })}</Typography>
          </Dialog.Body>
          <Dialog.Footer>
            <Dialog.Cancel>
              <Button variant="tertiary" fullWidth disabled={pending !== null}>
                {t('dialog.cancel')}
              </Button>
            </Dialog.Cancel>
            {/* Not a `Dialog.Action`, which would close the dialog at once. */}
            <Button
              variant="danger"
              fullWidth
              loading={pending === 'prune'}
              onClick={() => void run('prune')}
            >
              {t('encode.prune')}
            </Button>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Root>
    </Flex>
  );
};
