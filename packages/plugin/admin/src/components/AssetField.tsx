import { useEffect, useState } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
import {
  Box,
  Combobox,
  ComboboxOption,
  Field,
  Flex,
  IconButton,
  Link,
  Typography,
} from '@strapi/design-system';
import { Cross, Images } from '@strapi/icons';
import { useFetchClient } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';
import { useHref } from 'react-router-dom';

import { ASSETS_URL } from '../api';
import type { AssetList, AssetRow } from '../api';
import { PLUGIN_ID } from '../pluginId';
import { filterAssets, kindOfField, optionLabel, readAssets } from '../utils/assetField';
import { assetStatus } from '../utils/encodeControls';
import { getTranslation } from '../utils/getTranslation';
import { KindBadge } from './KindBadge';
import { ToneBadge } from './ToneBadge';

const PAGE_SIZE = 100;

/** What the Content Manager hands the input of a custom field. */
interface Props {
  name: string;
  value?: string | null;
  onChange: (event: { target: { name: string; value: string | null; type: string } }) => void;
  attribute: { type: string; customField: string };
  label?: ReactNode;
  labelAction?: ReactNode;
  hint?: ReactNode;
  required?: boolean;
  disabled?: boolean;
  error?: string;
}

const useTranslate = () => {
  const { formatMessage } = useIntl();
  return (id: string) => formatMessage({ id: getTranslation(id) });
};

const Poster = ({ asset }: { asset: AssetRow }) => {
  const url = asset.posterUrlSmall ?? asset.posterUrl;
  return (
    <Flex
      shrink={0}
      justifyContent="center"
      width="4.8rem"
      height="2.7rem"
      overflow="hidden"
      background="neutral150"
      color="neutral500"
      hasRadius
    >
      {url ? (
        <img src={url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      ) : (
        <Images aria-hidden />
      )}
    </Flex>
  );
};

const StatusBadge = ({ asset }: { asset: AssetRow }) => {
  const t = useTranslate();
  const badge = assetStatus(asset.status, asset.hasMaster);
  return <ToneBadge tone={badge.tone}>{t(`status.${badge.label}`)}</ToneBadge>;
};

interface SelectedProps {
  slug: string;
  /** Undefined while the assets are read, null when none has the slug. */
  asset: AssetRow | null | undefined;
  disabled?: boolean;
  onClear: () => void;
}

/** The stored value: the asset behind the slug, or the slug alone with a warning. */
const Selected = ({ slug, asset, disabled, onClear }: SelectedProps) => {
  const t = useTranslate();
  // With the base path of the admin, since the link opens a new tab.
  const href = useHref(`/plugins/${PLUGIN_ID}/assets/${asset?.id ?? ''}`);

  return (
    <Flex gap={3} padding={2} borderColor="neutral200" hasRadius>
      {asset && <Poster asset={asset} />}
      <Flex flex="1" gap={2} minWidth={0} wrap="wrap">
        <Typography variant="pi" fontWeight="bold" ellipsis>
          {asset ? asset.title : slug}
        </Typography>
        {asset && (
          <>
            <KindBadge kind={asset.kind} />
            <StatusBadge asset={asset} />
          </>
        )}
        {asset === null && <ToneBadge tone="warning">{t('field.missing')}</ToneBadge>}
      </Flex>
      {asset && (
        <Link href={href} target="_blank" rel="noreferrer" isExternal>
          {t('field.open')}
        </Link>
      )}
      {!disabled && (
        <IconButton label={t('field.clear')} onClick={onClear}>
          <Cross />
        </IconButton>
      )}
    </Flex>
  );
};

/** The input of the custom fields "Video stream" and "Image sequence": the slug of an asset. */
const AssetField = ({
  name,
  value,
  onChange,
  attribute,
  label,
  labelAction,
  hint,
  required,
  disabled,
  error,
}: Props) => {
  const t = useTranslate();
  const { get } = useFetchClient();
  const kind = kindOfField(attribute.customField);
  /** Null until they are read. */
  const [assets, setAssets] = useState<AssetRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  /** The text of the input, and what of it the editor typed: only that filters the list. */
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');

  useEffect(() => {
    let stopped = false;
    readAssets(async (page) => {
      const url = `${ASSETS_URL}?kind=${kind}&pageSize=${PAGE_SIZE}`;
      const { data } = await get<{ data: AssetList }>(page === 1 ? url : `${url}&page=${page}`);
      return data.data;
    })
      .then((found) => {
        if (stopped) return;
        setFailed(false);
        setAssets(found);
      })
      .catch(() => {
        if (!stopped) setFailed(true);
      });
    return () => {
      stopped = true;
    };
  }, [get, kind]);

  // The input only searches: the choice shows below it.
  useEffect(() => {
    setText('');
    setQuery('');
  }, [value]);

  /** Called on the editor's actions only: reading the assets never changes the value. */
  const change = (slug: string | null) =>
    onChange({ target: { name, value: slug, type: attribute.type } });

  if (failed) {
    return (
      <Field.Root name={name} error={error} hint={t('field.noAccess')} required={required}>
        <Field.Label action={labelAction}>{label}</Field.Label>
        <Field.Input type="text" value={value ?? ''} disabled readOnly />
        <Field.Hint />
        <Field.Error />
      </Field.Root>
    );
  }

  return (
    <Field.Root name={name} error={error} hint={hint} required={required}>
      <Field.Label action={labelAction}>{label}</Field.Label>
      <Combobox
        // Filtered here, since the slug counts as well as the title.
        autocomplete="none"
        // Always empty, so that every pick is reported.
        value=""
        textValue={text}
        disabled={disabled}
        loading={assets === null}
        loadingMessage={t('field.loading')}
        noOptionsMessage={() => t('field.noOptions')}
        placeholder={t(`field.placeholder.${kind}`)}
        onTextValueChange={(next: string) => {
          setText(next);
          if (!next) setQuery('');
        }}
        onInputChange={(event: ChangeEvent<HTMLInputElement>) =>
          setQuery(event.currentTarget.value)
        }
        // The combobox reports "nothing" when it loses focus: only the clear button clears.
        onChange={(slug?: string) => {
          if (!slug) return;
          setQuery('');
          if (slug !== value) change(slug);
        }}
      >
        {filterAssets(assets ?? [], query).map((asset) => (
          <ComboboxOption key={asset.id} value={asset.slug} textValue={optionLabel(asset)}>
            <Flex gap={2} width="100%">
              <Poster asset={asset} />
              <Box flex="1" minWidth={0}>
                <Flex gap={2}>
                  <Typography ellipsis>{asset.title}</Typography>
                  <Typography textColor="neutral600" ellipsis>
                    {asset.slug}
                  </Typography>
                </Flex>
              </Box>
              <StatusBadge asset={asset} />
            </Flex>
          </ComboboxOption>
        ))}
      </Combobox>
      {value && (
        <Selected
          slug={value}
          asset={assets === null ? undefined : (assets.find((item) => item.slug === value) ?? null)}
          disabled={disabled}
          onClear={() => change(null)}
        />
      )}
      <Field.Hint />
      <Field.Error />
    </Field.Root>
  );
};

export default AssetField;
