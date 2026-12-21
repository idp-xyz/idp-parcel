import type { QuotationSendDetailBody } from './quotation-api';

// 客户点头之后，到「新运单按这套价算」还差哪几步。各步是服务端读回来的事实，这里只排次序、配词。

type Progress = Pick<
  QuotationSendDetailBody,
  'reading' | 'priceOnRegister' | 'selectsNow' | 'scopeNamed' | 'pricingScope' | 'validAcceptance' | 'publicationRequirement' | 'effectivenessNextStep'
>;

export interface QuotationStep {
  id: 'acceptance' | 'contract' | 'publication' | 'period';
  label: string;
  done: boolean;
  /** 没做也不挡后面的步子。 */
  optional?: boolean;
}

/** 这条报价还会不会走到生效：拒绝、过期、作废、价格先撤下的都到此为止，再摆进度只会误导人去办。 */
export function quotationStillLeadsSomewhere(reading: string | undefined): boolean {
  return reading === 'PENDING' || reading === 'NOT_YET_VALID' || reading === 'ACCEPTED';
}

export function quotationSteps(detail: Progress): QuotationStep[] {
  return [
    {
      id: 'acceptance',
      label: '客户接受这条报价',
      done: detail.validAcceptance === true,
      ...(detail.publicationRequirement === 'REQUIRED' ? {} : { optional: true }),
    },
    { id: 'contract', label: '客户现在的合同写明了这个价格范围', done: detail.scopeNamed === true },
    { id: 'publication', label: '这版价格表已经发布', done: detail.priceOnRegister === true },
    { id: 'period', label: '这版价格表现在在适用期内，没被新版接替', done: detail.selectsNow === true },
  ];
}

export type QuotationNextAction = 'contract' | 'publish' | 'price-card';

/** 下一步做什么。发布这一步要引用一条已接受的报价，客户没接受之前引用不了，所以那时先说等客户。 */
export function quotationNextStep(detail: Progress): { text: string; action?: QuotationNextAction } {
  switch (detail.reading) {
    case 'REJECTED':
      return { text: '客户拒绝了，这条到此为止。要再报：调好价格后，从价格表重新发出一条。', action: 'price-card' };
    case 'VOIDED':
      return { text: '这条已经作废，客户不能再接受。要再报，从价格表重新发出一条。', action: 'price-card' };
    case 'EXPIRED':
      return { text: '到期时没有答复。客户其实在有效期内答复过的，可以在下面补记；要继续报，从价格表重新发出一条。', action: 'price-card' };
    case 'REFERENCED_PRICE_WITHDRAWN':
      return { text: '这版价格已经撤下。要继续报，从价格表换一版重新发出。', action: 'price-card' };
    default:
  }
  switch (detail.effectivenessNextStep) {
    case 'ALREADY_EFFECTIVE':
      return {
        text:
          detail.validAcceptance === true
            ? '这位客户已经在用这套价格，不用再做什么。'
            : '这位客户已经在用这套价格。这一条客户答复了就记一笔，没答复的到期自己失效。',
      };
    case 'NOT_SELECTABLE':
      return { text: '价格表已发布，但现在不在适用期内，或已被新版接替、停用，新运单用不上它。', action: 'price-card' };
    case 'CANNOT_PUBLISH':
      return { text: '这版价格已经撤下，不能发布。请从价格表换一版重新报。', action: 'price-card' };
    default:
  }
  if (detail.validAcceptance !== true) {
    return { text: detail.reading === 'NOT_YET_VALID' ? '还没到有效期。' : '等客户答复，收到后在下面记一笔。' };
  }
  if (detail.effectivenessNextStep === 'PUBLISH_CARD') return { text: '客户已接受，合同也写明了，只差发布这版价格表。', action: 'publish' };
  return {
    text: `客户已接受。接着给客户签订一版合同，写明价格范围${detail.pricingScope ? ` ${detail.pricingScope}` : ''}；合同生效后的新运单才按这套价算。`,
    action: 'contract',
  };
}

/** 合同已指名、价格是没撤下也没发布过的已批准草稿，并且客户接受了：发布要引用一条已接受的报价，没接受的引用必被拒。 */
export function quotationCanPublish(input: {
  lane: string;
  scopeNamed?: boolean;
  priceOnRegister?: boolean;
  referencedDraftWithdrawn?: boolean;
  validAcceptance?: boolean;
}): boolean {
  return (
    input.lane === 'APPROVED_DRAFT' &&
    input.scopeNamed === true &&
    input.priceOnRegister !== true &&
    input.referencedDraftWithdrawn !== true &&
    input.validAcceptance === true
  );
}

export function quotationPublicationRequirementText(requirement: string | undefined): string {
  switch (requirement) {
    case 'REQUIRED':
      return '贵公司规定：报过价的价格表，要先有客户接受才能发布。';
    case 'NOT_REQUIRED':
      return '贵公司规定：客户没接受也可以先发布价格表。';
    default:
      return '贵公司还没定：报过价的价格表，发布前要不要先有客户接受。没定之前不拦。';
  }
}

export const quotationPublicationRequirementOutcomeLabels: Record<string, string> = {
  RECORDED: '已保存。',
  ALREADY_RECORDED: '已经是这样定的，没有改动。',
  CONTENT_CONFLICT: '已经定过另一种，没有覆盖。',
};
