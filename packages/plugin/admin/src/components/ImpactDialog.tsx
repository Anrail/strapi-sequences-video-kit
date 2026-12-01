import { useState } from 'react';
import { Box, Button, Checkbox, Dialog, Flex, Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import type { Impact } from '../api';
import { formatDuration } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';

const COUNTS = ['assets', 'toCreate', 'toReencode', 'obsolete'] as const;

interface Props {
  impact: Impact;
  saving: boolean;
  onCancel: () => void;
  onSave: () => void;
  /** Saves and queues the re-encoding; `prune` removes the obsolete variants too. */
  onApply: (prune: boolean) => void;
}

/** What saving the settings would change, and whether to apply it now (spec 11). */
export const ImpactDialog = ({ impact, saving, onCancel, onSave, onApply }: Props) => {
  const { formatMessage, formatNumber } = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const [prune, setPrune] = useState(false);

  return (
    // The dialog stays until the server has answered.
    <Dialog.Root open onOpenChange={(open: boolean) => !open && !saving && onCancel()}>
      <Dialog.Content>
        <Dialog.Header>{t('impact.title')}</Dialog.Header>
        <Dialog.Body>
          <Flex direction="column" alignItems="stretch" gap={4} width="100%">
            <Flex direction="column" alignItems="stretch" gap={1}>
              {COUNTS.map((name) => (
                <Flex key={name} justifyContent="space-between" gap={4}>
                  <Typography>{t(`impact.${name}`)}</Typography>
                  <Typography fontWeight="bold">{formatNumber(impact[name])}</Typography>
                </Flex>
              ))}
            </Flex>
            <Typography textColor="neutral600">
              {t('impact.estimate', { duration: formatDuration(impact.estimatedSeconds) })}
            </Typography>
            <Box>
              <Checkbox
                checked={prune}
                disabled={saving}
                onCheckedChange={(checked: boolean | 'indeterminate') => setPrune(checked === true)}
              >
                {t('impact.prune')}
              </Checkbox>
            </Box>
          </Flex>
        </Dialog.Body>
        <Dialog.Footer wrap="wrap">
          <Dialog.Cancel>
            <Button variant="tertiary" disabled={saving}>
              {t('dialog.cancel')}
            </Button>
          </Dialog.Cancel>
          {/* Not a `Dialog.Action`, which would close the dialog at once. */}
          <Button variant="secondary" disabled={saving} onClick={onSave}>
            {t('impact.saveOnly')}
          </Button>
          <Button loading={saving} onClick={() => onApply(prune)}>
            {t('impact.apply')}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
};
