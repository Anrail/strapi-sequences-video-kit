import { useEffect, useState } from 'react';
import {
  Box,
  Button,
  EmptyStateLayout,
  Flex,
  Loader,
  SingleSelect,
  SingleSelectOption,
  Typography,
} from '@strapi/design-system';
import { Plus } from '@strapi/icons';
import { useFetchClient, useRBAC } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { ACTION_MANAGE, ASSETS_URL, errorMessage } from '../api';
import type { AssetKind, AssetList, AssetRow } from '../api';
import { isActive } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';
import { AssetCard } from './AssetCard';

const POLL_MS = 3000;
/** One request covers the gallery; it has no pages yet. */
const PAGE_SIZE = 100;
const FILTERS = ['all', 'ready', 'processing', 'failed', 'broken'] as const;
const PERMISSIONS = [{ action: ACTION_MANAGE, subject: null }];

type Filter = (typeof FILTERS)[number];

interface Props {
  kind: AssetKind;
  /** Opens the create dialog; the Add button is disabled without it. */
  onAdd?: () => void;
}

export const Gallery = ({ kind, onAdd }: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string) => formatMessage({ id: getTranslation(id) });
  const { get } = useFetchClient();
  const { allowedActions } = useRBAC(PERMISSIONS);

  const [filter, setFilter] = useState<Filter>('all');
  const [rows, setRows] = useState<AssetRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fallback = t('gallery.error');

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Kept over a failed request, so that polling outlasts it.
    let polling = false;
    const query = new URLSearchParams({ kind, pageSize: String(PAGE_SIZE) });
    if (filter !== 'all') query.set('status', filter);

    const load = async () => {
      try {
        const { data } = await get<{ data: AssetList }>(`${ASSETS_URL}?${query}`);
        if (stopped) return;
        setRows(data.data.results);
        setError(null);
        polling = data.data.results.some(isActive);
      } catch (err) {
        if (stopped) return;
        setError(errorMessage(err, fallback));
      }
      // The next request starts after this one has ended, so they never overlap.
      if (polling) timer = setTimeout(load, POLL_MS);
    };

    setRows(null);
    setError(null);
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [get, kind, filter, fallback]);

  return (
    <Flex direction="column" alignItems="stretch" gap={4}>
      <Flex justifyContent="space-between" gap={4}>
        <Box width="20rem">
          <SingleSelect
            aria-label={t('gallery.filter')}
            value={filter}
            onChange={(value: string | number) => setFilter(value as Filter)}
          >
            {FILTERS.map((value) => (
              <SingleSelectOption key={value} value={value}>
                {t(`filter.${value}`)}
              </SingleSelectOption>
            ))}
          </SingleSelect>
        </Box>
        {allowedActions.canManage && (
          <Button startIcon={<Plus />} onClick={onAdd} disabled={!onAdd}>
            {t('gallery.add')}
          </Button>
        )}
      </Flex>
      {error && (
        <Typography textColor="danger600" role="alert">
          {error}
        </Typography>
      )}
      {rows === null && !error && (
        <Flex justifyContent="center" padding={8}>
          <Loader>{t('gallery.loading')}</Loader>
        </Flex>
      )}
      {rows?.length === 0 && (
        <EmptyStateLayout content={t(filter === 'all' ? 'gallery.empty' : 'gallery.emptyFilter')} />
      )}
      {rows && rows.length > 0 && (
        <Box
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(24rem, 1fr))',
            gap: '1.6rem',
          }}
        >
          {rows.map((asset) => (
            <AssetCard key={asset.id} asset={asset} />
          ))}
        </Box>
      )}
    </Flex>
  );
};
