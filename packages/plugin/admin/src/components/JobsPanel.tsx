import { useState } from 'react';
import {
  Badge,
  Box,
  Button,
  Flex,
  IconButton,
  ProgressBar,
  Typography,
} from '@strapi/design-system';
import { Duplicate } from '@strapi/icons';
import { useFetchClient, useNotification } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { errorMessage, jobCancelUrl, jobRetryUrl } from '../api';
import type { Job } from '../api';
import { DATE_TIME, canRetry, isJobActive, jobProgress, jobTone } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';

interface Props {
  jobs: Job[];
  canManage: boolean;
  /** Called after an action, to read the asset again. */
  onChanged: () => void;
}

/** The latest jobs of an asset with their progress, log tail and actions (spec 12.2). */
export const JobsPanel = ({ jobs, canManage, onChanged }: Props) => {
  const { formatMessage, formatDate } = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const { post } = useFetchClient();
  const { toggleNotification } = useNotification();
  /** The job whose action is running. */
  const [pending, setPending] = useState<number | null>(null);

  const act = async (id: number, url: string) => {
    setPending(id);
    try {
      await post(url, {});
    } catch (err) {
      toggleNotification({ type: 'danger', message: errorMessage(err, t('jobs.actionError')) });
    }
    setPending(null);
    // After a failure too: the job may have changed meanwhile.
    onChanged();
  };

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toggleNotification({
        type: 'success',
        message: t('copy.done', { name: t('jobs.runCommand') }),
      });
    } catch {
      toggleNotification({ type: 'danger', message: t('copy.error') });
    }
  };

  const dateOf = (value: string | null) => (value ? formatDate(value, DATE_TIME) : '—');

  if (jobs.length === 0) {
    return <Typography textColor="neutral600">{t('jobs.empty')}</Typography>;
  }

  return (
    <Flex direction="column" alignItems="stretch" gap={4}>
      {jobs.map((job) => {
        const active = isJobActive(job.status);
        const { percent, stage } = jobProgress(job);
        const status = t(`jobs.status.${job.status}`);

        return (
          <Box key={job.id} padding={4} borderColor="neutral200" hasRadius>
            <Flex direction="column" alignItems="stretch" gap={2}>
              <Flex justifyContent="space-between" gap={3} wrap="wrap">
                <Flex gap={3}>
                  <Typography fontWeight="bold">
                    {t('jobs.name', { id: String(job.id) })}
                  </Typography>
                  <Badge variant={jobTone(job.status)}>{status}</Badge>
                  {job.mode && job.mode !== 'server' && (
                    <Badge variant="neutral">{t(`mode.${job.mode}`)}</Badge>
                  )}
                </Flex>
                {canManage && canRetry(job.status) && (
                  <Button
                    variant="secondary"
                    loading={pending === job.id}
                    disabled={pending !== null}
                    onClick={() => void act(job.id, jobRetryUrl(job.id))}
                  >
                    {t('jobs.retry')}
                  </Button>
                )}
                {canManage && active && (
                  <Button
                    variant="danger-light"
                    loading={pending === job.id}
                    disabled={pending !== null}
                    onClick={() => void act(job.id, jobCancelUrl(job.id))}
                  >
                    {t('jobs.cancel')}
                  </Button>
                )}
              </Flex>
              <Typography variant="pi" textColor="neutral600">
                {[
                  t('jobs.attempts', { count: job.attempts }),
                  ...(job.claimedBy ? [t('jobs.claimedBy', { worker: job.claimedBy })] : []),
                  t('jobs.started', { date: dateOf(job.startedAt) }),
                  t('jobs.finished', { date: dateOf(job.finishedAt) }),
                ].join(' · ')}
              </Typography>
              {job.runCommand && (
                <Flex direction="column" alignItems="stretch" gap={1}>
                  <Flex alignItems="flex-start" gap={3}>
                    <Box flex="1" minWidth={0} padding={2} background="neutral100" hasRadius>
                      <Typography
                        textColor="neutral800"
                        style={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}
                      >
                        {job.runCommand}
                      </Typography>
                    </Box>
                    <IconButton
                      label={t('copy.button', { name: t('jobs.runCommand') })}
                      onClick={() => void copy(job.runCommand!)}
                    >
                      <Duplicate />
                    </IconButton>
                  </Flex>
                  <Typography variant="pi" textColor="neutral600">
                    {t('jobs.runHint')}
                  </Typography>
                </Flex>
              )}
              {active && (
                <Flex direction="column" alignItems="stretch" gap={1}>
                  <ProgressBar value={percent} aria-label={t('jobs.progress')} />
                  <Typography variant="pi" textColor="neutral600">
                    {`${percent}% · ${stage ?? status}`}
                  </Typography>
                </Flex>
              )}
              {job.error && (
                <Typography textColor="danger600" style={{ overflowWrap: 'anywhere' }}>
                  {job.error}
                </Typography>
              )}
              {job.logTail && (
                <details>
                  <summary style={{ cursor: 'pointer' }}>
                    <Typography variant="pi">{t('jobs.log')}</Typography>
                  </summary>
                  <Box marginTop={2} padding={3} background="neutral100" hasRadius>
                    <Typography
                      tag="pre"
                      variant="pi"
                      textColor="neutral800"
                      style={{
                        display: 'block',
                        fontFamily: 'monospace',
                        maxHeight: '24rem',
                        overflow: 'auto',
                      }}
                    >
                      {job.logTail}
                    </Typography>
                  </Box>
                </details>
              )}
            </Flex>
          </Box>
        );
      })}
    </Flex>
  );
};
