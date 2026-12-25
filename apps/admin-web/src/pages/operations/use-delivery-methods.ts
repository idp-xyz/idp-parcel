import { useMemo } from 'react';
import { listReferenceConfigurations } from '../party/api';
import type { PickerOption } from '../party/PublicationFormFields';
import { deliveryMethodDirectory, latestReferenceOptionsIn, referenceTitlesOf } from '../party/reference-titles';
import { useRegisterList } from '../party/register-list';

const none: PickerOption[] = [];
/** 签收时怎么交的：随产品发布的交付方式，各取最新一版。 */
export function useDeliveryMethods(): PickerOption[] {
  const { answer } = useRegisterList(listReferenceConfigurations);
  return useMemo(() => (answer?.kind === 'outcome' ? latestReferenceOptionsIn(answer.body, deliveryMethodDirectory) : none), [answer]);
}
/** 签收时记着的那一种叫什么：早先引用的旧版也认得。 */
export function useDeliveryMethodNames(): ReadonlyMap<string, string> {
  const { answer } = useRegisterList(listReferenceConfigurations);
  return useMemo(() => (answer?.kind === 'outcome' ? referenceTitlesOf(answer.body) : new Map<string, string>()), [answer]);
}
