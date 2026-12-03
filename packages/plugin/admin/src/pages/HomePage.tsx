import { useCallback, useState } from 'react';
import {
  Flex,
  IconButton,
  SingleSelect,
  SingleSelectOption,
  Tabs,
} from '@strapi/design-system';
import { GridFour, List } from '@strapi/icons';
import { Layouts, Page, useRBAC } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { ACTION_MANAGE } from '../api';
import type { AssetKind } from '../api';
import { AddButton } from '../components/AddButton';
import { FILTERS, Gallery } from '../components/Gallery';
import type { Filter, View } from '../components/Gallery';
import { getTranslation } from '../utils/getTranslation';

const PERMISSIONS = [{ action: ACTION_MANAGE, subject: null }];
const TABS = ['all', 'sequences', 'streaming'] as const;
const KINDS: Record<Tab, AssetKind | undefined> = {
  all: undefined,
  sequences: 'sequence',
  streaming: 'stream',
};
/** Where the browser keeps the chosen view. */
const VIEW_KEY = 'sequences-video-kit.view';

type Tab = (typeof TABS)[number];

const storedView = (): View => {
  try {
    return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
};

/** The list page of the plugin: its assets by kind, as cards or as a table. */
const HomePage = () => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, number>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const { allowedActions } = useRBAC(PERMISSIONS);
  const canManage = Boolean(allowedActions.canManage);

  const [tab, setTab] = useState<Tab>('all');
  const [filter, setFilter] = useState<Filter>('all');
  const [view, setView] = useState<View>(storedView);
  const [adding, setAdding] = useState<AssetKind | null>(null);
  /** The assets the gallery last showed; null until it has first read them. */
  const [count, setCount] = useState<number | null>(null);
  // A tab or filter change reads the assets again: the last count stays meanwhile.
  const showCount = useCallback((next: number | null) => {
    if (next !== null) setCount(next);
  }, []);

  const changeView = (next: View) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // The choice then lasts as long as the page.
    }
  };

  // Always a line, so that the page does not move down once the count is known.
  const subtitle = count === null ? ' ' : t('gallery.count', { count });

  return (
    <>
      <Page.Title>{t('plugin.name')}</Page.Title>
      <Layouts.Root>
        <Layouts.Header
          title={t('plugin.name')}
          subtitle={subtitle}
          primaryAction={
            canManage && (
              <AddButton kind={KINDS[tab]} onAdd={setAdding} />
            )
          }
        />
        <Tabs.Root
          variant="simple"
          value={tab}
          onValueChange={(value: string) => setTab(value as Tab)}
        >
          <Layouts.Action
            startActions={
              <Tabs.List aria-label={t('home.tabs')}>
                {TABS.map((value) => (
                  <Tabs.Trigger key={value} value={value}>
                    {t(`home.${value}`)}
                  </Tabs.Trigger>
                ))}
              </Tabs.List>
            }
            endActions={
              <>
                <SingleSelect
                  size="S"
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
                <Flex role="group" aria-label={t('gallery.view')} gap={1}>
                  <IconButton
                    label={t('gallery.view.grid')}
                    variant={view === 'grid' ? 'secondary' : 'tertiary'}
                    aria-pressed={view === 'grid'}
                    onClick={() => changeView('grid')}
                  >
                    <GridFour />
                  </IconButton>
                  <IconButton
                    label={t('gallery.view.list')}
                    variant={view === 'list' ? 'secondary' : 'tertiary'}
                    aria-pressed={view === 'list'}
                    onClick={() => changeView('list')}
                  >
                    <List />
                  </IconButton>
                </Flex>
              </>
            }
          />
          <Layouts.Content>
            {TABS.map((value) => (
              <Tabs.Content key={value} value={value}>
                <Gallery
                  kind={KINDS[value]}
                  filter={filter}
                  view={view}
                  canManage={canManage}
                  adding={adding}
                  onAdd={setAdding}
                  onAddEnd={() => setAdding(null)}
                  onCount={showCount}
                />
              </Tabs.Content>
            ))}
          </Layouts.Content>
        </Tabs.Root>
      </Layouts.Root>
    </>
  );
};

export default HomePage;
