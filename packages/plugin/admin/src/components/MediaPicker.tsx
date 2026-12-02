import { useEffect, useState } from 'react';
import type { ChangeEvent, ComponentType } from 'react';
import { Box, Button, Flex, TextInput, Typography } from '@strapi/design-system';
import { useFetchClient, useStrapiApp } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { PLUGIN_ID } from '../pluginId';
import { DATE_TIME, formatBytes } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';
import { ChosenFile, PickZone } from './VideoDropzone';

const FILES_URL = '/upload/files';
const PAGE_SIZE = 20;

/** What of a Media Library file the dialog needs. */
export interface PickedFile {
  id: number;
  name: string;
  /** Kilobytes, as the upload plugin stores it. */
  size?: number;
}

interface LibraryProps {
  allowedTypes: string[];
  onClose: () => void;
  onSelectAssets: (assets: PickedFile[]) => void;
}

interface FileRow extends PickedFile {
  createdAt?: string;
}

interface MediaPickerProps {
  picked: PickedFile | null;
  disabled?: boolean;
  onPick: (file: PickedFile) => void;
}

const filesUrl = (search: string): string => {
  const query = [
    'filters[mime][$startsWith]=video/',
    'sort=createdAt:desc',
    `pagination[pageSize]=${PAGE_SIZE}`,
  ];
  if (search.trim()) query.push(`filters[name][$containsi]=${encodeURIComponent(search.trim())}`);
  return `${FILES_URL}?${query.join('&')}`;
};

/** A small searchable list, for when the upload plugin does not expose its dialog. */
const FileList = ({ picked, disabled, onPick }: MediaPickerProps) => {
  const { formatMessage, formatDate } = useIntl();
  const { get } = useFetchClient();
  const [search, setSearch] = useState('');
  const [files, setFiles] = useState<FileRow[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let stopped = false;
    const timer = setTimeout(() => {
      get<{ results?: FileRow[] } | FileRow[]>(filesUrl(search))
        .then(({ data }) => {
          if (stopped) return;
          setFailed(false);
          setFiles(Array.isArray(data) ? data : (data.results ?? []));
        })
        .catch(() => {
          if (!stopped) setFailed(true);
        });
    }, 250);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [get, search]);

  const t = (id: string) => formatMessage({ id: getTranslation(id) });

  return (
    <Flex direction="column" alignItems="stretch" gap={2}>
      <TextInput
        aria-label={t('create.librarySearch')}
        placeholder={t('create.librarySearch')}
        value={search}
        disabled={disabled}
        onChange={(event: ChangeEvent<HTMLInputElement>) => setSearch(event.target.value)}
      />
      {failed && (
        <Typography variant="pi" textColor="danger600" role="alert">
          {t('create.libraryError')}
        </Typography>
      )}
      {!failed && files?.length === 0 && (
        <Typography variant="pi">{t('create.libraryEmpty')}</Typography>
      )}
      <Box role="radiogroup" aria-label={t('create.library')} maxHeight="240px" overflow="auto">
        {files?.map((file) => (
          <Box key={file.id} paddingTop={1} paddingBottom={1}>
            <label>
              <Flex gap={2}>
                <input
                  type="radio"
                  name="svk-library-file"
                  checked={picked?.id === file.id}
                  disabled={disabled}
                  onChange={() => onPick({ id: file.id, name: file.name, size: file.size })}
                />
                <Typography variant="pi">
                  {file.name}
                  {file.size !== undefined && ` · ${formatBytes(Math.round(file.size * 1000))}`}
                  {file.createdAt && ` · ${formatDate(file.createdAt, DATE_TIME)}`}
                </Typography>
              </Flex>
            </label>
          </Box>
        ))}
      </Box>
    </Flex>
  );
};

/** Picks one video of the Media Library: the upload plugin's dialog, or a plain list. */
export const MediaPicker = (props: MediaPickerProps) => {
  const { formatMessage } = useIntl();
  const components = useStrapiApp(PLUGIN_ID, (state) => state.components) as Record<
    string,
    ComponentType<LibraryProps> | undefined
  >;
  const Library = components['media-library'];
  const [open, setOpen] = useState(false);
  const { picked, disabled, onPick } = props;

  if (!Library) return <FileList {...props} />;

  return (
    <>
      {picked ? (
        <ChosenFile
          name={picked.name}
          // Kilobytes, as the upload plugin stores it.
          bytes={picked.size === undefined ? undefined : Math.round(picked.size * 1000)}
          changeLabel={formatMessage({ id: getTranslation('dropzone.change') })}
          disabled={disabled}
          onChange={() => setOpen(true)}
        />
      ) : (
        <PickZone
          label={formatMessage({ id: getTranslation('create.libraryNone') })}
          buttonLabel={formatMessage({ id: getTranslation('create.libraryOpen') })}
          disabled={disabled}
          onPick={() => setOpen(true)}
        />
      )}
      {open && (
        <Library
          allowedTypes={['videos']}
          onClose={() => setOpen(false)}
          onSelectAssets={(assets) => {
            const [file] = assets;
            if (file) onPick({ id: file.id, name: file.name, size: file.size });
            setOpen(false);
          }}
        />
      )}
    </>
  );
};
