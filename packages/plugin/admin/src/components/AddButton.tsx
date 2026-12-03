import { Button, MenuItem, SimpleMenu } from '@strapi/design-system';
import { Plus } from '@strapi/icons';
import { useIntl } from 'react-intl';

import type { AssetKind } from '../api';
import { getTranslation } from '../utils/getTranslation';

const KINDS: AssetKind[] = ['sequence', 'stream'];

interface Props {
  /** The kind to add; without one the button asks for it. */
  kind?: AssetKind;
  variant?: 'default' | 'secondary';
  onAdd: (kind: AssetKind) => void;
}

/** "Add": a plain button on a tab of one kind, a menu of both kinds on the "All" tab. */
export const AddButton = ({ kind, variant = 'default', onAdd }: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string) => formatMessage({ id: getTranslation(id) });

  if (kind)
    return (
      <Button variant={variant} startIcon={<Plus />} onClick={() => onAdd(kind)}>
        {t('gallery.add')}
      </Button>
    );
  return (
    <SimpleMenu variant={variant} startIcon={<Plus />} label={t('gallery.add')}>
      {KINDS.map((value) => (
        <MenuItem key={value} onSelect={() => onAdd(value)}>
          {t(`create.title.${value}`)}
        </MenuItem>
      ))}
    </SimpleMenu>
  );
};
