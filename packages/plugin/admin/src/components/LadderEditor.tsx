import type { ChangeEvent, ReactNode } from 'react';
import { Box, Button, Flex, IconButton, TextInput, Typography } from '@strapi/design-system';
import { Plus, Trash } from '@strapi/icons';
import { useIntl } from 'react-intl';

import { getTranslation } from '../utils/getTranslation';
import { addRung } from '../utils/settingsForm';
import type { FormErrors, RungForm, SettingsForm } from '../utils/settingsForm';
import { HintList } from './HintList';

const COLUMNS = ['height', 'crf', 'maxrateKbps'] as const;
const MAX_RUNGS = 6;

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

interface Props {
  form: SettingsForm;
  errors: FormErrors;
  disabled: boolean;
  /** Without the permission to save, rungs cannot be added or removed. */
  canEdit: boolean;
  onChange: (form: SettingsForm) => void;
}

/** The ladder of a stream, one row per rung (spec 3.2). */
export const LadderEditor = ({ form, errors, disabled, canEdit, onChange }: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const { streamLadder } = form;

  const update = (key: number, patch: Partial<RungForm>) =>
    onChange({
      ...form,
      streamLadder: streamLadder.map((rung) => (rung.key === key ? { ...rung, ...patch } : rung)),
    });

  const remove = (key: number) =>
    onChange({ ...form, streamLadder: streamLadder.filter((rung) => rung.key !== key) });

  return (
    <Flex direction="column" alignItems="stretch" gap={3}>
      <Typography variant="pi" textColor="neutral600">
        {t('hint.streamRungs')}
      </Typography>
      <Box overflow="auto">
        <Box tag="table" width="100%" style={{ borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              {[...COLUMNS, 'actions'].map((column) => (
                <Box key={column} tag="th" padding={2} style={{ textAlign: 'left' }}>
                  <Typography variant="sigma" textColor="neutral600">
                    {t(`ladder.${column}`)}
                  </Typography>
                </Box>
              ))}
            </tr>
          </thead>
          <tbody>
            {streamLadder.map((rung, index) => {
              const row = index + 1;

              return (
                <tr key={rung.key}>
                  {COLUMNS.map((column) => {
                    const error = errors[`streamLadder[${index}].${column}`];

                    return (
                      <Cell key={column}>
                        <Flex direction="column" alignItems="flex-start" gap={1} width="12rem">
                          <TextInput
                            aria-label={t('presets.field', { name: t(`ladder.${column}`), row })}
                            aria-invalid={Boolean(error)}
                            hasError={Boolean(error)}
                            inputMode="numeric"
                            value={rung[column]}
                            disabled={disabled}
                            onChange={(event: ChangeEvent<HTMLInputElement>) =>
                              update(rung.key, { [column]: event.target.value })
                            }
                          />
                          {error && (
                            <Typography
                              variant="pi"
                              textColor="danger600"
                              style={{ whiteSpace: 'normal' }}
                            >
                              {t(`settings.invalid.${error}`)}
                            </Typography>
                          )}
                        </Flex>
                      </Cell>
                    );
                  })}
                  <Cell>
                    {canEdit && (
                      <IconButton
                        label={t('ladder.remove', { row })}
                        disabled={disabled || streamLadder.length <= 1}
                        onClick={() => remove(rung.key)}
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
      {errors.streamLadder && (
        <Typography textColor="danger600" role="alert">
          {t(`settings.invalid.${errors.streamLadder}`)}
        </Typography>
      )}
      <HintList
        items={[
          { name: t('ladder.height'), text: t('hint.streamHeight') },
          { name: t('ladder.crf'), text: t('hint.streamCrf') },
          { name: t('ladder.maxrateKbps'), text: t('hint.streamMaxrate') },
        ]}
      />
      {canEdit && (
        <Flex>
          <Button
            variant="secondary"
            startIcon={<Plus />}
            disabled={disabled || streamLadder.length >= MAX_RUNGS}
            onClick={() => onChange(addRung(form))}
          >
            {t('ladder.add')}
          </Button>
        </Flex>
      )}
    </Flex>
  );
};
