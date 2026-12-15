// 随产品发布的参考配置在页面上的名称：引用格里存的是引用串（REFCFG-1:…@版本），人认的是标题。
//
// 交付条件、登记签收与签收记录三处显示的是同一份候选，都从这里取名，免得同一种交付方式在各页叫法不一。认不出的值是租户
// 自己写的说法，照原样显示，不译也不猜。
//
// 纯函数，node:test 直接跑。

import type { ReferenceConfigurationListResponseBody } from './api';
import { referenceConfigurationOptionsIn } from './picker-options';
import type { PickerOption } from './PublicationFormFields';

export const deliveryMethodDirectory = 'party-commercial/delivery-methods/';
export const recipientScopeDirectory = 'party-commercial/recipient-scope-rules/';
export const proofOfDeliveryDirectory = 'party-commercial/proof-of-delivery-rules/';

export type ReferenceTitles = ReadonlyMap<string, string>;

export const noReferenceTitles: ReferenceTitles = new Map();

export function referenceTitlesOf(body: ReferenceConfigurationListResponseBody): ReferenceTitles {
  return new Map(body.references.map((reference) => [reference.citation, reference.title]));
}

/** 某一格的候选：只列每份最新的一版，标签只写标题。旧版已经被引用的，名称仍由 referenceTitlesOf 认得。 */
export function latestReferenceOptionsIn(body: ReferenceConfigurationListResponseBody, directory: string): PickerOption[] {
  const latest = new Map<string, number>();
  for (const reference of body.references) {
    latest.set(reference.identifier, Math.max(latest.get(reference.identifier) ?? 0, reference.version));
  }
  const titles = referenceTitlesOf(body);
  const current = { ...body, references: body.references.filter((reference) => latest.get(reference.identifier) === reference.version) };
  return referenceConfigurationOptionsIn(current, directory).map((option) => ({ value: option.value, label: titles.get(option.value) ?? option.label }));
}
