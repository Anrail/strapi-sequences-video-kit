import { useEffect, useState } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
import {
  Accordion,
  Button,
  Dialog,
  Field,
  Flex,
  Modal,
  TextInput,
  Typography,
} from '@strapi/design-system';
import { useFetchClient } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';
import { useNavigate } from 'react-router-dom';

import { ASSETS_URL, SETTINGS_URL, errorMessage } from '../api';
import type {
  AssetKind,
  AssetRow,
  CreateAsset,
  CreatedAsset,
  EncodingDefaults,
  Settings,
} from '../api';
import { toForm, toValues, validateEncoding } from '../utils/encodingForm';
import type { EncodingForm } from '../utils/encodingForm';
import { getTranslation } from '../utils/getTranslation';
import { EncodingSettingsFields } from './EncodingSettingsFields';
import { MediaPicker } from './MediaPicker';
import type { PickedFile } from './MediaPicker';
import { UploadField } from './UploadField';

const FILE_ID = 'svk-create-master';
const MAX_SLUG_BASE = 60;

const trimDashes = (text: string) => text.replace(/^-+|-+$/g, '');

/** The rules of the server's `slugify`. */
const slugify = (title: string): string => {
  const slug = trimDashes(title.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
  return trimDashes(slug.slice(0, MAX_SLUG_BASE)) || 'asset';
};

const useTranslate = () => {
  const { formatMessage } = useIntl();
  return (id: string, values?: Record<string, string>) =>
    formatMessage({ id: getTranslation(id) }, values);
};

interface UploadModalProps {
  title: string;
  /** An upload is running, so closing asks first. */
  uploading: boolean;
  /** Closing unmounts the upload, which pauses it. */
  onClose: () => void;
  /** Footer actions next to Cancel. */
  actions?: ReactNode;
  children: ReactNode;
}

export const UploadModal = ({ title, uploading, onClose, actions, children }: UploadModalProps) => {
  const t = useTranslate();
  const [confirming, setConfirming] = useState(false);
  const close = () => (uploading ? setConfirming(true) : onClose());

  // The question goes away with the upload it was about.
  useEffect(() => {
    if (!uploading) setConfirming(false);
  }, [uploading]);

  return (
    <Modal.Root
      open
      onOpenChange={(open: boolean) => {
        if (!open) close();
      }}
    >
      <Modal.Content>
        <Modal.Header closeLabel={t('dialog.close')}>
          <Modal.Title>{title}</Modal.Title>
        </Modal.Header>
        <Modal.Body>{children}</Modal.Body>
        <Modal.Footer>
          <Button variant="tertiary" onClick={close}>
            {t('dialog.cancel')}
          </Button>
          {actions}
        </Modal.Footer>
        <Dialog.Root open={confirming && uploading} onOpenChange={setConfirming}>
          <Dialog.Content>
            <Dialog.Header>{t('confirm.title')}</Dialog.Header>
            <Dialog.Body>
              <Typography>{t('confirm.body')}</Typography>
            </Dialog.Body>
            <Dialog.Footer>
              <Dialog.Cancel>
                <Button variant="tertiary" fullWidth>
                  {t('confirm.keep')}
                </Button>
              </Dialog.Cancel>
              <Dialog.Action>
                <Button variant="danger" fullWidth onClick={onClose}>
                  {t('confirm.pause')}
                </Button>
              </Dialog.Action>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Root>
      </Modal.Content>
    </Modal.Root>
  );
};

interface CreateDialogProps {
  kind: AssetKind;
  onClose: () => void;
}

/** A new asset and the upload of its master (spec 12.2); nothing is encoded yet (D22). */
export const CreateDialog = ({ kind, onClose }: CreateDialogProps) => {
  const t = useTranslate();
  const { get, post } = useFetchClient();
  const navigate = useNavigate();

  const [title, setTitle] = useState('');
  /** Null while the slug follows the title. */
  const [editedSlug, setEditedSlug] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [fromLibrary, setFromLibrary] = useState(false);
  const [picked, setPicked] = useState<PickedFile | null>(null);
  const [form, setForm] = useState<EncodingForm>(() => toForm({}, []));
  /** The placeholders of the advanced fields; null without the permission to read the settings. */
  const [defaults, setDefaults] = useState<EncodingDefaults | null>(null);
  const [defaultsFailed, setDefaultsFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [assetId, setAssetId] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const slug = editedSlug ?? (title.trim() ? slugify(title) : '');
  const hasPresets = kind === 'sequence';
  const defaultsPending = hasPresets && !defaults && !defaultsFailed;
  const locked = creating || assetId !== null;
  const presets = defaults?.presets ?? [];
  const problems = validateEncoding(form, presets, kind);
  const hasSource = fromLibrary ? picked !== null : file !== null;

  useEffect(() => {
    if (!hasPresets) return;
    let stopped = false;
    get<{ data: Settings }>(SETTINGS_URL)
      .then(({ data }) => {
        if (stopped) return;
        const { sequenceFps, chunkBytes, fallback, sequencePresets } = data.data;
        setDefaults({ fps: sequenceFps, chunkBytes, fallback, presets: sequencePresets });
        // Nothing can have been typed yet: the fields wait for the defaults.
        setForm(toForm({}, sequencePresets));
      })
      .catch(() => {
        // Reading the settings needs its own permission; the server then picks the presets.
        if (!stopped) setDefaultsFailed(true);
      });
    return () => {
      stopped = true;
    };
  }, [get, hasPresets]);

  /** The asset page, where the encoding is started. */
  const openAsset = (id: number) => {
    onClose();
    navigate(`assets/${id}`);
  };

  const create = async () => {
    setCreating(true);
    setError(null);
    try {
      const { presetIds, overrides } = toValues(form, presets, kind);
      const body: CreateAsset = {
        kind,
        title: title.trim(),
        slug: slug || undefined,
        presetIds: presetIds ?? undefined,
        overrides: Object.keys(overrides).length > 0 ? overrides : undefined,
        sourceFileId: fromLibrary ? picked?.id : undefined,
      };
      const { data } = await post<{ data: CreatedAsset }>(ASSETS_URL, body);
      if (fromLibrary) {
        // Nothing to upload: the asset has its master and is ready to encode.
        openAsset(data.data.id);
        return;
      }
      setAssetId(data.data.id);
    } catch (err) {
      setError(errorMessage(err, t('create.error')));
    }
    setCreating(false);
  };

  return (
    <UploadModal
      title={t('create.title')}
      uploading={uploading}
      // The dialog stays until the server has answered with the new asset.
      onClose={creating ? () => {} : onClose}
      actions={
        assetId === null && (
          <Button
            onClick={() => void create()}
            loading={creating}
            disabled={
              !title.trim() || !hasSource || defaultsPending || Object.keys(problems).length > 0
            }
          >
            {t('create.submit')}
          </Button>
        )
      }
    >
      <Flex direction="column" alignItems="stretch" gap={4}>
        <Field.Root name="title" required>
          <Field.Label>{t('create.name')}</Field.Label>
          <TextInput
            value={title}
            disabled={locked}
            onChange={(event: ChangeEvent<HTMLInputElement>) => setTitle(event.target.value)}
          />
        </Field.Root>
        <Field.Root name="slug" hint={t('create.slugHint')}>
          <Field.Label>{t('create.slug')}</Field.Label>
          <TextInput
            value={slug}
            disabled={locked}
            onChange={(event: ChangeEvent<HTMLInputElement>) => setEditedSlug(event.target.value)}
          />
          <Field.Hint />
        </Field.Root>
        {assetId === null && (
          <Flex direction="column" alignItems="stretch" gap={2}>
            <Flex gap={4} role="radiogroup" aria-label={t('create.source')}>
              <label>
                <input
                  type="radio"
                  name="svk-source"
                  checked={!fromLibrary}
                  disabled={creating}
                  onChange={() => setFromLibrary(false)}
                />{' '}
                {t('create.sourceUpload')}
              </label>
              <label>
                <input
                  type="radio"
                  name="svk-source"
                  checked={fromLibrary}
                  disabled={creating}
                  onChange={() => setFromLibrary(true)}
                />{' '}
                {t('create.sourceLibrary')}
              </label>
            </Flex>
            {fromLibrary ? (
              <MediaPicker picked={picked} disabled={creating} onPick={setPicked} />
            ) : (
              <Field.Root id={FILE_ID} name="master" required>
                <Field.Label>{t('upload.file')}</Field.Label>
                <input
                  id={FILE_ID}
                  type="file"
                  accept="video/*"
                  disabled={creating}
                  onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                />
              </Field.Root>
            )}
          </Flex>
        )}
        {assetId === null && (
          <Accordion.Root>
            <Accordion.Item value="advanced">
              <Accordion.Header>
                <Accordion.Trigger>{t('create.advanced')}</Accordion.Trigger>
              </Accordion.Header>
              <Accordion.Content>
                <Flex direction="column" alignItems="stretch" gap={4} padding={4}>
                  <Typography variant="pi" textColor="neutral600">
                    {t('create.advancedHint')}
                  </Typography>
                  {defaultsPending ? (
                    <Typography variant="pi">{t('create.settingsLoading')}</Typography>
                  ) : (
                    <EncodingSettingsFields
                      kind={kind}
                      form={form}
                      defaults={defaults}
                      errors={problems}
                      disabled={creating}
                      compact
                      onChange={setForm}
                    />
                  )}
                </Flex>
              </Accordion.Content>
            </Accordion.Item>
          </Accordion.Root>
        )}
        {error && (
          <Typography textColor="danger600" role="alert">
            {error}
          </Typography>
        )}
        {assetId !== null && file && (
          <UploadField
            assetId={assetId}
            file={file}
            onBusyChange={setUploading}
            onDone={() => openAsset(assetId)}
          />
        )}
      </Flex>
    </UploadModal>
  );
};

interface ResumeDialogProps {
  asset: AssetRow;
  onClose: () => void;
}

/** The upload of an asset that was left unfinished, for example by a page reload. */
export const ResumeDialog = ({ asset, onClose }: ResumeDialogProps) => {
  const t = useTranslate();
  const [uploading, setUploading] = useState(false);

  return (
    <UploadModal
      title={t('resume.title', { title: asset.title })}
      uploading={uploading}
      onClose={onClose}
    >
      <UploadField assetId={asset.id} onBusyChange={setUploading} onDone={onClose} />
    </UploadModal>
  );
};
