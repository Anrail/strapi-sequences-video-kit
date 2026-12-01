import { useEffect, useState } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
import {
  Button,
  Checkbox,
  Dialog,
  Field,
  Flex,
  Modal,
  TextInput,
  Typography,
} from '@strapi/design-system';
import { useFetchClient } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { ASSETS_URL, SETTINGS_URL, errorMessage } from '../api';
import type {
  AssetKind,
  AssetRow,
  CreateAsset,
  CreatedAsset,
  SequencePreset,
  Settings,
} from '../api';
import { buildOverrides, outputIds, validateOverrides } from '../utils/createForm';
import { getTranslation } from '../utils/getTranslation';
import { MediaPicker } from './MediaPicker';
import type { PickedFile } from './MediaPicker';
import { UploadField } from './UploadField';

const FILE_ID = 'svk-create-master';
const PRESETS_ID = 'svk-create-presets';
const CODECS = ['h264', 'h265'] as const;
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

/** A new asset and the upload of its master (spec 12.2). */
export const CreateDialog = ({ kind, onClose }: CreateDialogProps) => {
  const t = useTranslate();
  const { get, post } = useFetchClient();

  const [title, setTitle] = useState('');
  /** Null while the slug follows the title. */
  const [editedSlug, setEditedSlug] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [fromLibrary, setFromLibrary] = useState(false);
  const [picked, setPicked] = useState<PickedFile | null>(null);
  const [crf, setCrf] = useState<Record<string, string>>({});
  const [posterTime, setPosterTime] = useState('');
  const [presets, setPresets] = useState<SequencePreset[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [presetsFailed, setPresetsFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [assetId, setAssetId] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const slug = editedSlug ?? (title.trim() ? slugify(title) : '');
  const hasPresets = kind === 'sequence';
  const presetsPending = hasPresets && !presets && !presetsFailed;
  // The server reads an empty list as "every preset".
  const noPreset = presets !== null && selected.length === 0;
  const locked = creating || assetId !== null;
  const outputs = presets ? outputIds(presets, selected) : [];
  // Only the outputs that are being created can carry an override.
  const form = {
    crf: Object.fromEntries(outputs.flatMap(({ id }) => (id in crf ? [[id, crf[id]]] : []))),
    posterTime,
  };
  const problems = validateOverrides(form);
  const hasSource = fromLibrary ? picked !== null : file !== null;

  useEffect(() => {
    if (!hasPresets) return;
    let stopped = false;
    get<{ data: Settings }>(SETTINGS_URL)
      .then(({ data }) => {
        if (stopped) return;
        const { sequencePresets } = data.data;
        setPresets(sequencePresets);
        setSelected(sequencePresets.filter(({ enabled }) => enabled).map(({ id }) => id));
      })
      .catch(() => {
        // Reading the settings needs its own permission; the server then picks the presets.
        if (!stopped) setPresetsFailed(true);
      });
    return () => {
      stopped = true;
    };
  }, [get, hasPresets]);

  const create = async () => {
    setCreating(true);
    setError(null);
    try {
      const body: CreateAsset = {
        kind,
        title: title.trim(),
        slug: slug || undefined,
        presetIds: presets ? selected : undefined,
        overrides: buildOverrides(form),
        sourceFileId: fromLibrary ? picked?.id : undefined,
      };
      const { data } = await post<{ data: CreatedAsset }>(ASSETS_URL, body);
      if (fromLibrary) {
        // Nothing to upload: the asset is already queued.
        onClose();
        return;
      }
      setAssetId(data.data.id);
    } catch (err) {
      setError(errorMessage(err, t('create.error')));
    }
    setCreating(false);
  };

  const presetLabel = (preset: SequencePreset) => {
    const label = t('create.preset', {
      id: preset.id,
      width: String(preset.maxWidth),
      codecs: CODECS.filter((codec) => preset[codec].enabled)
        .map((codec) => t(`presets.${codec}`))
        .join(', '),
    });
    return preset.enabled ? label : t('create.presetOff', { preset: label });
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
              !title.trim() ||
              !hasSource ||
              presetsPending ||
              noPreset ||
              Object.keys(problems).length > 0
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
        {hasPresets && (
          <Flex
            direction="column"
            alignItems="flex-start"
            gap={2}
            role="group"
            aria-labelledby={PRESETS_ID}
          >
            <Typography id={PRESETS_ID} variant="pi" fontWeight="bold">
              {t('create.presets')}
            </Typography>
            {presetsPending && <Typography variant="pi">{t('create.presetsLoading')}</Typography>}
            {presetsFailed && (
              <Typography variant="pi" textColor="neutral600">
                {t('create.presetsUnavailable')}
              </Typography>
            )}
            {presets?.map((preset) => (
              <Checkbox
                key={preset.id}
                checked={selected.includes(preset.id)}
                disabled={locked || !preset.enabled}
                onCheckedChange={(checked: boolean | 'indeterminate') =>
                  setSelected((ids) =>
                    checked === true ? [...ids, preset.id] : ids.filter((id) => id !== preset.id)
                  )
                }
              >
                {presetLabel(preset)}
              </Checkbox>
            ))}
          </Flex>
        )}
        {assetId === null && (
          <details>
            <summary>{t('create.advanced')}</summary>
            <Flex direction="column" alignItems="stretch" gap={3} paddingTop={3}>
              {outputs.map((output) => (
                <Field.Root
                  key={output.id}
                  name={`crf.${output.id}`}
                  hint={t('create.crfHint', { crf: String(output.crf) })}
                  error={problems[`crf.${output.id}`]}
                >
                  <Field.Label>{t('create.crfLabel', { id: output.id })}</Field.Label>
                  <TextInput
                    value={crf[output.id] ?? ''}
                    placeholder={String(output.crf)}
                    disabled={creating}
                    onChange={(event: ChangeEvent<HTMLInputElement>) =>
                      setCrf((values) => ({ ...values, [output.id]: event.target.value }))
                    }
                  />
                  <Field.Hint />
                  <Field.Error />
                </Field.Root>
              ))}
              <Field.Root name="posterTime" error={problems.posterTime}>
                <Field.Label>{t('create.posterTime')}</Field.Label>
                <TextInput
                  value={posterTime}
                  disabled={creating}
                  onChange={(event: ChangeEvent<HTMLInputElement>) =>
                    setPosterTime(event.target.value)
                  }
                />
                <Field.Error />
              </Field.Root>
            </Flex>
          </details>
        )}
        {error && (
          <Typography textColor="danger600" role="alert">
            {error}
          </Typography>
        )}
        {assetId !== null && file && (
          <UploadField assetId={assetId} file={file} onBusyChange={setUploading} onDone={onClose} />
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
