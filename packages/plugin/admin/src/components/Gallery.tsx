import { useEffect, useState } from 'react';
import { Box, Button, EmptyStateLayout, Flex, Loader, Typography } from '@strapi/design-system';
import { EmptyDocuments } from '@strapi/icons/symbols';
import { useFetchClient } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { ASSETS_URL, errorMessage } from '../api';
import type { AssetKind, AssetList, AssetRow } from '../api';
import { isActive } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';
import { AddButton } from './AddButton';
import { AssetCard } from './AssetCard';
import { AssetTable } from './AssetTable';
import { CreateDialog, ResumeDialog } from './CreateDialog';
import { EncodeButton } from './EncodeButton';

const POLL_MS = 3000;
/** One request covers the gallery; it has no pages yet. */
const PAGE_SIZE = 100;
/** Statuses, and `outdated`, which is a query of its own. */
export const FILTERS = ['all', 'ready', 'processing', 'failed', 'broken', 'outdated'] as const;

export type Filter = (typeof FILTERS)[number];
export type View = 'grid' | 'list';

interface Props {
  /** Without one, assets of every kind. */
  kind?: AssetKind;
  filter: Filter;
  view: View;
  canManage: boolean;
  /** The kind of new asset the page asked for, if any. */
  adding: AssetKind | null;
  onAdd: (kind: AssetKind) => void;
  onAddEnd: () => void;
  /** Told how many assets are shown; null while they are read. */
  onCount: (count: number | null) => void;
}

/** The assets of one kind or of all, as cards or as a table, with the dialogs that add to them. */
export const Gallery = ({
  kind,
  filter,
  view,
  canManage,
  adding,
  onAdd,
  onAddEnd,
  onCount,
}: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string) => formatMessage({ id: getTranslation(id) });
  const { get } = useFetchClient();

  const [rows, setRows] = useState<AssetRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resuming, setResuming] = useState<AssetRow | null>(null);
  /** Raised to read the assets again. */
  const [version, setVersion] = useState(0);
  const fallback = t('gallery.error');

  const reload = () => setVersion((value) => value + 1);

  /** Also after an unfinished upload, which leaves its asset behind. */
  const closeDialog = () => {
    onAddEnd();
    setResuming(null);
    reload();
  };

  // Another list is coming; a reload of the same one keeps what is shown meanwhile.
  useEffect(() => {
    setRows(null);
    setError(null);
  }, [kind, filter]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Kept over a failed request, so that polling outlasts it.
    let polling = false;
    const query = new URLSearchParams({ pageSize: String(PAGE_SIZE) });
    if (kind) query.set('kind', kind);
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

    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [get, kind, filter, fallback, version]);

  const count = rows?.length ?? null;
  useEffect(() => onCount(count), [onCount, count]);

  return (
    <Flex direction="column" alignItems="stretch" gap={4}>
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
              canManage
                ? `${t('gallery.empty')}. ${t(`gallery.emptyHint.${kind ?? 'all'}`)}`
                : t('gallery.empty')
            }
            action={
              canManage && (
                <AddButton kind={kind} variant="secondary" onAdd={onAdd} />
              )
            }
          />
        ) : (
          <EmptyStateLayout
            icon={<EmptyDocuments width="16rem" />}
            content={t('gallery.emptyFilter')}
          />
        ))}
      {rows && rows.length > 0 && view === 'list' && (
        <AssetTable
          kind={kind}
          assets={rows}
          canManage={canManage}
          onResume={setResuming}
          onChanged={reload}
        />
      )}
      {rows && rows.length > 0 && view === 'grid' && (
        <Box
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(30rem, 1fr))',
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
              <AssetCard asset={asset} stream={asset.stream ?? undefined} />
              {/* Below the card, which is a link. */}
              {canManage && asset.status === 'uploading' && (
                <Button variant="secondary" onClick={() => setResuming(asset)}>
                  {t('card.resume')}
                </Button>
              )}
              {canManage && <EncodeButton asset={asset} fullWidth onChanged={reload} />}
            </Box>
          ))}
        </Box>
      )}
      {adding && <CreateDialog kind={adding} onClose={closeDialog} />}
      {resuming && <ResumeDialog asset={resuming} onClose={closeDialog} />}
    </Flex>
  );
};
