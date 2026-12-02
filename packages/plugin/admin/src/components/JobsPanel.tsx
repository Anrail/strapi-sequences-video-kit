import { useState } from 'react';
import {
  Badge,
  Box,
  Button,
  Flex,
  ProgressBar,
  TextButton,
  Typography,
} from '@strapi/design-system';
import { Question } from '@strapi/icons';
import { useFetchClient, useNotification } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { errorMessage, jobCancelUrl, jobRetryUrl } from '../api';
import type { Job } from '../api';
import { DATE_TIME, canRetry, isJobActive, jobProgress, jobTone } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';
import { serverUrlOf } from '../utils/localCliGuide';
import { CodeBox } from './CodeBox';
import { ToneBadge } from './ToneBadge';
import { LocalCliGuideModal } from './LocalCliGuide';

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
  /** The job whose guide is open, with the server address of its run command. */
  const [guide, setGuide] = useState<{ jobId: number; serverUrl: string } | null>(null);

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

  const dateOf = (value: string | null) => (value ? formatDate(value, DATE_TIME) : '—');

  if (jobs.length === 0) {
    return <Typography textColor="neutral600">{t('jobs.empty')}</Typography>;
  }

  return (
    <>
      <Box borderColor="neutral200" hasRadius overflow="hidden">
        {jobs.map((job, index) => {
          const active = isJobActive(job.status);
          const { percent, stage } = jobProgress(job);
          const status = t(`jobs.status.${job.status}`);

          return (
            <Box
              key={job.id}
              paddingTop={3}
              paddingBottom={3}
              paddingLeft={4}
              paddingRight={4}
              // A line between the rows, as in a table.
              {...(index > 0 && {
                borderColor: 'neutral200',
                borderStyle: 'solid',
                borderWidth: '1px 0 0 0',
              })}
            >
              <Flex direction="column" alignItems="stretch" gap={2}>
                <Flex justifyContent="space-between" gap={3}>
                  <Flex gap={2} wrap="wrap" minWidth={0}>
                    <Typography fontWeight="bold">
                      {t('jobs.name', { id: String(job.id) })}
                    </Typography>
                    <ToneBadge tone={jobTone(job.status)}>{status}</ToneBadge>
                    {job.mode && job.mode !== 'server' && <Badge>{t(`mode.${job.mode}`)}</Badge>}
                    <Typography variant="pi" textColor="neutral600">
                      {[
                        t('jobs.attempts', { count: job.attempts }),
                        ...(job.claimedBy ? [t('jobs.claimedBy', { worker: job.claimedBy })] : []),
                        t('jobs.started', { date: dateOf(job.startedAt) }),
                        t('jobs.finished', { date: dateOf(job.finishedAt) }),
                      ].join(' · ')}
                    </Typography>
                  </Flex>
                  {canManage && canRetry(job.status) && (
                    <Button
                      variant="secondary"
                      size="S"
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
                      size="S"
                      loading={pending === job.id}
                      disabled={pending !== null}
                      onClick={() => void act(job.id, jobCancelUrl(job.id))}
                    >
                      {t('jobs.cancel')}
                    </Button>
                  )}
                </Flex>
                {job.runCommand && (
                  <Flex gap={4} wrap="wrap">
                    <Box flex="1" minWidth="28rem">
                      <CodeBox name={t('jobs.runCommand')} value={job.runCommand} />
                    </Box>
                    <TextButton
                      startIcon={<Question />}
                      onClick={() =>
                        setGuide({
                          jobId: job.id,
                          serverUrl: serverUrlOf(job.runCommand!) ?? window.location.origin,
                        })
                      }
                    >
                      {t('jobs.howItWorks')}
                    </TextButton>
                  </Flex>
                )}
                {active && (
                  <Flex gap={3}>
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
      </Box>
      {guide && <LocalCliGuideModal {...guide} onClose={() => setGuide(null)} />}
    </>
  );
};
