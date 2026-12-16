// 服务产品版本有没有渠道可走。产品渠道设置钉在一个版本上，发新版本不会把上一版的带过去：旧版一收尾，没有设置的新版就一个渠道
// 都选不出来。渠道产品页的提醒、服务产品收尾时的提醒与上线向导的判据都照这里判。零依赖，node:test 直接跑。

import type { ProductChannelMappingRecord, ServiceProductRecord } from './api';

/** 这种形态的产品整段就是替客户买渠道面单，没有渠道就什么都办不成。 */
const labelChannelForm = 'LABEL_CHANNEL_SERVICE';

type MappingWindow = Pick<ProductChannelMappingRecord, 'productObjectId' | 'productVersionLabel' | 'effectiveStartsAt' | 'effectiveEndsAt'> & {
  channels: readonly string[];
};
type ProductVersionFacts = Pick<ServiceProductRecord, 'objectId' | 'version'> & { form?: string; effectiveStartsAt?: string };

/** 每个设置编号只留最新一笔：登记册按修订推进，起作用的只有最新那一笔。 */
export function latestMappings<Mapping extends Pick<ProductChannelMappingRecord, 'mappingId' | 'revision'>>(mappings: readonly Mapping[]): Mapping[] {
  const latest = new Map<string, Mapping>();
  for (const mapping of mappings) {
    const held = latest.get(mapping.mappingId);
    if (held === undefined || mapping.revision > held.revision) latest.set(mapping.mappingId, mapping);
  }
  return [...latest.values()];
}

/** 这一笔设置在时点 at（毫秒）上有效。 */
export function mappingCovers(mapping: Pick<MappingWindow, 'effectiveStartsAt' | 'effectiveEndsAt'>, at: number): boolean {
  const start = Date.parse(mapping.effectiveStartsAt);
  const end = mapping.effectiveEndsAt ? Date.parse(mapping.effectiveEndsAt) : Number.POSITIVE_INFINITY;
  return !Number.isNaN(start) && start <= at && at < end;
}

/**
 * 要靠渠道出面单的产品版本。面单渠道形态的一定要；网络服务产品的末端也可以走渠道，走不走看租户自己的登记——同一产品哪一版设了
 * 渠道且没有结束，别的版本就也要；把设置结束掉就是不再走渠道了。择优不看形态，只认设置，所以不能按形态一刀切。
 */
export function versionsNeedingChannels<Product extends ProductVersionFacts>(
  products: readonly Product[],
  mappings: readonly MappingWindow[],
  now: Date,
): Product[] {
  const ended = (mapping: MappingWindow) => mapping.effectiveEndsAt !== undefined && Date.parse(mapping.effectiveEndsAt) <= now.getTime();
  const issuing = new Set(mappings.filter((mapping) => mapping.channels.length > 0 && !ended(mapping)).map((mapping) => mapping.productObjectId));
  return products.filter((product) => product.form === labelChannelForm || issuing.has(product.objectId));
}

/**
 * 在用的、要靠渠道出面单的产品版本里，没有渠道可走的那几个。按版本判而不按产品判：旧版设过渠道、新版没设，按产品看是齐的，旧版
 * 一收尾就断了。还没生效的版本看它生效那一刻。空渠道的设置是登记者明说「没有可走的渠道」：网络服务产品这样登是答过了，面单渠道
 * 产品这样登仍然出不了单。`products` 由调用方筛到在用的。
 */
export function versionsWithoutChannels<Product extends ProductVersionFacts>(
  products: readonly Product[],
  mappings: readonly MappingWindow[],
  now: Date,
): Product[] {
  return versionsNeedingChannels(products, mappings, now).filter((product) => {
    const start = product.effectiveStartsAt ? Date.parse(product.effectiveStartsAt) : Number.NaN;
    const at = Number.isNaN(start) ? now.getTime() : Math.max(now.getTime(), start);
    return !mappings.some(
      (mapping) =>
        mapping.productObjectId === product.objectId &&
        mapping.productVersionLabel === product.version &&
        (mapping.channels.length > 0 || product.form !== labelChannelForm) &&
        mappingCovers(mapping, at),
    );
  });
}
