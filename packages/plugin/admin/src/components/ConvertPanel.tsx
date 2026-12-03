import { useEffect, useState } from 'react';
import {
  Accordion,
  Box,
  Button,
  Checkbox,
  Dialog,
  Field,
  Flex,
  Loader,
  SingleSelect,
  SingleSelectOption,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  Typography,
} from '@strapi/design-system';
import { useFetchClient } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { CONVERSION_FIELDS_URL, CONVERSION_RUN_URL, errorMessage } from '../api';
import type {
  ConversionDirection,
  ConversionRequest,
  ConversionResult,
  ConvertibleModel,
} from '../api';
import { modelsFor, resolveChoice, sourceFields, targetFields } from '../utils/conversionForm';
import type { ConversionChoice } from '../utils/conversionForm';
import { getTranslation } from '../utils/getTranslation';

const DIRECTIONS: ConversionDirection[] = ['media-to-asset', 'asset-to-media'];
const COLUMNS = ['id', 'locale', 'from', 'to'] as const;
/** How many rows of a report are listed. */
const SHOWN_ROWS = 10;

const useTranslate = () => {
  const { formatMessage } = useIntl();
  return (id: string, values?: Record<string, string | number>) =>
    formatMessage({ id: getTranslation(id) }, values);
};

interface SelectProps {
  name: string;
  label: string;
  value: string;
  options: { value: string; label: string }[];
  disabled: boolean;
  onChange: (value: string) => void;
}

const Select = ({ name, label, value, options, disabled, onChange }: SelectProps) => (
  <Field.Root name={name}>
    <Field.Label>{label}</Field.Label>
    <SingleSelect
      value={value}
      disabled={disabled}
      onChange={(next: string | number) => onChange(String(next))}
    >
      {options.map((option) => (
        <SingleSelectOption key={option.value} value={option.value}>
          {option.label}
        </SingleSelectOption>
      ))}
    </SingleSelect>
  </Field.Root>
);

interface ReportProps {
  result: ConversionResult;
  direction: ConversionDirection;
  /** Of a dry run. */
  isPreview: boolean;
}

const Counts = ({ result, direction, isPreview }: ReportProps) => {
  const t = useTranslate();
  const { formatNumber } = useIntl();
  const counts: [string, number][] = [
    ['rows', result.rows],
    [isPreview ? 'changed' : 'written', result.changed],
  ];
  // Only a conversion into asset fields makes or finds assets.
  if (direction === 'media-to-asset') {
    counts.push(['created', result.created], ['reused', result.reused]);
  }
  counts.push(['skipped', result.skipped.length]);

  return (
    <Flex direction="column" alignItems="stretch" gap={1}>
      {counts.map(([name, count]) => (
        <Flex key={name} justifyContent="space-between" gap={4}>
          <Typography>{t(`convert.count.${name}`)}</Typography>
          <Typography fontWeight="bold">{formatNumber(count)}</Typography>
        </Flex>
      ))}
    </Flex>
  );
};

/** The counts of a run, its first rows and why rows were skipped. */
const Report = (props: ReportProps) => {
  const t = useTranslate();
  const { result, direction, isPreview } = props;
  const items = result.items.slice(0, SHOWN_ROWS);

  return (
    <Flex direction="column" alignItems="stretch" gap={3} role="status">
      <Typography variant="delta" tag="h3">
        {t(isPreview ? 'convert.previewTitle' : 'convert.resultTitle')}
      </Typography>
      <Counts {...props} />
      {items.length > 0 && (
        <>
          <Typography variant="pi" textColor="neutral600">
            {t('convert.items', { count: items.length })}
            {isPreview && direction === 'media-to-asset' && ` · ${t('convert.predicted')}`}
          </Typography>
          <Table colCount={COLUMNS.length} rowCount={items.length + 1}>
            <Thead>
              <Tr>
                {COLUMNS.map((column) => (
                  <Th key={column}>
                    <Typography variant="sigma">{t(`convert.column.${column}`)}</Typography>
                  </Th>
                ))}
              </Tr>
            </Thead>
            <Tbody>
              {items.map((item) => (
                <Tr key={item.id}>
                  {COLUMNS.map((column) => (
                    <Td key={column}>
                      <Typography>{item[column] ?? '—'}</Typography>
                    </Td>
                  ))}
                </Tr>
              ))}
            </Tbody>
          </Table>
        </>
      )}
      {result.skipped.slice(0, SHOWN_ROWS).map(({ id, reason }) => (
        <Typography key={id} variant="pi" textColor="warning700">
          {t('convert.skippedRow', { id, reason })}
        </Typography>
      ))}
    </Flex>
  );
};

/** Picks the fields, previews the conversion and runs it once confirmed. */
const ConvertForm = () => {
  const t = useTranslate();
  const { get, post } = useFetchClient();
  const [models, setModels] = useState<ConvertibleModel[] | null>(null);
  const [direction, setDirection] = useState<ConversionDirection>('media-to-asset');
  const [chosen, setChosen] = useState<Partial<ConversionChoice>>({});
  const [encode, setEncode] = useState(false);
  /** The last report: a preview, or what a conversion did. */
  const [report, setReport] = useState<{ result: ConversionResult; isPreview: boolean } | null>(
    null
  );
  const [pending, setPending] = useState<'preview' | 'run' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadError = t('convert.loadError');

  useEffect(() => {
    let stopped = false;
    get<{ data: ConvertibleModel[] }>(CONVERSION_FIELDS_URL)
      .then(({ data }) => {
        if (!stopped) setModels(data.data);
      })
      .catch((err: unknown) => {
        if (!stopped) setError(errorMessage(err, loadError));
      });
    return () => {
      stopped = true;
    };
  }, [get, loadError]);

  if (!models) {
    return error ? (
      <Typography textColor="danger600" role="alert">
        {error}
      </Typography>
    ) : (
      <Loader small>{t('convert.loading')}</Loader>
    );
  }

  const choice = resolveChoice(models, direction, chosen);
  const usable = modelsFor(models, direction);
  const model = usable.find(({ uid }) => uid === choice?.uid);
  const modelName = ({ kind, displayName }: ConvertibleModel) =>
    kind === 'component' ? t('convert.component', { name: displayName }) : displayName;
  const busy = pending !== null;
  const fieldOptions = (fields: string[]) => fields.map((value) => ({ value, label: value }));

  /** A report belongs to the values it was asked for. */
  const reset = () => {
    setReport(null);
    setError(null);
  };
  const choose = (next: Partial<ConversionChoice>) => {
    setChosen({ ...choice, ...next });
    reset();
  };

  const run = async (dryRun: boolean) => {
    if (!choice) return;
    setPending(dryRun ? 'preview' : 'run');
    // A conversion keeps the preview: the confirm dialog repeats its counts while it runs.
    if (dryRun) reset();
    const body: ConversionRequest = {
      ...choice,
      direction,
      ...(direction === 'media-to-asset' && { encode }),
      dryRun,
    };
    try {
      const { data } = await post<{ data: ConversionResult }>(CONVERSION_RUN_URL, body);
      setReport({ result: data.data, isPreview: dryRun });
    } catch (err) {
      setReport(null);
      setError(errorMessage(err, t('convert.error')));
    }
    setConfirming(false);
    setPending(null);
  };

  const preview = report?.isPreview ? report.result : null;

  return (
    <Flex direction="column" alignItems="stretch" gap={4}>
      <Select
        name="direction"
        label={t('convert.direction')}
        value={direction}
        options={DIRECTIONS.map((value) => ({ value, label: t(`convert.direction.${value}`) }))}
        disabled={busy}
        onChange={(value) => {
          setDirection(value as ConversionDirection);
          reset();
        }}
      />
      {!choice || !model ? (
        <Typography textColor="neutral600">{t('convert.nothing')}</Typography>
      ) : (
        <>
          <Select
            name="uid"
            label={t('convert.model')}
            value={choice.uid}
            options={usable.map((item) => ({ value: item.uid, label: modelName(item) }))}
            disabled={busy}
            onChange={(uid) => choose({ uid })}
          />
          <Select
            name="from"
            label={t('convert.from')}
            value={choice.from}
            options={fieldOptions(sourceFields(model, direction))}
            disabled={busy}
            onChange={(from) => choose({ from })}
          />
          <Select
            name="to"
            label={t('convert.to')}
            value={choice.to}
            options={fieldOptions(targetFields(model, direction))}
            disabled={busy}
            onChange={(to) => choose({ to })}
          />
          {direction === 'media-to-asset' && (
            <Box>
              <Checkbox
                checked={encode}
                disabled={busy}
                onCheckedChange={(checked: boolean | 'indeterminate') =>
                  setEncode(checked === true)
                }
              >
                {t('convert.encode')}
              </Checkbox>
            </Box>
          )}
          <Flex justifyContent="flex-end" gap={2}>
            <Button
              variant="secondary"
              loading={pending === 'preview'}
              disabled={busy}
              onClick={() => void run(true)}
            >
              {t('convert.preview')}
            </Button>
            <Button disabled={busy || !preview?.changed} onClick={() => setConfirming(true)}>
              {t('convert.run')}
            </Button>
          </Flex>
        </>
      )}
      {error && (
        <Typography textColor="danger600" role="alert">
          {error}
        </Typography>
      )}
      {report && <Report {...report} direction={direction} />}
      {confirming && preview && choice && model && (
        // The dialog stays until the server has answered.
        <Dialog.Root open onOpenChange={(open: boolean) => !open && !busy && setConfirming(false)}>
          <Dialog.Content>
            <Dialog.Header>{t('convert.confirmTitle')}</Dialog.Header>
            <Dialog.Body>
              <Flex direction="column" alignItems="stretch" gap={4} width="100%">
                <Typography>
                  {t('convert.confirmBody', {
                    from: choice.from,
                    to: choice.to,
                    model: modelName(model),
                  })}
                </Typography>
                <Counts result={preview} direction={direction} isPreview />
              </Flex>
            </Dialog.Body>
            <Dialog.Footer>
              <Dialog.Cancel>
                <Button variant="tertiary" fullWidth disabled={busy}>
                  {t('dialog.cancel')}
                </Button>
              </Dialog.Cancel>
              {/* Not a `Dialog.Action`, which would close the dialog at once. */}
              <Button fullWidth loading={pending === 'run'} onClick={() => void run(false)}>
                {t('convert.run')}
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Root>
      )}
    </Flex>
  );
};

/** "Convert a field" of the settings page, collapsed until asked for (D25 item 4). */
export const ConvertPanel = () => {
  const t = useTranslate();

  return (
    <Box background="neutral0" shadow="tableShadow" hasRadius>
      <Accordion.Root>
        <Accordion.Item value="convert">
          <Accordion.Header>
            <Accordion.Trigger>{t('convert.title')}</Accordion.Trigger>
          </Accordion.Header>
          <Accordion.Content>
            <Flex direction="column" alignItems="stretch" gap={4} padding={6}>
              <Typography variant="pi" textColor="neutral600">
                {t('convert.hint')}
              </Typography>
              <ConvertForm />
            </Flex>
          </Accordion.Content>
        </Accordion.Item>
      </Accordion.Root>
    </Box>
  );
};
