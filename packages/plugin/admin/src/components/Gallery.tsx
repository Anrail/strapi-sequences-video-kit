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
import { EmptyDocuments } from '@strapi/icons/symbols';
import { useFetchClient, useRBAC } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { ACTION_MANAGE, ASSETS_URL, errorMessage } from '../api';
import type { AssetKind, AssetList, AssetRow } from '../api';
import { isActive } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';
import { AssetCard } from './AssetCard';
import { CreateDialog, ResumeDialog } from './CreateDialog';

const POLL_MS = 3000;
/** One request covers the gallery; it has no pages yet. */
const PAGE_SIZE = 100;
/** Statuses, and `outdated`, which is a query of its own. */
const FILTERS = ['all', 'ready', 'processing', 'failed', 'broken', 'outdated'] as const;
const PERMISSIONS = [{ action: ACTION_MANAGE, subject: null }];

type Filter = (typeof FILTERS)[number];

interface Props {
  kind: AssetKind;
}

export const Gallery = ({ kind }: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, number>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const { get } = useFetchClient();
  const { allowedActions } = useRBAC(PERMISSIONS);

  const [filter, setFilter] = useState<Filter>('all');
  const [rows, setRows] = useState<AssetRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [resuming, setResuming] = useState<AssetRow | null>(null);
  /** Raised to read the assets again. */
  const [version, setVersion] = useState(0);
  const fallback = t('gallery.error');

  /** Also after an unfinished upload, which leaves its asset behind. */
  const closeDialog = () => {
    setCreating(false);
    setResuming(null);
    setVersion((value) => value + 1);
  };

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Kept over a failed request, so that polling outlasts it.
    let polling = false;
    const query = new URLSearchParams({ kind, pageSize: String(PAGE_SIZE) });
    if (filter === 'outdated') query.set('outdated', 'true');
    else if (filter !== 'all') query.set('status', filter);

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
  }, [get, kind, filter, fallback, version]);

  return (
    <Flex direction="column" alignItems="stretch" gap={4}>
      <Flex justifyContent="space-between" gap={4}>
        <Flex gap={4}>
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
          {rows && rows.length > 0 && (
            <Typography textColor="neutral600">
              {t('gallery.count', { count: rows.length })}
            </Typography>
          )}
        </Flex>
        {allowedActions.canManage && (
          <Button startIcon={<Plus />} onClick={() => setCreating(true)}>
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
      {rows?.length === 0 &&
        (filter === 'all' ? (
          <EmptyStateLayout
            icon={<EmptyDocuments width="16rem" />}
            content={
              allowedActions.canManage
                ? `${t('gallery.empty')}. ${t('gallery.emptyHint')}`
                : t('gallery.empty')
            }
            action={
              allowedActions.canManage && (
                <Button variant="secondary" startIcon={<Plus />} onClick={() => setCreating(true)}>
                  {t('gallery.add')}
                </Button>
              )
            }
          />
        ) : (
          <EmptyStateLayout
            icon={<EmptyDocuments width="16rem" />}
            content={t('gallery.emptyFilter')}
          />
        ))}
      {rows && rows.length > 0 && (
        <Box
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(32rem, 1fr))',
            gap: '1.6rem',
          }}
        >
          {rows.map((asset) => (
            <Box
              key={asset.id}
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1fr)',
                gridTemplateRows: '1fr auto',
                gap: '0.8rem',
              }}
            >
              <AssetCard asset={asset} />
              {/* Below the card, which is a link. */}
              {allowedActions.canManage && asset.status === 'uploading' && (
                <Button variant="secondary" onClick={() => setResuming(asset)}>
                  {t('card.resume')}
                </Button>
              )}
            </Box>
          ))}
        </Box>
      )}
      {creating && <CreateDialog kind={kind} onClose={closeDialog} />}
      {resuming && <ResumeDialog asset={resuming} onClose={closeDialog} />}
    </Flex>
  );
};
