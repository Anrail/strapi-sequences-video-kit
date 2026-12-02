import { useEffect, useState } from 'react';
import { Button, Flex, Typography } from '@strapi/design-system';
import { useFetchClient, useNotification } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { assetUrl, errorMessage } from '../api';
import type { AssetDetail } from '../api';
import { frameCount, toForm, toValues, validateEncoding } from '../utils/encodingForm';
import type { EncodingForm } from '../utils/encodingForm';
import { getTranslation } from '../utils/getTranslation';
import { EncodingSettingsFields } from './EncodingSettingsFields';

interface Props {
  asset: AssetDetail;
  canManage: boolean;
  /** Called with the asset as it is after a save. */
  onSaved: (asset: AssetDetail) => void;
}

/** The encoding settings of one asset (D22); saving them queues nothing. */
export const EncodingSettings = ({ asset, canManage, onSaved }: Props) => {
  const { formatMessage, formatNumber } = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const { get, put } = useFetchClient();
  const { toggleNotification } = useNotification();

  const { kind, defaults, probe } = asset;
  const { presets } = defaults;
  const { ladder } = defaults.stream;
  const formOf = (saved: Parameters<typeof toForm>[0]) => toForm(saved, presets, ladder);
  /** What the server holds; a poll that brings the same leaves the form alone. */
  const stored = JSON.stringify([asset.presetIds, asset.overrides, defaults]);
  const [form, setForm] = useState<EncodingForm>(() => formOf(asset));
  const [saving, setSaving] = useState(false);
  /** Why the server rejected the last save. */
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setForm(formOf(asset));
    setError(null);
    // `stored` stands for the three values it is made of.
  }, [stored]);

  const errors = validateEncoding(form, presets, kind);
  const values = toValues(form, presets, kind);
  const dirty = JSON.stringify(values) !== JSON.stringify(toValues(formOf(asset), presets, kind));
  const empty = JSON.stringify(values) === JSON.stringify({ presetIds: null, overrides: {} });
  const outdated = asset.diff.missing.length + asset.diff.stale.length;

  const change = (next: EncodingForm) => {
    setForm(next);
    setError(null);
  };

  /** Every field back to its default; a locked frame rate stays, since it cannot change. */
  const reset = () => {
    const cleared = formOf({ presetIds: null, overrides: null });
    change(asset.fpsLocked ? { ...cleared, fps: form.fps } : cleared);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      // A stream has no presets of its own.
      await put(assetUrl(asset.id), kind === 'sequence' ? values : { overrides: values.overrides });
      const { data } = await get<{ data: AssetDetail }>(assetUrl(asset.id));
      const { diff } = data.data;
      const count = diff.missing.length + diff.stale.length;
      toggleNotification({
        type: 'success',
        message: data.data.outdated
          ? t('assetSettings.savedOutdated', { count })
          : t('assetSettings.saved'),
      });
      onSaved(data.data);
    } catch (err) {
      setError(errorMessage(err, t('assetSettings.saveError')));
    }
    setSaving(false);
  };

  const decimal = (value: number) => formatNumber(value, { maximumFractionDigits: 2 });
  const count = asset.fpsLocked
    ? asset.fps !== null && asset.frames !== null && { fps: asset.fps, frames: asset.frames }
    : // A stream has no frame count: HLS plays by time.
      kind === 'sequence' && probe && frameCount(probe, form.fps, defaults.fps);
  const frames =
    probe && count
      ? t(
          // The master is slower than what was asked for.
          !asset.fpsLocked && count.fps < Number(form.fps.trim() || defaults.fps)
            ? 'assetSettings.framesCapped'
            : 'assetSettings.frames',
          { duration: decimal(probe.duration), fps: decimal(count.fps), frames: count.frames }
        )
      : null;

  return (
    <Flex direction="column" alignItems="stretch" gap={5}>
      <Typography variant="pi" textColor="neutral600">
        {t('assetSettings.note')}
      </Typography>
      <EncodingSettingsFields
        kind={kind}
        form={form}
        defaults={defaults}
        errors={errors}
        disabled={!canManage || saving}
        lockedFps={asset.fpsLocked ? asset.fps : null}
        frames={frames}
        onChange={change}
      />
      {asset.outdated && !dirty && (
        <Typography textColor="warning700">
          {t('assetSettings.outdated', { count: outdated })}
        </Typography>
      )}
      {error && (
        <Typography textColor="danger600" role="alert">
          {error}
        </Typography>
      )}
      {canManage && (
        <Flex justifyContent="flex-end" gap={2}>
          <Button variant="tertiary" disabled={saving || empty} onClick={reset}>
            {t('assetSettings.reset')}
          </Button>
          <Button
            loading={saving}
            disabled={!dirty || Object.keys(errors).length > 0}
            onClick={() => void save()}
          >
            {t('assetSettings.save')}
          </Button>
        </Flex>
      )}
    </Flex>
  );
};
