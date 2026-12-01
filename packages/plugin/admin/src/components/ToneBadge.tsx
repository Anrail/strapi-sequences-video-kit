import type { ComponentProps } from 'react';
import { Badge } from '@strapi/design-system';

import type { StatusTone } from '../utils/format';

interface Props extends Omit<ComponentProps<typeof Badge>, 'variant'> {
  tone: StatusTone;
}

/**
 * A badge in the colours of its tone. The colours are set here, since the `variant` of the
 * design system's badge only colours the text in the versions an admin may bundle.
 */
export const ToneBadge = ({ tone, ...props }: Props) =>
  tone === 'neutral' ? (
    <Badge {...props} />
  ) : (
    <Badge
      backgroundColor={`${tone}100`}
      textColor={`${tone}700`}
      borderColor={`${tone}200`}
      {...props}
    />
  );
