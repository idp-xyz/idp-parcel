import type { GuidedFormValues } from '../../components/guided-form/guided-forms';
import type { RegistrationTarget } from '../../components/registration';
import { entryLinkHash } from '../../templates/entry-link';
import type { ProductChannelMappingRecord } from '../party/api';

// 运单详情上的「出面单」：去面单交易页经办签「建立（按映射择优）」那一口，带上这一票还在走的各件、客户账户接单依据上的商业范围，
// 与申报的服务产品。服务产品不是那一口的格：到了那一页按它去读此刻生效的产品—渠道映射，一份就填上，几份就把映射那一格换成
// 下拉让人挑，一份都没有就说一句。交易标识不带，由那一口按自己的前缀起。
//
// 映射按「申报的服务产品 + 此刻生效」挑，不按受理时采用的产品版本挑：运单详情读不到采用的是哪一版，拿版本标签去猜会挑错；
// 择优那一侧照旧按映射自己的规则判，挑错了它会答。

export const LABEL_TRANSACTIONS_MODULE_ID = 'label-transactions';
export const SELECTED_ESTABLISHMENT_TARGET_ID = 'selected-establishment';
/** 链接上带服务产品的键；不是表单格，落成预填时自然丢掉。 */
export const LINKED_PRODUCT_KEY = 'product';

export function selectedLabelHash(source: { liveParcelIds: readonly string[]; commercialScope?: string; product?: string }): string {
  return entryLinkHash(LABEL_TRANSACTIONS_MODULE_ID, {
    targetId: SELECTED_ESTABLISHMENT_TARGET_ID,
    values: { parcels: [...source.liveParcelIds], scope: source.commercialScope ?? '', [LINKED_PRODUCT_KEY]: source.product ?? '' },
  });
}

function inForce(mapping: ProductChannelMappingRecord, now: Date): boolean {
  const at = now.getTime();
  if (Date.parse(mapping.effectiveStartsAt) > at) return false;
  return mapping.effectiveEndsAt === undefined || mapping.effectiveEndsAt === '' || at < Date.parse(mapping.effectiveEndsAt);
}

/** 这个服务产品此刻生效的映射：同一映射只看最新一版，按映射标识排。 */
export function mappingsInForceFor(product: string, mappings: readonly ProductChannelMappingRecord[], now: Date): ProductChannelMappingRecord[] {
  const latest = new Map<string, ProductChannelMappingRecord>();
  for (const mapping of mappings) {
    if (mapping.productObjectId !== product) continue;
    const held = latest.get(mapping.mappingId);
    if (held === undefined || mapping.revision > held.revision) latest.set(mapping.mappingId, mapping);
  }
  return [...latest.values()].filter((mapping) => inForce(mapping, now)).sort((left, right) => left.mappingId.localeCompare(right.mappingId));
}

export function mappingOptionLabel(mapping: ProductChannelMappingRecord): string {
  return `${mapping.mappingId} · 产品版本 ${mapping.productVersionLabel} · ${mapping.channels.length} 个渠道`;
}

/** 只有一份生效映射时直接填上；几份时留给下拉，不替人挑。 */
export function selectedEstablishmentPrefill(base: GuidedFormValues, mappings: readonly ProductChannelMappingRecord[]): GuidedFormValues {
  return mappings.length === 1 ? { ...base, mapping: mappings[0].mappingId } : base;
}

/** 几份生效映射时，择优那一口的映射格换成下拉；别的口与别的格原样。 */
export function targetsWithMappingChoices(
  targets: readonly RegistrationTarget[],
  mappings: readonly ProductChannelMappingRecord[],
): RegistrationTarget[] {
  if (mappings.length < 2) return [...targets];
  return targets.map((target) =>
    target.id !== SELECTED_ESTABLISHMENT_TARGET_ID || !target.form
      ? target
      : {
          ...target,
          form: {
            ...target.form,
            fields: target.form.fields.map((field) =>
              field.path === 'mapping'
                ? {
                    ...field,
                    kind: 'select' as const,
                    hint: '这个服务产品此刻有几份生效的映射，挑这一票该走的那一份',
                    options: mappings.map((mapping) => ({ value: mapping.mappingId, label: mappingOptionLabel(mapping) })),
                  }
                : field,
            ),
          },
        },
  );
}

/** 表单上面那一句：映射是怎么带上的，或为什么没带上。 */
export function mappingNoteOf(product: string, mappings: readonly ProductChannelMappingRecord[] | null): string {
  if (product === '') return '这一票没申报服务产品，映射带不过来，照合同填产品—渠道映射。';
  if (mappings === null) return '产品—渠道映射读不到，照合同填。';
  if (mappings.length === 0) return '这一票的服务产品此刻没有生效的产品—渠道映射：先去登一份映射，或改走「建立（手工指名渠道）」。';
  if (mappings.length === 1) return `已按服务产品带上此刻生效的映射 ${mappings[0].mappingId}。`;
  return `这一票的服务产品此刻有 ${mappings.length} 份生效的映射，在映射那一格里挑一份。`;
}
