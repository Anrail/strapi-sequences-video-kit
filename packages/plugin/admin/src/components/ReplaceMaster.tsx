import { useState } from 'react';
import { Button, Flex, Typography } from '@strapi/design-system';
import { Upload } from '@strapi/icons';
import { useIntl } from 'react-intl';

import { getTranslation } from '../utils/getTranslation';
import { UploadModal } from './CreateDialog';
import { UploadField } from './UploadField';

interface Props {
  assetId: number;
  title: string;
  /** A job is active: the variants are being written. */
  disabled: boolean;
  onChanged: () => void;
}

/** Replaces the master of an asset by a new upload (spec 12.2); every variant is encoded again. */
export const ReplaceMaster = ({ assetId, title, disabled, onChanged }: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const [open, setOpen] = useState(false);
  const [uploading, setUploading] = useState(false);

  const close = () => {
    setOpen(false);
    onChanged();
  };

  return (
    <>
      <Button
        variant="secondary"
        startIcon={<Upload />}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {t('replace.button')}
      </Button>
      {open && (
        <UploadModal title={t('replace.title', { title })} uploading={uploading} onClose={close}>
          <Flex direction="column" alignItems="stretch" gap={4}>
            <Typography>{t('replace.note')}</Typography>
            <UploadField assetId={assetId} onBusyChange={setUploading} onDone={close} />
          </Flex>
        </UploadModal>
      )}
    </>
  );
};
