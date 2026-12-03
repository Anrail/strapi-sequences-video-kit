import type { ConversionDirection, ConvertibleModel } from '../api';

export interface ConversionChoice {
  uid: string;
  from: string;
  to: string;
}

const assetFields = ({ stream, sequence }: ConvertibleModel) => [...stream, ...sequence];

export const sourceFields = (model: ConvertibleModel, direction: ConversionDirection): string[] =>
  direction === 'media-to-asset' ? model.media : assetFields(model);

export const targetFields = (model: ConvertibleModel, direction: ConversionDirection): string[] =>
  direction === 'media-to-asset' ? assetFields(model) : model.media;

/** Those with a field to convert from and one to convert into. */
export const modelsFor = (
  models: ConvertibleModel[],
  direction: ConversionDirection
): ConvertibleModel[] =>
  models.filter(
    (model) => sourceFields(model, direction).length && targetFields(model, direction).length
  );

/** What is chosen where it is still valid, the first valid value elsewhere. */
export const resolveChoice = (
  models: ConvertibleModel[],
  direction: ConversionDirection,
  choice: Partial<ConversionChoice>
): ConversionChoice | null => {
  const usable = modelsFor(models, direction);
  const model = usable.find(({ uid }) => uid === choice.uid) ?? usable[0];
  if (!model) return null;
  const pick = (fields: string[], chosen?: string) =>
    chosen && fields.includes(chosen) ? chosen : fields[0];
  return {
    uid: model.uid,
    from: pick(sourceFields(model, direction), choice.from),
    to: pick(targetFields(model, direction), choice.to),
  };
};
