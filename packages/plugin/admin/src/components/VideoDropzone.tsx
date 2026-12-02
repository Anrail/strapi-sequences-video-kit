import { useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { Box, Button, Flex, Typography } from '@strapi/design-system';
import { PlusCircle, Play } from '@strapi/icons';
import { useIntl } from 'react-intl';
import { styled } from 'styled-components';

import { formatBytes } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';

/** The dashed drop area of the Media Library's own upload dialog. */
const Zone = styled(Box)`
  border-style: dashed;
  cursor: pointer;
`;

const IconWrapper = styled.div`
  svg path {
    fill: ${({ theme }) => theme.colors.primary600};
  }
`;

interface ChosenFileProps {
  name: string;
  /** Bytes; omitted when unknown. */
  bytes?: number;
  changeLabel: string;
  disabled?: boolean;
  onChange: () => void;
}

/** A chosen video: its name and size, and a button to choose another. */
export const ChosenFile = ({ name, bytes, changeLabel, disabled, onChange }: ChosenFileProps) => (
  <Flex
    gap={3}
    padding={3}
    hasRadius
    borderColor="neutral200"
    background="neutral100"
    justifyContent="space-between"
  >
    <Flex gap={3} minWidth={0}>
      <IconWrapper>
        <Play aria-hidden width="2rem" height="2rem" />
      </IconWrapper>
      <Flex direction="column" alignItems="flex-start" minWidth={0}>
        <Typography fontWeight="bold" ellipsis>
          {name}
        </Typography>
        {bytes !== undefined && (
          <Typography variant="pi" textColor="neutral600">
            {formatBytes(bytes)}
          </Typography>
        )}
      </Flex>
    </Flex>
    <Button variant="tertiary" size="S" disabled={disabled} onClick={onChange}>
      {changeLabel}
    </Button>
  </Flex>
);

interface PickZoneProps {
  label: string;
  buttonLabel: string;
  disabled?: boolean;
  highlighted?: boolean;
  onPick: () => void;
  onDragEnter?: (event: DragEvent) => void;
  onDragOver?: (event: DragEvent) => void;
  onDragLeave?: () => void;
  onDrop?: (event: DragEvent) => void;
}

/** The empty state: a dashed area with a plus icon, a line and one button. */
export const PickZone = ({
  label,
  buttonLabel,
  disabled,
  highlighted = false,
  onPick,
  ...drag
}: PickZoneProps) => (
  <Zone
    paddingTop={7}
    paddingBottom={7}
    hasRadius
    borderColor={highlighted ? 'primary500' : 'neutral300'}
    background={highlighted ? 'primary100' : 'neutral100'}
    onClick={() => !disabled && onPick()}
    {...drag}
  >
    <Flex direction="column" gap={3}>
      <IconWrapper>
        <PlusCircle aria-hidden width="3.2rem" height="3.2rem" />
      </IconWrapper>
      <Typography variant="delta" textColor="neutral600" tag="span">
        {label}
      </Typography>
      <Button
        variant="secondary"
        disabled={disabled}
        onClick={(event: { stopPropagation: () => void }) => {
          event.stopPropagation();
          onPick();
        }}
      >
        {buttonLabel}
      </Button>
    </Flex>
  </Zone>
);

interface Props {
  id: string;
  file: File | null;
  disabled?: boolean;
  onChoose: (file: File) => void;
}

const isVideo = (file: File) => file.type.startsWith('video/');

/** Choose one video: drop it on the zone or browse; the chosen file shows with a Change button. */
export const VideoDropzone = ({ id, file, disabled = false, onChoose }: Props) => {
  const { formatMessage } = useIntl();
  const t = (key: string, values?: Record<string, string>) =>
    formatMessage({ id: getTranslation(key) }, values);
  const input = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = (chosen: File | undefined) => {
    if (!chosen) return;
    if (!isVideo(chosen)) {
      setError(t('dropzone.notVideo', { name: chosen.name }));
      return;
    }
    setError(null);
    onChoose(chosen);
  };
  const browse = () => {
    if (!disabled) input.current?.click();
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragOver(false);
    if (!disabled) choose(event.dataTransfer?.files?.[0]);
  };

  return (
    <Flex direction="column" alignItems="stretch" gap={1}>
      <input
        ref={input}
        id={id}
        type="file"
        accept="video/*"
        hidden
        disabled={disabled}
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          choose(event.target.files?.[0]);
          // The same file can be chosen again after an error or a Change.
          event.target.value = '';
        }}
      />
      {file ? (
        <ChosenFile
          name={file.name}
          bytes={file.size}
          changeLabel={t('dropzone.change')}
          disabled={disabled}
          onChange={browse}
        />
      ) : (
        <PickZone
          label={t('dropzone.label')}
          buttonLabel={t('dropzone.browse')}
          disabled={disabled}
          highlighted={dragOver}
          onPick={browse}
          onDragEnter={(event: DragEvent) => {
            event.preventDefault();
            setDragOver(true);
          }}
          onDragOver={(event: DragEvent) => event.preventDefault()}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDrop}
        />
      )}
      {error && (
        <Typography variant="pi" textColor="danger600">
          {error}
        </Typography>
      )}
    </Flex>
  );
};
