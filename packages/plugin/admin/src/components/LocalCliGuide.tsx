import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Box,
  Button,
  Divider,
  Flex,
  LinkButton,
  Modal,
  Tabs,
  Typography,
} from '@strapi/design-system';
import {
  CheckCircle,
  Clock,
  CloudUpload,
  Download,
  ExternalLink,
  Key,
  Lightning,
} from '@strapi/icons';
import { useFetchClient } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';
import { Link as RouterLink } from 'react-router-dom';

import { STATUS_URL } from '../api';
import type { Status } from '../api';
import { getTranslation } from '../utils/getTranslation';
import {
  CLAUDE_REQUEST,
  EXIT_CODES,
  FLOW_STEPS,
  INSTALL_COMMAND,
  TOKEN_ROUTE,
  TOKEN_SNIPPETS,
  claudeBlock,
  doctorCommand,
  runCommand,
} from '../utils/localCliGuide';
import { CodeBox } from './CodeBox';
import { ToneBadge } from './ToneBadge';

const FLOW_ICONS = {
  queue: Clock,
  claim: Key,
  download: Download,
  encode: Lightning,
  upload: CloudUpload,
  publish: CheckCircle,
};

const useTranslate = () => {
  const { formatMessage } = useIntl();
  return (id: string, values?: Record<string, string | number>) =>
    formatMessage({ id: getTranslation(id) }, values);
};

/** The address of the backend as the admin knows it. */
const adminBackendUrl = () =>
  (window as { strapi?: { backendURL?: string } }).strapi?.backendURL || window.location.origin;

/**
 * The `--server` of the commands: what the server answers (`server.url` or the origin of the
 * request), and until then, or without the permission to read the status, the admin's backend.
 */
export const useServerUrl = (): string => {
  const { get } = useFetchClient();
  const [serverUrl, setServerUrl] = useState(adminBackendUrl);

  useEffect(() => {
    let stopped = false;
    get<{ data: Status }>(STATUS_URL)
      .then(({ data }) => {
        if (!stopped && data.data.serverUrl) setServerUrl(data.data.serverUrl);
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, [get]);

  return serverUrl;
};

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <Flex direction="column" alignItems="stretch" gap={3}>
    <Typography variant="sigma" textColor="neutral600" tag="h3">
      {title}
    </Typography>
    {children}
  </Flex>
);

interface StepProps {
  number: number;
  title: string;
  text: string;
  children?: ReactNode;
}

const SetupStep = ({ number, title, text, children }: StepProps) => (
  <Flex alignItems="flex-start" gap={3}>
    <Flex
      justifyContent="center"
      shrink={0}
      width="2.4rem"
      height="2.4rem"
      background="primary100"
      borderColor="primary200"
      style={{ borderRadius: '50%' }}
    >
      <Typography variant="pi" fontWeight="bold" textColor="primary600">
        {number}
      </Typography>
    </Flex>
    <Flex direction="column" alignItems="stretch" gap={2} flex="1" minWidth={0}>
      <Flex direction="column" alignItems="stretch">
        <Typography fontWeight="bold">{title}</Typography>
        <Typography textColor="neutral600">{text}</Typography>
      </Flex>
      {children}
    </Flex>
  </Flex>
);

interface Props {
  /** The `--server` of the commands. */
  serverUrl: string;
  /** The job the guide was opened from; its id goes into the run command. */
  jobId?: number;
}

/** How the `local-cli` mode works and how to use it (D21). */
export const LocalCliGuide = ({ serverUrl, jobId }: Props) => {
  const t = useTranslate();

  return (
    <Flex direction="column" alignItems="stretch" gap={6}>
      <Section title={t('guide.flow.title')}>
        <Typography>{t('guide.flow.why')}</Typography>
        <Box
          tag="ol"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(22rem, 100%), 1fr))',
            gap: '0.8rem',
            margin: 0,
            padding: 0,
            listStyle: 'none',
          }}
        >
          {FLOW_STEPS.map(({ id, where }, index) => {
            const Icon = FLOW_ICONS[id];
            const onServer = where === 'server';
            return (
              <Box
                key={id}
                tag="li"
                padding={3}
                background="neutral100"
                borderColor="neutral200"
                hasRadius
              >
                <Flex direction="column" alignItems="stretch" gap={2}>
                  <Flex justifyContent="space-between" gap={2}>
                    <Flex
                      justifyContent="center"
                      shrink={0}
                      width="3.2rem"
                      height="3.2rem"
                      background={onServer ? 'secondary100' : 'primary100'}
                      color={onServer ? 'secondary600' : 'primary600'}
                      hasRadius
                    >
                      <Icon aria-hidden />
                    </Flex>
                    <ToneBadge
                      size="S"
                      tone={onServer ? 'secondary' : 'primary'}
                      style={{ whiteSpace: 'nowrap' }}
                    >
                      {t(`guide.where.${where}`)}
                    </ToneBadge>
                  </Flex>
                  <Typography fontWeight="bold">{`${index + 1}. ${t(`guide.flow.${id}`)}`}</Typography>
                  <Typography variant="pi" textColor="neutral600">
                    {t(`guide.flow.${id}.text`)}
                  </Typography>
                </Flex>
              </Box>
            );
          })}
        </Box>
      </Section>
      <Divider />
      <Section title={t('guide.setup.title')}>
        <SetupStep number={1} title={t('guide.setup.install')} text={t('guide.setup.install.text')}>
          <CodeBox name={t('guide.command.install')} value={INSTALL_COMMAND} />
        </SetupStep>
        <SetupStep number={2} title={t('guide.setup.token')} text={t('guide.setup.token.text')}>
          <Flex>
            {/* In a new tab: the guide stays open next to the token form. */}
            <LinkButton
              tag={RouterLink}
              to={TOKEN_ROUTE}
              target="_blank"
              variant="secondary"
              size="S"
              endIcon={<ExternalLink />}
            >
              {t('guide.setup.token.button')}
            </LinkButton>
          </Flex>
        </SetupStep>
        <SetupStep number={3} title={t('guide.setup.secret')} text={t('guide.setup.secret.text')}>
          <Tabs.Root variant="simple" defaultValue={TOKEN_SNIPPETS[0].id}>
            <Tabs.List aria-label={t('guide.token.tabs')}>
              {TOKEN_SNIPPETS.map(({ id }) => (
                <Tabs.Trigger key={id} value={id}>
                  {t(`guide.token.${id}`)}
                </Tabs.Trigger>
              ))}
            </Tabs.List>
            {TOKEN_SNIPPETS.map(({ id, value }) => (
              <Tabs.Content key={id} value={id}>
                <Flex direction="column" alignItems="stretch" gap={2} paddingTop={2}>
                  {id === 'claude' && (
                    <Typography variant="pi" textColor="neutral600">
                      {t('guide.token.claude.text')}
                    </Typography>
                  )}
                  <CodeBox name={t('guide.command.token')} value={value} />
                </Flex>
              </Tabs.Content>
            ))}
          </Tabs.Root>
        </SetupStep>
        <SetupStep number={4} title={t('guide.setup.check')} text={t('guide.setup.check.text')}>
          <CodeBox name={t('guide.command.doctor')} value={doctorCommand(serverUrl)} />
        </SetupStep>
      </Section>
      <Divider />
      <Section title={t('guide.run.title')}>
        <Typography>{t('guide.run.text')}</Typography>
        <CodeBox name={t('guide.command.run')} value={runCommand(serverUrl, jobId)} />
        <Typography>{t('guide.run.resume')}</Typography>
        <Box borderColor="neutral200" hasRadius overflow="hidden">
          {EXIT_CODES.map(({ code, tone }, index) => (
            <Flex
              key={code}
              gap={3}
              paddingTop={2}
              paddingBottom={2}
              paddingLeft={3}
              paddingRight={3}
              background={index % 2 ? 'neutral0' : 'neutral100'}
            >
              <Flex shrink={0} width="4.8rem">
                <ToneBadge tone={tone} aria-label={t('guide.exit.code', { code })}>
                  {code}
                </ToneBadge>
              </Flex>
              <Box shrink={0} width="12rem">
                <Typography fontWeight="bold">{t(`guide.exit.${code}`)}</Typography>
              </Box>
              <Typography textColor="neutral600">{t(`guide.exit.${code}.action`)}</Typography>
            </Flex>
          ))}
        </Box>
      </Section>
      <Divider />
      <Section title={t('guide.claude.title')}>
        <Typography>{t('guide.claude.text')}</Typography>
        <CodeBox name={t('guide.claude.block')} value={claudeBlock(serverUrl)} />
        <Typography>{t('guide.claude.ask', { request: CLAUDE_REQUEST })}</Typography>
      </Section>
    </Flex>
  );
};

interface ModalProps extends Props {
  onClose: () => void;
}

/** The guide next to a job's run command. */
export const LocalCliGuideModal = ({ onClose, ...props }: ModalProps) => {
  const t = useTranslate();

  return (
    <Modal.Root
      open
      onOpenChange={(open: boolean) => {
        if (!open) onClose();
      }}
    >
      <Modal.Content>
        <Modal.Header closeLabel={t('dialog.close')}>
          <Modal.Title>{t('guide.modal.title')}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <LocalCliGuide {...props} />
        </Modal.Body>
        <Modal.Footer>
          <Button variant="tertiary" onClick={onClose}>
            {t('dialog.close')}
          </Button>
        </Modal.Footer>
      </Modal.Content>
    </Modal.Root>
  );
};
