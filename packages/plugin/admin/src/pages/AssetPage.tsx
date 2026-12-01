import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Badge, Box, Button, Dialog, Flex, Link, Loader, Typography } from '@strapi/design-system';
import { ArrowLeft, Images, Trash } from '@strapi/icons';
import { Layouts, Page, useFetchClient, useNotification, useRBAC } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';

import { ACTION_MANAGE, assetUrl, errorMessage } from '../api';
import type { AssetDetail } from '../api';
import { CopyField } from '../components/CopyField';
import { EncodeActions } from '../components/EncodeActions';
import { JobsPanel } from '../components/JobsPanel';
import { ScrubPreview } from '../components/ScrubPreview';
import { ReplaceMaster } from '../components/ReplaceMaster';
import { VariantsTable } from '../components/VariantsTable';
import { formatDimensions, isJobActive, statusTone } from '../utils/format';
import { previewOptions } from '../utils/preview';
import { getTranslation } from '../utils/getTranslation';

const POLL_MS = 3000;
const PERMISSIONS = [{ action: ACTION_MANAGE, subject: null }];

const useTranslate = () => {
  const { formatMessage } = useIntl();
  return (id: string, values?: Record<string, string>) =>
    formatMessage({ id: getTranslation(id) }, values);
};

const Panel = ({ title, children }: { title: string; children: ReactNode }) => (
  <Box padding={6} background="neutral0" shadow="tableShadow" hasRadius>
    <Flex direction="column" alignItems="stretch" gap={4}>
      <Typography variant="delta" tag="h2">
        {title}
      </Typography>
      {children}
    </Flex>
  </Box>
);

/** The poster and the facts of the master. */
const Master = ({ asset }: { asset: AssetDetail }) => {
  const t = useTranslate();
  const { formatNumber } = useIntl();
  const { probe, posterUrl, noMaster } = asset;
  const decimal = (value: number) => formatNumber(value, { maximumFractionDigits: 2 });

  const facts = [
    { name: 'size', value: formatDimensions(probe?.width, probe?.height) },
    { name: 'fps', value: probe ? decimal(probe.fps) : '—' },
    {
      name: 'duration',
      value: probe ? t('asset.seconds', { seconds: decimal(probe.duration) }) : '—',
    },
  ];

  return (
    <Flex alignItems="flex-start" gap={6} wrap="wrap">
      <Flex
        justifyContent="center"
        background="neutral150"
        width="32rem"
        height="18rem"
        overflow="hidden"
        hasRadius
      >
        {posterUrl ? (
          <img
            src={posterUrl}
            alt={t('asset.poster')}
            style={{ width: '100%', height: '100%', objectFit: 'contain' }}
          />
        ) : (
          <Images role="img" aria-label={t('asset.noPoster')} width="3.2rem" height="3.2rem" />
        )}
      </Flex>
      <Flex direction="column" alignItems="flex-start" gap={3}>
        {facts.map(({ name, value }) => (
          <Flex key={name} gap={3}>
            <Box width="12rem">
              <Typography fontWeight="bold">{t(`asset.${name}`)}</Typography>
            </Box>
            <Typography>{value}</Typography>
          </Flex>
        ))}
        {noMaster && (
          <Typography textColor="warning700" role="alert">
            {t('asset.noMaster')}
          </Typography>
        )}
      </Flex>
    </Flex>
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
        polling = data.data.jobs.some((job) => isJobActive(job.status));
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

  const preview = useMemo(() => previewOptions(asset?.variants ?? []), [asset?.variants]);
  const title = asset?.title ?? t('asset.title');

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
            asset && <Badge variant={statusTone(asset.status)}>{t(`status.${asset.status}`)}</Badge>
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
          <Flex direction="column" alignItems="stretch" gap={6}>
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
                <Panel title={t('asset.master')}>
                  <Master asset={asset} />
                  {allowedActions.canManage && (
                    <Flex alignItems="flex-start">
                      <ReplaceMaster
                        assetId={asset.id}
                        title={asset.title}
                        disabled={asset.jobs.some((job) => isJobActive(job.status))}
                        onChanged={() => setVersion((value) => value + 1)}
                      />
                    </Flex>
                  )}
                </Panel>
                {preview.length > 0 && (
                  <Panel title={t('preview.title')}>
                    <ScrubPreview options={preview} posterUrl={asset.posterUrl} />
                  </Panel>
                )}
                <Panel title={t('variants.title')}>
                  {allowedActions.canManage && (
                    <EncodeActions
                      asset={asset}
                      onChanged={() => setVersion((value) => value + 1)}
                    />
                  )}
                  <VariantsTable variants={asset.variants} diff={asset.diff} />
                </Panel>
                <Panel title={t('copy.title')}>
                  <CopyField copy={asset.copy} />
                </Panel>
                <Panel title={t('jobs.title')}>
                  <JobsPanel
                    jobs={asset.jobs}
                    canManage={Boolean(allowedActions.canManage)}
                    onChanged={() => setVersion((value) => value + 1)}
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
