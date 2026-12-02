import { useEffect, useState } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
import {
  Accordion,
  Button,
  Dialog,
  Field,
  Flex,
  Modal,
  Tabs,
  TextButton,
  TextInput,
  Typography,
} from '@strapi/design-system';
import { ArrowClockwise, CheckCircle, WarningCircle } from '@strapi/icons';
import { useFetchClient } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';
import { useNavigate } from 'react-router-dom';

import {
  ASSETS_URL,
  SETTINGS_URL,
  SLUG_CHECK_URL,
  SLUG_GENERATE_URL,
  errorMessage,
  errorStatus,
} from '../api';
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
import { slugFieldState } from '../utils/slugField';
import type { SlugCheck } from '../utils/slugField';
import { EncodingSettingsFields } from './EncodingSettingsFields';
import { MediaPicker } from './MediaPicker';
import type { PickedFile } from './MediaPicker';
import { UploadField } from './UploadField';
import { VideoDropzone } from './VideoDropzone';

const FILE_ID = 'svk-create-master';
/** How long the title and the slug rest before the server is asked about them. */
const DEBOUNCE_MS = 300;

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
  const [slug, setSlug] = useState('');
  /** The slug was typed, so it no longer follows the title. */
  const [slugEdited, setSlugEdited] = useState(false);
  /** Raised to generate the slug from the title again. */
  const [generation, setGeneration] = useState(0);
  /** The last answer about a slug; it counts only for that very slug. */
  const [check, setCheck] = useState<SlugCheck | null>(null);
  /** Raised to check the same slug again. */
  const [retry, setRetry] = useState(0);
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

  const slugState = slugFieldState(slug, check);
  const defaultsPending = !defaults && !defaultsFailed;
  const locked = creating || assetId !== null;
  const presets = defaults?.presets ?? [];
  const problems = validateEncoding(form, presets, kind);
  const hasSource = fromLibrary ? picked !== null : file !== null;

  useEffect(() => {
    let stopped = false;
    get<{ data: Settings }>(SETTINGS_URL)
      .then(({ data }) => {
        if (stopped) return;
        const { sequenceFps, chunkBytes, fallback, sequencePresets } = data.data;
        const { streamLadder, streamSmallHeight, streamMaxFps } = data.data;
        setDefaults({
          fps: sequenceFps,
          chunkBytes,
          fallback,
          presets: sequencePresets,
          stream: { ladder: streamLadder, smallHeight: streamSmallHeight, maxFps: streamMaxFps },
        });
        // Nothing can have been typed yet: the fields wait for the defaults.
        setForm(toForm({}, sequencePresets, streamLadder));
      })
      .catch(() => {
        // Reading the settings needs its own permission; the server then picks the outputs.
        if (!stopped) setDefaultsFailed(true);
      });
    return () => {
      stopped = true;
    };
  }, [get]);

  // The slug follows the title until it is typed: the server derives a free one.
  useEffect(() => {
    if (slugEdited) return;
    const text = title.trim();
    if (!text) {
      setSlug('');
      return;
    }
    let stopped = false;
    const timer = setTimeout(() => {
      post<{ data: { slug: string } }>(SLUG_GENERATE_URL, { title: text })
        .then(({ data }) => {
          if (!stopped) setSlug(data.data.slug);
        })
        .catch(() => {
          // The field stays as it is and can be typed.
        });
    }, DEBOUNCE_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [post, title, slugEdited, generation]);

  // Every valid slug is checked; `check` names the slug it is about, so a late answer is ignored.
  useEffect(() => {
    if (assetId !== null || slugFieldState(slug, null) !== 'checking') return;
    let stopped = false;
    const timer = setTimeout(() => {
      post<{ data: Omit<SlugCheck, 'slug'> }>(SLUG_CHECK_URL, { slug })
        .then(({ data }) => {
          if (!stopped) setCheck({ slug, ...data.data });
        })
        .catch(() => {
          // Create stays disabled; another edit asks again.
        });
    }, DEBOUNCE_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // `retry` asks again about the same slug.
  }, [post, slug, assetId, retry]);

  const changeSlug = (next: string) => {
    setSlug(next);
    setSlugEdited(true);
  };

  const regenerate = () => {
    setSlugEdited(false);
    setGeneration((value) => value + 1);
  };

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
        slug,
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
      if (errorStatus(err) === 409) {
        // Taken since it was checked: the field says so, and the next check brings a suggestion.
        setCheck({ slug, isAvailable: false, suggestion: null });
        setRetry((value) => value + 1);
      } else {
        setError(errorMessage(err, t('create.error')));
      }
    }
    setCreating(false);
  };

  return (
    <UploadModal
      title={t(`create.title.${kind}`)}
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
              slugState !== 'available' ||
              !hasSource ||
              defaultsPending ||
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
        <Field.Root
          name="slug"
          required
          error={
            assetId !== null
              ? undefined
              : slugState === 'invalid'
                ? t('create.slugInvalid')
                : slugState === 'unavailable'
                  ? t('create.slugUnavailable')
                  : undefined
          }
        >
          <Field.Label>{t('create.slug')}</Field.Label>
          <TextInput
            value={slug}
            disabled={locked}
            onChange={(event: ChangeEvent<HTMLInputElement>) => changeSlug(event.target.value)}
            endAction={
              !locked && (
                <Field.Action
                  label={t('create.slugRegenerate')}
                  title={t('create.slugRegenerate')}
                  disabled={!title.trim()}
                  onClick={regenerate}
                >
                  <ArrowClockwise />
                </Field.Action>
              )
            }
          />
          {assetId === null && slugState === 'invalid' && <Field.Error />}
          {assetId === null && slugState === 'checking' && (
            <Typography variant="pi" textColor="neutral600">
              {t('create.slugChecking')}
            </Typography>
          )}
          {assetId === null && slugState === 'available' && (
            <Flex gap={1}>
              <CheckCircle fill="success600" width="1.2rem" height="1.2rem" aria-hidden />
              <Typography variant="pi" textColor="success600">
                {t('create.slugAvailable')}
              </Typography>
            </Flex>
          )}
          {assetId === null && slugState === 'unavailable' && (
            <Flex gap={2} wrap="wrap" role="alert">
              <Flex gap={1}>
                <WarningCircle fill="danger600" width="1.2rem" height="1.2rem" aria-hidden />
                <Typography variant="pi" textColor="danger600">
                  {t('create.slugUnavailable')}
                </Typography>
              </Flex>
              {check?.suggestion && (
                <TextButton disabled={creating} onClick={() => changeSlug(check.suggestion!)}>
                  {t('create.slugUse', { slug: check.suggestion })}
                </TextButton>
              )}
            </Flex>
          )}
          {/* Not a `Field.Hint`, which an error would hide. */}
          <Typography variant="pi" textColor="neutral600">
            {t('create.slugHint')}
          </Typography>
        </Field.Root>
        {assetId === null && (
          <Flex direction="column" alignItems="stretch" gap={2}>
            <Field.Root id={FILE_ID} name="master" required>
              <Field.Label>{t('create.source')}</Field.Label>
            </Field.Root>
            <Tabs.Root
              variant="simple"
              value={fromLibrary ? 'library' : 'computer'}
              onValueChange={(value: string) => setFromLibrary(value === 'library')}
            >
              <Tabs.List aria-label={t('create.source')}>
                <Tabs.Trigger value="computer" disabled={creating}>
                  {t('create.sourceUpload')}
                </Tabs.Trigger>
                <Tabs.Trigger value="library" disabled={creating}>
                  {t('create.sourceLibrary')}
                </Tabs.Trigger>
              </Tabs.List>
              <Tabs.Content value="computer">
                <Flex direction="column" alignItems="stretch" paddingTop={4}>
                  <VideoDropzone id={FILE_ID} file={file} disabled={creating} onChoose={setFile} />
                </Flex>
              </Tabs.Content>
              <Tabs.Content value="library">
                <Flex direction="column" alignItems="stretch" paddingTop={4}>
                  <MediaPicker picked={picked} disabled={creating} onPick={setPicked} />
                </Flex>
              </Tabs.Content>
            </Tabs.Root>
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
                    {t(`create.advancedHint.${kind}`)}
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
