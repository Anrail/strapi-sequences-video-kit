import type { ChangeEvent, ReactNode } from 'react';
import {
  Badge,
  Box,
  Checkbox,
  Field,
  Flex,
  Grid,
  SingleSelect,
  SingleSelectOption,
  TextInput,
  Toggle,
  Typography,
} from '@strapi/design-system';
import { useIntl } from 'react-intl';

import type { AssetKind, EncodingDefaults } from '../api';
import { CODECS, selectedPresets } from '../utils/encodingForm';
import type {
  EncodingErrors,
  EncodingForm,
  PresetChoice,
  RungChoice,
  StreamForm,
} from '../utils/encodingForm';
import { getTranslation } from '../utils/getTranslation';
import { rungLabel } from '../utils/stream';
import { HintList } from './HintList';

const KIB = 1024;
const PRESETS_ID = 'svk-encoding-presets';
const RUNGS_ID = 'svk-encoding-rungs';
const MODES = ['background', 'player'] as const;

interface NumberFieldProps {
  name: string;
  label: string;
  hint: string;
  value: string;
  placeholder?: string;
  error?: string;
  disabled: boolean;
  /** Between the input and the hint. */
  note?: ReactNode;
  onChange?: (value: string) => void;
}

/** A number typed as text, with its one-line explanation. */
export const NumberField = ({
  name,
  label,
  hint,
  value,
  placeholder,
  error,
  disabled,
  note,
  onChange,
}: NumberFieldProps) => (
  <Field.Root name={name} hint={hint} error={error}>
    <Field.Label>{label}</Field.Label>
    <TextInput
      inputMode="decimal"
      value={value}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(event: ChangeEvent<HTMLInputElement>) => onChange?.(event.target.value)}
    />
    {note}
    <Field.Hint />
    <Field.Error />
  </Field.Root>
);

// Not the `Table` of the design system: it moves the focus between its cells, which gets in the
// way of a table full of inputs.
const Cell = ({ children }: { children: ReactNode }) => (
  <Box
    tag="td"
    padding={2}
    borderColor="neutral150"
    borderStyle="solid"
    borderWidth="1px 0 0 0"
    style={{ verticalAlign: 'top' }}
  >
    {children}
  </Box>
);

/** As tall as an input, so that a row stays in line above an error. */
const Line = ({ children }: { children: ReactNode }) => (
  <Flex minHeight="4rem" gap={2}>
    {children}
  </Flex>
);

interface Props {
  kind: AssetKind;
  form: EncodingForm;
  /** Shown as placeholders; null when the settings cannot be read. */
  defaults: EncodingDefaults | null;
  errors: EncodingErrors;
  disabled: boolean;
  /** Two columns instead of three, for a dialog. */
  compact?: boolean;
  /** The frame rate of an asset that can no longer change it. */
  lockedFps?: number | null;
  /** The frame count the frame rate gives, under its field. */
  frames?: string | null;
  onChange: (form: EncodingForm) => void;
}

/**
 * The per-asset encoding settings (spec 3.2): the asset page and the create dialog share them.
 * An empty field is the default, which shows as its placeholder.
 */
export const EncodingSettingsFields = ({
  kind,
  form,
  defaults,
  errors,
  disabled,
  compact = false,
  lockedFps,
  frames,
  onChange,
}: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const message = (field: string) =>
    errors[field] ? t(`settings.invalid.${errors[field]}`) : undefined;
  const placeholder = (value: number | undefined) => (value === undefined ? undefined : `${value}`);
  const col = compact ? 6 : 4;
  const item = { col, s: 12, direction: 'column', alignItems: 'stretch' } as const;

  const posterTime = (
    <Grid.Item {...item}>
      <NumberField
        name="posterTime"
        label={t('assetSettings.posterTime')}
        hint={t('hint.posterTime')}
        value={form.posterTime}
        placeholder="0"
        error={message('posterTime')}
        disabled={disabled}
        onChange={(value) => onChange({ ...form, posterTime: value })}
      />
    </Grid.Item>
  );

  /** A text field of a row, with its error below it. */
  const input = (
    field: string,
    label: string,
    value: string,
    hint: number,
    off: boolean,
    change: (value: string) => void
  ) => {
    const error = message(field);
    return (
      <Flex direction="column" alignItems="flex-start" gap={1} width="8rem">
        <TextInput
          aria-label={label}
          aria-invalid={Boolean(error)}
          hasError={Boolean(error)}
          inputMode="numeric"
          value={value}
          placeholder={String(hint)}
          disabled={disabled || off}
          onChange={(event: ChangeEvent<HTMLInputElement>) => change(event.target.value)}
        />
        {error && (
          <Typography variant="pi" textColor="danger600" style={{ whiteSpace: 'normal' }}>
            {error}
          </Typography>
        )}
      </Flex>
    );
  };

  if (kind === 'stream') {
    const { stream } = form;
    const ladder = defaults?.stream.ladder ?? [];
    const patch = (change: Partial<StreamForm>) =>
      onChange({ ...form, stream: { ...stream, ...change } });
    const patchRung = (height: number, change: Partial<RungChoice>) =>
      patch({ rungs: { ...stream.rungs, [height]: { ...stream.rungs[height], ...change } } });

    return (
      <Flex direction="column" alignItems="stretch" gap={6}>
        <Grid.Root gap={4}>
          <Grid.Item {...item}>
            <Field.Root name="mode" hint={t('hint.streamMode')}>
              <Field.Label>{t('stream.mode')}</Field.Label>
              <SingleSelect
                value={stream.mode}
                disabled={disabled}
                onChange={(value: string | number) => patch({ mode: value as StreamForm['mode'] })}
              >
                {MODES.map((mode) => (
                  <SingleSelectOption key={mode} value={mode}>
                    {t(`stream.mode.${mode}`)}
                  </SingleSelectOption>
                ))}
              </SingleSelect>
              <Field.Hint />
            </Field.Root>
          </Grid.Item>
          <Grid.Item {...item}>
            <Field.Root name="audio" hint={t('hint.streamAudio')}>
              <Field.Label>{t('stream.audio')}</Field.Label>
              <Toggle
                onLabel={t('encoding.on')}
                offLabel={t('encoding.off')}
                checked={stream.audio}
                disabled={disabled}
                onChange={(event: ChangeEvent<HTMLInputElement>) =>
                  patch({ audio: event.target.checked })
                }
              />
              <Field.Hint />
            </Field.Root>
          </Grid.Item>
          {posterTime}
          <Grid.Item {...item}>
            <NumberField
              name="maxFps"
              label={t('stream.maxFps')}
              hint={t('hint.streamMaxFps')}
              value={stream.maxFps}
              placeholder={placeholder(defaults?.stream.maxFps)}
              error={message('maxFps')}
              disabled={disabled}
              onChange={(maxFps) => patch({ maxFps })}
            />
          </Grid.Item>
        </Grid.Root>

        <Flex
          direction="column"
          alignItems="stretch"
          gap={3}
          role="group"
          aria-labelledby={RUNGS_ID}
        >
          <Flex direction="column" alignItems="stretch" gap={1}>
            <Typography id={RUNGS_ID} variant="pi" fontWeight="bold" textColor="neutral800">
              {t('stream.rungs')}
            </Typography>
            <Typography variant="pi" textColor="neutral600">
              {t('hint.streamRungs')}
            </Typography>
          </Flex>
          {defaults ? (
            <>
              <Box overflow="auto">
                <Box tag="table" width="100%" style={{ borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      {['stream.rung', 'presets.crf', 'stream.maxrate'].map((column) => (
                        <Box key={column} tag="th" padding={2} style={{ textAlign: 'left' }}>
                          <Typography variant="sigma" textColor="neutral600">
                            {t(column)}
                          </Typography>
                        </Box>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {ladder.map((rung) => {
                      const choice = stream.rungs[rung.height];
                      const name = rungLabel(rung.height);

                      return (
                        <tr key={rung.height}>
                          <Cell>
                            <Line>
                              <Checkbox
                                checked={choice.on}
                                disabled={disabled}
                                onCheckedChange={(checked: boolean | 'indeterminate') =>
                                  patchRung(rung.height, { on: checked === true })
                                }
                              >
                                {name}
                              </Checkbox>
                            </Line>
                          </Cell>
                          <Cell>
                            {input(
                              `ladder.${rung.height}`,
                              t('stream.crfField', { rung: name }),
                              choice.crf,
                              rung.crf,
                              !choice.on,
                              (crf) => patchRung(rung.height, { crf })
                            )}
                          </Cell>
                          <Cell>
                            <Line>
                              <Typography textColor="neutral600">
                                {t('stream.maxrateValue', { kbps: rung.maxrateKbps })}
                              </Typography>
                            </Line>
                          </Cell>
                        </tr>
                      );
                    })}
                  </tbody>
                </Box>
              </Box>
              {errors.ladder && (
                <Typography variant="pi" textColor="danger600" role="alert">
                  {message('ladder')}
                </Typography>
              )}
              <HintList
                items={[
                  { name: t('presets.crf'), text: t('hint.streamCrf') },
                  { name: t('stream.maxrate'), text: t('hint.streamMaxrateAsset') },
                ]}
              />
            </>
          ) : (
            <Typography variant="pi" textColor="neutral600">
              {t('create.rungsUnavailable')}
            </Typography>
          )}
        </Flex>
      </Flex>
    );
  }

  const presets = defaults?.presets ?? [];
  const selected = selectedPresets(form, presets).map(({ id }) => id);
  const locked = lockedFps !== undefined && lockedFps !== null;

  const patchPreset = (id: string, patch: Partial<PresetChoice>) =>
    onChange({ ...form, presets: { ...form.presets, [id]: { ...form.presets[id], ...patch } } });

  const togglePreset = (id: string, on: boolean) =>
    onChange({
      ...form,
      presetIds: on ? [...selected, id] : selected.filter((other) => other !== id),
    });

  return (
    <Flex direction="column" alignItems="stretch" gap={6}>
      <Grid.Root gap={4}>
        <Grid.Item {...item}>
          <NumberField
            name="fps"
            label={t('encoding.fps')}
            hint={locked ? t('assetSettings.fpsLocked') : t('hint.fps')}
            value={locked ? String(lockedFps) : form.fps}
            placeholder={placeholder(defaults?.fps)}
            error={message('fps')}
            disabled={disabled || locked}
            note={
              frames && (
                <Typography variant="pi" fontWeight="bold" textColor="neutral800">
                  {frames}
                </Typography>
              )
            }
            onChange={(fps) => onChange({ ...form, fps })}
          />
        </Grid.Item>
        {posterTime}
        <Grid.Item {...item}>
          <NumberField
            name="chunkBytes"
            label={t('encoding.chunk')}
            hint={t('hint.chunk')}
            value={form.chunkKiB}
            placeholder={placeholder(defaults ? defaults.chunkBytes / KIB : undefined)}
            error={message('chunkBytes')}
            disabled={disabled}
            onChange={(chunkKiB) => onChange({ ...form, chunkKiB })}
          />
        </Grid.Item>
      </Grid.Root>

      <Flex
        direction="column"
        alignItems="stretch"
        gap={3}
        role="group"
        aria-labelledby={PRESETS_ID}
      >
        <Flex direction="column" alignItems="stretch" gap={1}>
          <Typography id={PRESETS_ID} variant="pi" fontWeight="bold" textColor="neutral800">
            {t('assetSettings.presets')}
          </Typography>
          <Typography variant="pi" textColor="neutral600">
            {t('hint.presets')}
          </Typography>
        </Flex>
        {defaults ? (
          <>
            <Checkbox
              checked={form.presetIds === null}
              disabled={disabled}
              onCheckedChange={(checked: boolean | 'indeterminate') =>
                onChange({ ...form, presetIds: checked === true ? null : selected })
              }
            >
              {t('assetSettings.useDefaults')}
            </Checkbox>
            <Box overflow="auto">
              <Box tag="table" width="100%" style={{ borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    {['assetSettings.preset', 'presets.h264', 'presets.h265', 'presets.gop'].map(
                      (column) => (
                        <Box key={column} tag="th" padding={2} style={{ textAlign: 'left' }}>
                          <Typography variant="sigma" textColor="neutral600">
                            {t(column)}
                          </Typography>
                        </Box>
                      )
                    )}
                  </tr>
                </thead>
                <tbody>
                  {presets.map((preset) => {
                    const choice = form.presets[preset.id];
                    const used = selected.includes(preset.id);

                    return (
                      <tr key={preset.id}>
                        <Cell>
                          <Line>
                            <Checkbox
                              checked={used}
                              disabled={disabled || form.presetIds === null}
                              onCheckedChange={(checked: boolean | 'indeterminate') =>
                                togglePreset(preset.id, checked === true)
                              }
                            >
                              {t('assetSettings.presetLabel', {
                                id: preset.id,
                                width: preset.maxWidth,
                              })}
                            </Checkbox>
                            {!preset.enabled && <Badge>{t('assetSettings.offByDefault')}</Badge>}
                          </Line>
                        </Cell>
                        {CODECS.map((codec) => (
                          <Cell key={codec}>
                            <Flex alignItems="flex-start" gap={2}>
                              <Line>
                                <Checkbox
                                  aria-label={t('assetSettings.codecField', {
                                    codec: t(`presets.${codec}`),
                                    id: preset.id,
                                  })}
                                  checked={choice[codec]}
                                  disabled={disabled || !used}
                                  onCheckedChange={(checked: boolean | 'indeterminate') =>
                                    patchPreset(preset.id, { [codec]: checked === true })
                                  }
                                />
                              </Line>
                              {input(
                                `crf.${preset.id}-${codec}`,
                                t('assetSettings.crfField', {
                                  codec: t(`presets.${codec}`),
                                  id: preset.id,
                                }),
                                choice.crf[codec],
                                preset[codec].crf,
                                !used || !choice[codec],
                                (crf) =>
                                  patchPreset(preset.id, { crf: { ...choice.crf, [codec]: crf } })
                              )}
                            </Flex>
                          </Cell>
                        ))}
                        <Cell>
                          {input(
                            `gop.${preset.id}`,
                            t('assetSettings.gopField', { id: preset.id }),
                            choice.gop,
                            preset.gop,
                            !used,
                            (gop) => patchPreset(preset.id, { gop })
                          )}
                        </Cell>
                      </tr>
                    );
                  })}
                </tbody>
              </Box>
            </Box>
            {errors.presets && (
              <Typography variant="pi" textColor="danger600" role="alert">
                {message('presets')}
              </Typography>
            )}
            <HintList
              items={[
                { name: t('presets.h264'), text: t('hint.h264') },
                { name: t('presets.h265'), text: t('hint.h265') },
                { name: t('presets.crf'), text: t('hint.crf') },
                { name: t('presets.gop'), text: t('hint.gop') },
              ]}
            />
          </>
        ) : (
          <Typography variant="pi" textColor="neutral600">
            {t('create.presetsUnavailable')}
          </Typography>
        )}
      </Flex>

      <Grid.Root gap={4}>
        <Grid.Item {...item}>
          <Field.Root name="fallback.enabled" hint={t('hint.fallback')}>
            <Field.Label>{t('encoding.fallback')}</Field.Label>
            <Toggle
              onLabel={t('encoding.on')}
              offLabel={t('encoding.off')}
              checked={form.fallback.enabled}
              disabled={disabled}
              onChange={(event: ChangeEvent<HTMLInputElement>) =>
                onChange({ ...form, fallback: { ...form.fallback, enabled: event.target.checked } })
              }
            />
            <Field.Hint />
          </Field.Root>
        </Grid.Item>
        <Grid.Item {...item}>
          <NumberField
            name="fallback.maxWidth"
            label={t('encoding.fallbackWidth')}
            hint={t('hint.fallbackWidth')}
            value={form.fallback.maxWidth}
            placeholder={placeholder(defaults?.fallback.maxWidth)}
            error={message('fallback.maxWidth')}
            disabled={disabled || !form.fallback.enabled}
            onChange={(maxWidth) => onChange({ ...form, fallback: { ...form.fallback, maxWidth } })}
          />
        </Grid.Item>
        <Grid.Item {...item}>
          <NumberField
            name="crf.fallback"
            label={t('encoding.fallbackCrf')}
            hint={t('hint.fallbackCrf')}
            value={form.fallback.crf}
            placeholder={placeholder(defaults?.fallback.crf)}
            error={message('crf.fallback')}
            disabled={disabled || !form.fallback.enabled}
            onChange={(crf) => onChange({ ...form, fallback: { ...form.fallback, crf } })}
          />
        </Grid.Item>
      </Grid.Root>
    </Flex>
  );
};
