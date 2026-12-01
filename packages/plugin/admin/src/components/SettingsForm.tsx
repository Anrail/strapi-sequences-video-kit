import { useEffect, useState } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
import {
  Box,
  Button,
  Field,
  Flex,
  Loader,
  Radio,
  TextInput,
  Typography,
} from '@strapi/design-system';
import { useFetchClient, useNotification } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { BULK_ENCODE_URL, SETTINGS_IMPACT_URL, SETTINGS_URL, errorMessage } from '../api';
import type { BulkEncodeResult, Impact, ProcessorMode, Settings } from '../api';
import { getTranslation } from '../utils/getTranslation';
import { AVAILABLE_MODES, toForm, toSettings, validateForm } from '../utils/settingsForm';
import type { SettingsForm as FormState } from '../utils/settingsForm';
import { ImpactDialog } from './ImpactDialog';
import { PresetsEditor } from './PresetsEditor';
import { SnippetEditor } from './SnippetEditor';

const MODES: ProcessorMode[] = ['server', 'local-cli', 'remote'];
const HOWTO_STEPS = ['token', 'actions', 'secret', 'install', 'run'] as const;
const SNIPPETS = ['sequence', 'stream'] as const;

const useTranslate = () => {
  const { formatMessage } = useIntl();
  return (id: string, values?: Record<string, string | number>) =>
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

interface TextFieldProps {
  name: string;
  label: string;
  value: string;
  error?: string;
  disabled: boolean;
  onChange: (value: string) => void;
}

const TextField = ({ name, label, value, error, disabled, onChange }: TextFieldProps) => (
  <Box width="24rem">
    <Field.Root name={name} error={error}>
      <Field.Label>{label}</Field.Label>
      <TextInput
        inputMode="numeric"
        value={value}
        disabled={disabled}
        onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value)}
      />
      <Field.Error />
    </Field.Root>
  </Box>
);

/** The editable settings of spec 3.2; read-only without the permission to save them. */
export const SettingsForm = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslate();
  const { get, put, post } = useFetchClient();
  const { toggleNotification } = useNotification();

  /** What the server holds; Reset returns to it. */
  const [saved, setSaved] = useState<Settings | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Why the server rejected the last save. */
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** The values that wait for the editor to confirm what they change. */
  const [confirm, setConfirm] = useState<{ values: Settings; impact: Impact } | null>(null);
  const fallback = t('settings.loadError');

  useEffect(() => {
    let stopped = false;
    get<{ data: Settings }>(SETTINGS_URL)
      .then(({ data }) => {
        if (stopped) return;
        setSaved(data.data);
        setForm(toForm(data.data));
      })
      .catch((err: unknown) => {
        if (!stopped) setLoadError(errorMessage(err, fallback));
      });
    return () => {
      stopped = true;
    };
  }, [get, fallback]);

  if (loadError) {
    return (
      <Panel title={t('settings.title')}>
        {/* The server answers the settings only to those who may edit them. */}
        <Typography textColor={canEdit ? 'danger600' : 'neutral600'} role="alert">
          {canEdit ? loadError : t('settings.noAccess')}
        </Typography>
      </Panel>
    );
  }

  if (!saved || !form) {
    return (
      <Panel title={t('settings.title')}>
        <Loader small>{t('settings.loading')}</Loader>
      </Panel>
    );
  }

  const errors = validateForm(form);
  const invalid = Object.keys(errors).length > 0;
  const disabled = !canEdit || saving;
  const message = (field: string) =>
    errors[field] ? t(`settings.invalid.${errors[field]}`) : undefined;

  const change = (next: FormState) => {
    setForm(next);
    setSaveError(null);
  };

  const reset = () => change(toForm(saved));

  const reject = (err: unknown) => {
    const reason = errorMessage(err, t('settings.saveError'));
    setSaveError(reason);
    toggleNotification({ type: 'danger', message: reason });
  };

  /** Queues the re-encoding that the saved settings ask for. */
  const applyToAll = async (prune: boolean) => {
    try {
      const { data } = await post<{ data: BulkEncodeResult }>(BULK_ENCODE_URL, { prune });
      const { queued, skipped } = data.data;
      toggleNotification({
        type: 'success',
        message: t('settings.applied', { queued: queued.length, skipped: skipped.length }),
      });
    } catch (err) {
      const reason = errorMessage(err, t('settings.applyError'));
      toggleNotification({ type: 'danger', message: t('settings.savedNotApplied', { reason }) });
    }
  };

  /** Saves the values; with `apply` the re-encoding is queued right after. */
  const persist = async (values: Settings, apply?: { prune: boolean }) => {
    setSaving(true);
    try {
      const { data } = await put<{ data: Settings }>(SETTINGS_URL, values);
      setSaved(data.data);
      setForm(toForm(data.data));
      if (apply) await applyToAll(apply.prune);
      else toggleNotification({ type: 'success', message: t('settings.saved') });
    } catch (err) {
      reject(err);
    }
    setConfirm(null);
    setSaving(false);
  };

  /** Asks what the values would change first; with nothing affected they are just saved. */
  const save = async () => {
    setSaving(true);
    setSaveError(null);
    const values = toSettings(form);
    try {
      const { data } = await post<{ data: Impact }>(SETTINGS_IMPACT_URL, values);
      const { toCreate, toReencode, obsolete } = data.data;
      if (toCreate + toReencode + obsolete === 0) {
        await persist(values);
        return;
      }
      setConfirm({ values, impact: data.data });
    } catch (err) {
      reject(err);
    }
    setSaving(false);
  };

  return (
    <>
      <Panel title={t('presets.title')}>
        <PresetsEditor
          form={form}
          errors={errors}
          disabled={disabled}
          canEdit={canEdit}
          onChange={change}
        />
      </Panel>
      <Panel title={t('encoding.title')}>
        <Flex alignItems="flex-start" gap={4} wrap="wrap">
          <TextField
            name="chunkBytes"
            label={t('encoding.chunk')}
            value={form.chunkKiB}
            error={message('chunkBytes')}
            disabled={disabled}
            onChange={(chunkKiB) => change({ ...form, chunkKiB })}
          />
          <TextField
            name="fallback.maxWidth"
            label={t('encoding.fallbackWidth')}
            value={form.fallback.maxWidth}
            error={message('fallback.maxWidth')}
            disabled={disabled}
            onChange={(maxWidth) => change({ ...form, fallback: { ...form.fallback, maxWidth } })}
          />
          <TextField
            name="fallback.crf"
            label={t('encoding.fallbackCrf')}
            value={form.fallback.crf}
            error={message('fallback.crf')}
            disabled={disabled}
            onChange={(crf) => change({ ...form, fallback: { ...form.fallback, crf } })}
          />
        </Flex>
      </Panel>
      <Panel title={t('snippets.title')}>
        {SNIPPETS.map((kind) => (
          <SnippetEditor
            key={kind}
            kind={kind}
            value={form.snippets[kind]}
            disabled={disabled}
            onChange={(value) => change({ ...form, snippets: { ...form.snippets, [kind]: value } })}
          />
        ))}
      </Panel>
      <Panel title={t('check.processorMode')}>
        <Radio.Group
          aria-label={t('check.processorMode')}
          value={form.processorMode}
          disabled={disabled}
          onValueChange={(processorMode: string) =>
            change({ ...form, processorMode: processorMode as ProcessorMode })
          }
        >
          {MODES.map((mode) => {
            const available = AVAILABLE_MODES.includes(mode);
            const name = t(`mode.${mode}`);
            return (
              <Radio.Item key={mode} value={mode} disabled={disabled || !available}>
                {available ? name : t('mode.later', { name })}
              </Radio.Item>
            );
          })}
        </Radio.Group>
        <Typography variant="pi" textColor="neutral600">
          {t('mode.switchNote')}
        </Typography>
        {form.processorMode === 'local-cli' && (
          <Flex direction="column" alignItems="stretch" gap={2}>
            <Typography fontWeight="bold">{t('mode.howto.title')}</Typography>
            <ol style={{ margin: 0, paddingLeft: '1.5rem' }}>
              {HOWTO_STEPS.map((step) => (
                <li key={step}>
                  <Typography>{t(`mode.howto.${step}`)}</Typography>
                </li>
              ))}
            </ol>
          </Flex>
        )}
      </Panel>
      {saveError && (
        <Typography textColor="danger600" role="alert">
          {saveError}
        </Typography>
      )}
      {canEdit && (
        <Flex justifyContent="flex-end" gap={2}>
          <Button variant="tertiary" disabled={saving} onClick={reset}>
            {t('settings.reset')}
          </Button>
          <Button loading={saving} disabled={invalid} onClick={() => void save()}>
            {t('settings.save')}
          </Button>
        </Flex>
      )}
      {confirm && (
        <ImpactDialog
          impact={confirm.impact}
          saving={saving}
          onCancel={() => setConfirm(null)}
          onSave={() => void persist(confirm.values)}
          onApply={(prune) => void persist(confirm.values, { prune })}
        />
      )}
    </>
  );
};
