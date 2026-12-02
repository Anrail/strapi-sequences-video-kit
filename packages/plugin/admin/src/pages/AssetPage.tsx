import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Box, Button, Dialog, Flex, Link, Loader, Typography } from '@strapi/design-system';
import { ArrowLeft, Images, Trash } from '@strapi/icons';
import { Layouts, Page, useFetchClient, useNotification, useRBAC } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';

import { ACTION_MANAGE, assetUrl, errorMessage } from '../api';
import type { AssetDetail } from '../api';
import { CopyField } from '../components/CopyField';
import { EncodeActions } from '../components/EncodeActions';
import { EncodingSettings } from '../components/EncodingSettings';
import { JobsPanel } from '../components/JobsPanel';
import { ScrubPreview } from '../components/ScrubPreview';
import { ReplaceMaster } from '../components/ReplaceMaster';
import { ToneBadge } from '../components/ToneBadge';
import { VariantsTable } from '../components/VariantsTable';
import { assetStatus } from '../utils/encodeControls';
import { formatBytes, formatDimensions, isJobActive } from '../utils/format';
import { previewOptions } from '../utils/preview';
import { getTranslation } from '../utils/getTranslation';

const POLL_MS = 3000;
const PERMISSIONS = [{ action: ACTION_MANAGE, subject: null }];

const useTranslate = () => {
  const { formatMessage } = useIntl();
  return (id: string, values?: Record<string, string>) =>
    formatMessage({ id: getTranslation(id) }, values);
};

interface PanelProps {
  title: string;
  /** Next to the title. */
  action?: ReactNode;
  children: ReactNode;
}

const Panel = ({ title, action, children }: PanelProps) => (
  <Box padding={5} background="neutral0" shadow="tableShadow" hasRadius>
    <Flex direction="column" alignItems="stretch" gap={4}>
      <Flex justifyContent="space-between" gap={3} wrap="wrap">
        <Typography variant="delta" tag="h2">
          {title}
        </Typography>
        {action}
      </Flex>
      {children}
    </Flex>
  </Box>
);

/** The master in one row: a thumbnail, its facts and, to the right, `action`. */
const Master = ({ asset, action }: { asset: AssetDetail; action?: ReactNode }) => {
  const t = useTranslate();
  const { formatNumber } = useIntl();
  const { probe, posterUrl, noMaster } = asset;
  const decimal = (value: number) => formatNumber(value, { maximumFractionDigits: 2 });
  // What a start would use now; the stored rate once it is locked.
  const sequenceFps = asset.fps ?? asset.common?.fps;

  const facts = probe
    ? [
        { name: 'resolution', value: formatDimensions(probe.width, probe.height) },
        {
          name: 'fps',
          value:
            sequenceFps && sequenceFps < probe.fps
              ? t('asset.fpsCapped', { fps: decimal(probe.fps), sequence: decimal(sequenceFps) })
              : t('asset.fpsValue', { fps: decimal(probe.fps) }),
        },
        { name: 'duration', value: t('asset.seconds', { seconds: decimal(probe.duration) }) },
        { name: 'frames', value: formatNumber(probe.frames) },
        { name: 'audio', value: t(probe.hasAudio ? 'asset.audio.yes' : 'asset.audio.no') },
        ...(asset.sourceSize ? [{ name: 'size', value: formatBytes(asset.sourceSize) }] : []),
      ]
    : [];

  return (
    <Box
      paddingTop={4}
      paddingBottom={4}
      paddingLeft={5}
      paddingRight={5}
      background="neutral0"
      shadow="tableShadow"
      hasRadius
    >
      <Flex direction="column" alignItems="stretch" gap={3}>
        <Flex gap={5} wrap="wrap">
          <Flex
            justifyContent="center"
            shrink={0}
            background="neutral150"
            color="neutral500"
            width="9.6rem"
            height="5.4rem"
            overflow="hidden"
            hasRadius
          >
            {posterUrl ? (
              <img
                src={posterUrl}
                alt={t('asset.poster')}
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            ) : (
              <Images role="img" aria-label={t('asset.noPoster')} width="2.4rem" height="2.4rem" />
            )}
          </Flex>
          <Flex direction="column" alignItems="flex-start" gap={1}>
            <Typography variant="sigma" textColor="neutral600" tag="h2">
              {t('asset.master')}
            </Typography>
            <Typography textColor="neutral600">{asset.slug}</Typography>
          </Flex>
          <Flex tag="dl" gap={6} wrap="wrap" flex="1" style={{ margin: 0 }}>
            {facts.map(({ name, value }) => (
              <Flex key={name} direction="column" alignItems="flex-start" gap={1}>
                <Typography variant="sigma" textColor="neutral600" tag="dt">
                  {t(`asset.${name}`)}
                </Typography>
                <Typography fontWeight="bold" tag="dd" style={{ margin: 0 }}>
                  {value}
                </Typography>
              </Flex>
            ))}
          </Flex>
          {action}
        </Flex>
        {noMaster && (
          <Typography textColor="warning700" role="alert">
            {t('asset.noMaster')}
          </Typography>
        )}
      </Flex>
    </Box>
  );
};

interface DeleteDialogProps {
  asset: AssetDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** The confirmation and the removal of an asset with its files (spec 9.4). */
const DeleteDialog = ({ asset, open, onOpenChange }: DeleteDialogProps) => {
  const t = useTranslate();
  const { del } = useFetchClient();
  const { toggleNotification } = useNotification();
  const navigate = useNavigate();
  const [deleting, setDeleting] = useState(false);

  const remove = async () => {
    setDeleting(true);
    try {
      await del(assetUrl(asset.id));
    } catch (err) {
      toggleNotification({ type: 'danger', message: errorMessage(err, t('delete.error')) });
      setDeleting(false);
      onOpenChange(false);
      return;
    }
    toggleNotification({ type: 'success', message: t('delete.done', { title: asset.title }) });
    navigate('..');
  };

  return (
    // The dialog stays until the server has answered.
    <Dialog.Root open={open} onOpenChange={(next: boolean) => !deleting && onOpenChange(next)}>
      <Dialog.Content>
        <Dialog.Header>{t('delete.title')}</Dialog.Header>
        <Dialog.Body>
          <Typography>{t('delete.body', { title: asset.title })}</Typography>
        </Dialog.Body>
        <Dialog.Footer>
          <Dialog.Cancel>
            <Button variant="tertiary" fullWidth disabled={deleting}>
              {t('dialog.cancel')}
            </Button>
          </Dialog.Cancel>
          {/* Not a `Dialog.Action`, which would close the dialog at once. */}
          <Button variant="danger" fullWidth loading={deleting} onClick={() => void remove()}>
            {t('delete.button')}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
};

/** The detail view of one asset (spec 12.2). */
const AssetPage = () => {
  const t = useTranslate();
  const { id } = useParams();
  const { get } = useFetchClient();
  const { allowedActions } = useRBAC(PERMISSIONS);

  const [asset, setAsset] = useState<AssetDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Raised to read the asset again. */
  const [version, setVersion] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const fallback = t('asset.error');

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Kept over a failed request, so that polling outlasts it.
    let polling = false;

    const load = async () => {
      try {
        const { data } = await get<{ data: AssetDetail }>(assetUrl(Number(id)));
        if (stopped) return;
        setAsset(data.data);
        setError(null);
        // Also while the server stores an uploaded master, which ends without a job (D22).
        polling =
          data.data.status === 'uploading' || data.data.jobs.some((job) => isJobActive(job.status));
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
  }, [get, id, fallback, version]);

  const reload = () => setVersion((value) => value + 1);
  const preview = useMemo(() => previewOptions(asset?.variants ?? []), [asset?.variants]);
  const title = asset?.title ?? t('asset.title');
  const badge = asset && assetStatus(asset.status, asset.sourceFileId !== null && !asset.noMaster);

  return (
    <>
      <Page.Title>{title}</Page.Title>
      <Layouts.Root>
        <Layouts.Header
          title={title}
          navigationAction={
            <Link tag={RouterLink} to=".." startIcon={<ArrowLeft />}>
              {t('asset.back')}
            </Link>
          }
          secondaryAction={
            badge && <ToneBadge tone={badge.tone}>{t(`status.${badge.label}`)}</ToneBadge>
          }
          primaryAction={
            asset &&
            allowedActions.canManage && (
              <Button
                variant="danger-light"
                startIcon={<Trash />}
                onClick={() => setConfirming(true)}
              >
                {t('delete.button')}
              </Button>
            )
          }
        />
        <Layouts.Content>
          <Flex direction="column" alignItems="stretch" gap={4}>
            {error && (
              <Typography textColor="danger600" role="alert">
                {error}
              </Typography>
            )}
            {!asset && !error && (
              <Flex justifyContent="center" padding={8}>
                <Loader>{t('asset.loading')}</Loader>
              </Flex>
            )}
            {asset && (
              <>
                <Master
                  asset={asset}
                  action={
                    allowedActions.canManage && (
                      <ReplaceMaster
                        assetId={asset.id}
                        title={asset.title}
                        disabled={asset.jobs.some((job) => isJobActive(job.status))}
                        onChanged={reload}
                      />
                    )
                  }
                />
                <Panel title={t('assetSettings.title')}>
                  <EncodingSettings
                    asset={asset}
                    canManage={Boolean(allowedActions.canManage)}
                    onSaved={setAsset}
                  />
                </Panel>
                {preview.length > 0 && (
                  <Panel title={t('preview.title')}>
                    <ScrubPreview options={preview} posterUrl={asset.posterUrl} />
                  </Panel>
                )}
                <Panel title={t('copy.title')}>
                  <CopyField copy={asset.copy} />
                </Panel>
                <Panel
                  title={t('variants.title')}
                  action={
                    allowedActions.canManage && <EncodeActions asset={asset} onChanged={reload} />
                  }
                >
                  <VariantsTable variants={asset.variants} diff={asset.diff} />
                </Panel>
                <Panel title={t('jobs.title')}>
                  <JobsPanel
                    jobs={asset.jobs}
                    canManage={Boolean(allowedActions.canManage)}
                    onChanged={reload}
                  />
                </Panel>
                {/* Not in the header, which mounts its actions anew when it turns sticky. */}
                {allowedActions.canManage && (
                  <DeleteDialog asset={asset} open={confirming} onOpenChange={setConfirming} />
                )}
              </>
            )}
          </Flex>
        </Layouts.Content>
      </Layouts.Root>
    </>
  );
};

export default AssetPage;
