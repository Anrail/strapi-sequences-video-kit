import { useState } from 'react';
import {
  Button,
  EmptyStateLayout,
  Flex,
  IconButton,
  SingleSelect,
  SingleSelectOption,
  Tabs,
} from '@strapi/design-system';
import { GridFour, List, Plus } from '@strapi/icons';
import { EmptyDocuments } from '@strapi/icons/symbols';
import { Layouts, Page, useRBAC } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { ACTION_MANAGE } from '../api';
import { FILTERS, Gallery } from '../components/Gallery';
import type { Filter, View } from '../components/Gallery';
import { getTranslation } from '../utils/getTranslation';

const PERMISSIONS = [{ action: ACTION_MANAGE, subject: null }];
const TABS = ['sequences', 'streaming'] as const;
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

  const [tab, setTab] = useState<Tab>('sequences');
  const [filter, setFilter] = useState<Filter>('all');
  const [view, setView] = useState<View>(storedView);
  const [adding, setAdding] = useState(false);
  /** The assets the gallery shows; null until it has read them. */
  const [count, setCount] = useState<number | null>(null);
  const sequences = tab === 'sequences';

  const changeView = (next: View) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // The choice then lasts as long as the page.
    }
  };

  const subtitle = sequences
    ? count === null
      ? undefined
      : t('gallery.count', { count })
    : t('home.streaming.title');

  return (
    <>
      <Page.Title>{t('plugin.name')}</Page.Title>
      <Layouts.Root>
        <Layouts.Header
          title={t('plugin.name')}
          subtitle={subtitle}
          primaryAction={
            sequences &&
            canManage && (
              <Button startIcon={<Plus />} onClick={() => setAdding(true)}>
                {t('gallery.add')}
              </Button>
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
              sequences && (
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
              )
            }
          />
          <Layouts.Content>
            <Tabs.Content value="sequences">
              <Gallery
                kind="sequence"
                filter={filter}
                view={view}
                canManage={canManage}
                adding={adding}
                onAdd={() => setAdding(true)}
                onAddEnd={() => setAdding(false)}
                onCount={setCount}
              />
            </Tabs.Content>
            <Tabs.Content value="streaming">
              <EmptyStateLayout
                icon={<EmptyDocuments width="16rem" />}
                content={`${t('home.streaming.title')}. ${t('home.streaming.later')}.`}
              />
            </Tabs.Content>
          </Layouts.Content>
        </Tabs.Root>
      </Layouts.Root>
    </>
  );
};

export default HomePage;
