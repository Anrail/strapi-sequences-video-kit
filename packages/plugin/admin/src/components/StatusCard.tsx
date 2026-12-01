import { useEffect, useState } from 'react';
import { Box, Flex, Loader, Typography } from '@strapi/design-system';
import { CheckCircle, CrossCircle } from '@strapi/icons';
import { useFetchClient } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { STATUS_URL, errorMessage } from '../api';
import type { Status } from '../api';
import { DATE_TIME, formatBytes } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';

const ENCODERS = ['libx264', 'libx265', 'aac'] as const;

type Translate = (id: string, values?: Record<string, string>) => string;

interface Check {
  name: string;
  ok: boolean;
  detail: string;
  /** Shown when the check fails. */
  reason?: string;
}

const checksOf = (status: Status, t: Translate, time: (value: string) => string): Check[] => {
  const { processor, ffmpeg, ffprobe, encoders, workDir, sizeLimit, maxMasterBytes } = status;
  const { protocol } = processor;
  const missing = ENCODERS.filter((name) => !encoders[name]);
  const sizes = {
    largest: formatBytes(Math.min(sizeLimit, maxMasterBytes)),
    sizeLimit: formatBytes(sizeLimit),
    maxMaster: formatBytes(maxMasterBytes),
  };
  const freeSpace =
    workDir.freeBytes === undefined
      ? []
      : [t('status.freeSpace', { size: formatBytes(workDir.freeBytes) })];

  return [
    {
      name: 'processor',
      ok: processor.ok,
      detail: [processor.version, processor.command.join(' ')].filter(Boolean).join(' · '),
      reason: processor.error,
    },
    {
      name: 'protocol',
      ok: status.protocolOk,
      detail: protocol ? `${protocol.min}–${protocol.max}` : '',
      reason: t(protocol ? 'status.protocolMismatch' : 'status.protocolUnknown'),
    },
    ...(['ffmpeg', 'ffprobe'] as const).map((name) => {
      const tool = name === 'ffmpeg' ? ffmpeg : ffprobe;
      return {
        name,
        ok: tool.ok,
        detail: tool.version ?? '',
        reason: t('status.toolMissing', { name }),
      };
    }),
    {
      name: 'encoders',
      ok: missing.length === 0,
      detail: ENCODERS.filter((name) => encoders[name]).join(', '),
      reason: missing.map((name) => t('status.toolMissing', { name })).join(', '),
    },
    {
      name: 'workDir',
      ok: workDir.ok,
      detail: [workDir.path ?? t('status.notSet'), ...freeSpace].join(' · '),
      reason: workDir.reason,
    },
    {
      // Informational: the smaller of the two limits is the largest master accepted.
      name: 'sizeLimit',
      ok: true,
      detail: t('status.sizes', sizes),
    },
    { name: 'provider', ok: true, detail: status.provider },
    { name: 'processorMode', ok: true, detail: status.processorMode },
    {
      // Informational: never fails the card.
      name: 'lastWorker',
      ok: true,
      detail: status.lastWorker
        ? t('status.lastWorker', {
            id: status.lastWorker.processorId,
            version: status.lastWorker.processor,
            time: time(status.lastWorker.at),
          })
        : t('status.noWorker'),
    },
  ];
};

/** One row per check of `GET /status` (spec 12.1). */
export const StatusCard = () => {
  const { formatMessage, formatDate } = useIntl();
  const t: Translate = (id, values) => formatMessage({ id: getTranslation(id) }, values);
  const { get } = useFetchClient();

  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fallback = t('status.error');

  useEffect(() => {
    let stopped = false;
    get<{ data: Status }>(STATUS_URL)
      .then(({ data }) => {
        if (!stopped) setStatus(data.data);
      })
      .catch((err: unknown) => {
        if (!stopped) setError(errorMessage(err, fallback));
      });
    return () => {
      stopped = true;
    };
  }, [get, fallback]);

  return (
    <Box padding={6} background="neutral0" shadow="tableShadow" hasRadius>
      <Flex direction="column" alignItems="stretch" gap={4}>
        <Typography variant="delta" tag="h2">
          {t('status.title')}
        </Typography>
        {error && (
          <Typography textColor="danger600" role="alert">
            {error}
          </Typography>
        )}
        {!status && !error && <Loader small>{t('status.loading')}</Loader>}
        {status &&
          checksOf(status, t, (value) => formatDate(value, DATE_TIME)).map(({ name, ok, detail, reason }) => {
            const Mark = ok ? CheckCircle : CrossCircle;
            return (
              <Flex key={name} alignItems="flex-start" gap={3}>
                <Mark
                  fill={ok ? 'success600' : 'danger600'}
                  role="img"
                  aria-label={t(ok ? 'status.ok' : 'status.fail')}
                />
                <Box width="18rem" shrink={0}>
                  <Typography fontWeight="bold">{t(`check.${name}`)}</Typography>
                </Box>
                <Flex direction="column" alignItems="flex-start" gap={1} minWidth={0}>
                  {detail && <Typography style={{ overflowWrap: 'anywhere' }}>{detail}</Typography>}
                  {!ok && reason && (
                    <Typography textColor="danger600" style={{ overflowWrap: 'anywhere' }}>
                      {reason}
                    </Typography>
                  )}
                </Flex>
              </Flex>
            );
          })}
      </Flex>
    </Box>
  );
};
