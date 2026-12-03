import { Badge } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import type { AssetKind } from '../api';
import { getTranslation } from '../utils/getTranslation';

/** Solid colours, so a kind never reads as one of the light status badges. */
const COLOURS: Record<AssetKind, string> = { sequence: 'alternative600', stream: 'secondary600' };

/** The kind of an asset, as a solid tag: purple for a sequence, blue for a stream. */
export const KindBadge = ({ kind }: { kind: AssetKind }) => {
  const { formatMessage } = useIntl();
  return (
    <Badge backgroundColor={COLOURS[kind]} borderColor={COLOURS[kind]} textColor="neutral0">
      {formatMessage({ id: getTranslation(`kind.${kind}`) })}
    </Badge>
  );
};
