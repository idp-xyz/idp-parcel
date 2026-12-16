import { useMemo } from 'react';
import type { ApiResult } from '../catalogue-api';
import { listChannelSelectionSourcings } from '../channel-selection/api';
import { pricingAnswersDomain } from '../pricing/pricing-writes';
import type { ChannelRegisters } from './channel-readiness';
import { useLoaded } from './PublicationFormFields';
import { everyChannelAccountUse, everyChannelProduct, everyProductChannelMapping, everyPriceCard, everyServiceProduct, everySupplierAgreement } from './whole-register';

/** 读到了给整册，答不出给 null：没读到与没有是两件事，判的那一侧分开说。 */
function rowsOrNull<Row>(answer: ApiResult<Row[]> | null): Row[] | null {
  return answer?.kind === 'outcome' ? answer.body : null;
}

/**
 * 渠道产品页三签与各表单共用的几本整册。都经取数层，三签同时挂着也各只读一次；本页的写口答到后整域作废，自己重取。择优取数不
 * 归参与方、那边登了不会作废这一份，所以打开时现问一遍。`settled` 为假时还有册在路上，先别急着说缺。
 */
export function useChannelRegisters(): { registers: ChannelRegisters; settled: boolean } {
  const channels = useLoaded(everyChannelProduct);
  const products = useLoaded(everyServiceProduct);
  const mappings = useLoaded(everyProductChannelMapping);
  const uses = useLoaded(everyChannelAccountUse);
  const agreements = useLoaded(everySupplierAgreement);
  const cards = useLoaded(everyPriceCard, { domain: pricingAnswersDomain });
  const sourcings = useLoaded(listChannelSelectionSourcings, { fresh: true });
  return useMemo(
    () => ({
      registers: {
        channels: rowsOrNull(channels),
        products: rowsOrNull(products),
        mappings: rowsOrNull(mappings),
        uses: rowsOrNull(uses),
        agreements: rowsOrNull(agreements),
        cards: rowsOrNull(cards),
        sourcings: sourcings?.kind === 'outcome' ? sourcings.body.rows : null,
      },
      settled: [channels, products, mappings, uses, agreements, cards, sourcings].every((answer) => answer !== null),
    }),
    [channels, products, mappings, uses, agreements, cards, sourcings],
  );
}
