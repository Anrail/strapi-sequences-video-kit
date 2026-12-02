import { Flex, Typography } from '@strapi/design-system';

export interface HintItem {
  name: string;
  text: string;
}

/** One line per parameter of a table, whose cells have no room for a hint. */
export const HintList = ({ items }: { items: HintItem[] }) => (
  <Flex tag="ul" direction="column" alignItems="stretch" gap={1}>
    {items.map(({ name, text }) => (
      <Typography key={name} tag="li" variant="pi" textColor="neutral600">
        <Typography variant="pi" fontWeight="bold" textColor="neutral800">
          {name}
        </Typography>
        {` — ${text}`}
      </Typography>
    ))}
  </Flex>
);
