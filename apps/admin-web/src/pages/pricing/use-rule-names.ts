import { useMemo } from 'react';
import { ruleNamesOf, type RuleNames } from './estimate-steps';
import { parsePriceCardContent } from './price-card-content';
import { usePriceCardContent } from './use-price-card-content';

/** 一版价卡上各条规则叫什么，给「怎么算的」用。还没读到、读不出时是空的，步骤照原句摆。 */
export function useRuleNames(card: { planId: string; planVersion: string; contentDigest: string }): RuleNames {
  const { answer } = usePriceCardContent(card);
  return useMemo(() => {
    try {
      return answer?.kind === 'outcome' && answer.body.outcome === 'PRICE_CARD_CONTENT_FOUND' ? ruleNamesOf(parsePriceCardContent(answer.body.document).feeItems) : new Map();
    } catch {
      return new Map();
    }
  }, [answer]);
}
