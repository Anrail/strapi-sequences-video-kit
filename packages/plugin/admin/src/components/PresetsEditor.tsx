import type { ChangeEvent, ReactNode } from 'react';
import {
  Box,
  Button,
  Checkbox,
  Flex,
  IconButton,
  TextInput,
  Typography,
} from '@strapi/design-system';
import { Plus, Trash } from '@strapi/icons';
import { useIntl } from 'react-intl';

import { getTranslation } from '../utils/getTranslation';
import { addPreset } from '../utils/settingsForm';
import type { FormErrors, PresetForm, SettingsForm } from '../utils/settingsForm';
import { HintList } from './HintList';

const COLUMNS = ['id', 'maxWidth', 'gop', 'enabled', 'h264', 'h265'] as const;
const CODECS = ['h264', 'h265'] as const;

// Not the `Table` of the design system: it is a grid that moves the focus between its cells,
// which gets in the way of a table full of inputs.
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
const Line = ({ children }: { children: ReactNode }) => <Flex minHeight="4rem">{children}</Flex>;

interface Props {
  form: SettingsForm;
  errors: FormErrors;
  disabled: boolean;
  /** Without the permission to save, rows cannot be added or removed. */
  canEdit: boolean;
  onChange: (form: SettingsForm) => void;
}

/** The sequence presets, one row each (spec 3.2). */
export const PresetsEditor = ({ form, errors, disabled, canEdit, onChange }: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const { sequencePresets } = form;

  const update = (key: number, patch: Partial<PresetForm>) =>
    onChange({
      ...form,
      sequencePresets: sequencePresets.map((preset) =>
        preset.key === key ? { ...preset, ...patch } : preset
      ),
    });

  const remove = (key: number) =>
    onChange({
      ...form,
      sequencePresets: sequencePresets.filter((preset) => preset.key !== key),
    });

  /** A text field of a row, with its error below it. */
  const input = (
    field: string,
    label: string,
    value: string,
    change: (value: string) => void,
    width = '8rem'
  ) => {
    const error = errors[field];
    return (
      <Flex direction="column" alignItems="flex-start" gap={1} width={width}>
        <TextInput
          aria-label={label}
          aria-invalid={Boolean(error)}
          hasError={Boolean(error)}
          value={value}
          disabled={disabled}
          onChange={(event: ChangeEvent<HTMLInputElement>) => change(event.target.value)}
        />
        {error && (
          <Typography variant="pi" textColor="danger600" style={{ whiteSpace: 'normal' }}>
            {t(`settings.invalid.${error}`)}
          </Typography>
        )}
      </Flex>
    );
  };

  return (
    <Flex direction="column" alignItems="stretch" gap={3}>
      <Typography variant="pi" textColor="neutral600">
        {t('hint.presets')}
      </Typography>
      <Box overflow="auto">
        <Box tag="table" width="100%" style={{ borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              {[...COLUMNS, 'actions'].map((column) => (
                <Box key={column} tag="th" padding={2} style={{ textAlign: 'left' }}>
                  <Typography variant="sigma" textColor="neutral600">
                    {t(`presets.${column}`)}
                  </Typography>
                </Box>
              ))}
            </tr>
          </thead>
          <tbody>
            {sequencePresets.map((preset, index) => {
              const at = `sequencePresets[${index}]`;
              const row = index + 1;
              const label = (column: string) =>
                t('presets.field', { name: t(`presets.${column}`), row });
              const idError = errors[`${at}.id`];

              return (
                <tr key={preset.key}>
                  <Cell>
                    {preset.isNew ? (
                      input(
                        `${at}.id`,
                        label('id'),
                        preset.id,
                        (id) => update(preset.key, { id }),
                        '12rem'
                      )
                    ) : (
                      <Flex direction="column" alignItems="flex-start" gap={1}>
                        <Line>
                          <Typography>{preset.id}</Typography>
                        </Line>
                        {idError && (
                          <Typography variant="pi" textColor="danger600">
                            {t(`settings.invalid.${idError}`)}
                          </Typography>
                        )}
                      </Flex>
                    )}
                  </Cell>
                  <Cell>
                    {input(`${at}.maxWidth`, label('maxWidth'), preset.maxWidth, (maxWidth) =>
                      update(preset.key, { maxWidth })
                    )}
                  </Cell>
                  <Cell>
                    {input(`${at}.gop`, label('gop'), preset.gop, (gop) =>
                      update(preset.key, { gop })
                    )}
                  </Cell>
                  <Cell>
                    <Line>
                      <Checkbox
                        aria-label={label('enabled')}
                        checked={preset.enabled}
                        disabled={disabled}
                        onCheckedChange={(checked: boolean | 'indeterminate') =>
                          update(preset.key, { enabled: checked === true })
                        }
                      />
                    </Line>
                  </Cell>
                  {CODECS.map((codec) => (
                    <Cell key={codec}>
                      <Flex alignItems="flex-start" gap={2}>
                        <Line>
                          <Checkbox
                            aria-label={label(codec)}
                            checked={preset[codec].enabled}
                            disabled={disabled}
                            onCheckedChange={(checked: boolean | 'indeterminate') =>
                              update(preset.key, {
                                [codec]: { ...preset[codec], enabled: checked === true },
                              })
                            }
                          />
                        </Line>
                        {input(
                          `${at}.${codec}.crf`,
                          t('presets.crfField', { name: t(`presets.${codec}`), row }),
                          preset[codec].crf,
                          (crf) => update(preset.key, { [codec]: { ...preset[codec], crf } })
                        )}
                      </Flex>
                    </Cell>
                  ))}
                  <Cell>
                    {canEdit && (
                      <IconButton
                        label={t('presets.remove', { row })}
                        disabled={disabled}
                        onClick={() => remove(preset.key)}
                      >
                        <Trash />
                      </IconButton>
                    )}
                  </Cell>
                </tr>
              );
            })}
          </tbody>
        </Box>
      </Box>
      {errors.sequencePresets && (
        <Typography textColor="danger600" role="alert">
          {t(`settings.invalid.${errors.sequencePresets}`)}
        </Typography>
      )}
      <HintList
        items={[
          { name: t('presets.maxWidth'), text: t('hint.maxWidth') },
          { name: t('presets.gop'), text: t('hint.gop') },
          { name: t('presets.enabled'), text: t('hint.presetsRemove') },
          { name: t('presets.h264'), text: t('hint.h264') },
          { name: t('presets.h265'), text: t('hint.h265') },
          { name: t('presets.crf'), text: t('hint.crf') },
        ]}
      />
      {canEdit && (
        <Flex>
          <Button
            variant="secondary"
            startIcon={<Plus />}
            disabled={disabled}
            onClick={() => onChange(addPreset(form))}
          >
            {t('presets.add')}
          </Button>
        </Flex>
      )}
    </Flex>
  );
};
