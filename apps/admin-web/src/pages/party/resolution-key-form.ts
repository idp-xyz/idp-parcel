// 「登记解析键」表单与「解析键」签的纯逻辑（node:test 直接测）。载荷是在线口的形状（服务端 resolutionKeyDocument）；租户不进
// 载荷，取登录身份。
//
// 一行解析键说：这个账户接单时按哪个范围、哪个责任法人候选、哪个选择锚点、要哪几种商业依据去解析。一个账户一行，登下就不改。
// 商业价格政策不在候选里：它要键带价格方向，这个登记面不承载，服务端也拒。

import { wallTimeToRfc3339 } from '../moment';
import type { ResolutionKeyRecord } from './api';
import { labelOf } from './presentation';
import type { CommercialObjectKindName } from './publication-draft-api';
import { publicationKindLabels } from './publication-summary';

export type RequiredBase = Exclude<CommercialObjectKindName, 'PRICE_RULE'>;

const requiredBaseOrder: readonly RequiredBase[] = [
  'SERVICE_PRODUCT',
  'CUSTOMER_CONTRACT',
  'ACCEPTANCE_RULE_PACKAGE',
  'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY',
  'SETTLEMENT_POLICY',
  'CREDIT_POLICY',
  'AUTHORIZATION_RULE',
  'CUSTOMER_SERVICE_RULE',
  'SUPPLIER_AGREEMENT',
];

export const requiredBaseOptions: readonly { value: RequiredBase; label: string }[] = requiredBaseOrder.map((value) => ({
  value,
  label: publicationKindLabels[value],
}));

export interface ResolutionKeyDraft {
  customerAccountId: string;
  scope: string;
  legalEntity: string;
  anchorPolicyVersion: string;
  /** 本地墙钟（带 T）。 */
  anchorAt: string;
  requiredBases: RequiredBase[];
  counterparty: string;
  chargeScope: string;
  currency: string;
  creditLevel: string;
  creditChargeType: string;
}

export function emptyResolutionKeyDraft(): ResolutionKeyDraft {
  return {
    customerAccountId: '',
    scope: '',
    legalEntity: '',
    anchorPolicyVersion: '',
    anchorAt: '',
    requiredBases: [],
    counterparty: '',
    chargeScope: '',
    currency: '',
    creditLevel: '',
    creditChargeType: '',
  };
}

/** 勾选或取消一种依据，结果按候选的次序排，与载荷、列表里的次序一致。 */
export function withRequiredBase(draft: ResolutionKeyDraft, base: RequiredBase, checked: boolean): ResolutionKeyDraft {
  const chosen = new Set(draft.requiredBases);
  if (checked) chosen.add(base);
  else chosen.delete(base);
  return { ...draft, requiredBases: requiredBaseOrder.filter((candidate) => chosen.has(candidate)) };
}

export interface ResolutionKeyGap {
  path: keyof ResolutionKeyDraft;
  text: string;
}

/** 点登记才报的问题，按页面从上到下。各引用在不在册、这几种依据有没有唯一适用的一版，由接单时的解析判。 */
export function resolutionKeyGaps(draft: ResolutionKeyDraft, timeZone: string): ResolutionKeyGap[] {
  const gaps: ResolutionKeyGap[] = [];
  const blank = (path: keyof ResolutionKeyDraft, text: string) => {
    if (String(draft[path]).trim() === '') gaps.push({ path, text });
  };
  blank('customerAccountId', '选一个客户账户。');
  blank('scope', '选商业范围。');
  blank('legalEntity', '选责任法人。');
  blank('anchorPolicyVersion', '锚点政策版本不能留空。');
  if (wallTimeToRfc3339(draft.anchorAt, timeZone) === null) {
    gaps.push({ path: 'anchorAt', text: '锚点时刻要填，格式是 yyyy-mm-dd hh:mm:ss。' });
  }
  if (draft.requiredBases.length === 0) gaps.push({ path: 'requiredBases', text: '至少勾一种必需依据。' });
  if (draft.requiredBases.includes('SETTLEMENT_POLICY')) {
    if (!draft.requiredBases.includes('CUSTOMER_CONTRACT')) {
      gaps.push({ path: 'requiredBases', text: '勾了结算政策就要一并勾客户合同：结算政策按解析出的那一版合同选。' });
    }
    blank('counterparty', '选结算相对方。');
    blank('chargeScope', '费用范围不能留空。');
    blank('currency', '选币种。');
  }
  if (draft.requiredBases.includes('CREDIT_POLICY')) {
    blank('creditLevel', '商业权限等级不能留空。');
    blank('creditChargeType', '费用类型不能留空。');
  }
  return gaps;
}

export interface ResolutionKeyPayload {
  customerAccountId: string;
  scope: string;
  legalEntity: string;
  anchorPolicyVersion: string;
  anchorAt: string;
  requiredBases: RequiredBase[];
  settlement?: { counterparty: string; chargeScope: string; currency: string };
  credit?: { level: string; chargeType: string };
}

/** 组出要送的那一行；还有没填好的格就答 null。没勾结算政策或信用政策时，那一节填过的格也不送。 */
export function resolutionKeyPayload(draft: ResolutionKeyDraft, timeZone: string): ResolutionKeyPayload | null {
  const anchorAt = wallTimeToRfc3339(draft.anchorAt, timeZone);
  if (resolutionKeyGaps(draft, timeZone).length > 0 || anchorAt === null) return null;
  return {
    customerAccountId: draft.customerAccountId.trim(),
    scope: draft.scope.trim(),
    legalEntity: draft.legalEntity.trim(),
    anchorPolicyVersion: draft.anchorPolicyVersion.trim(),
    anchorAt,
    requiredBases: draft.requiredBases,
    ...(draft.requiredBases.includes('SETTLEMENT_POLICY')
      ? {
          settlement: {
            counterparty: draft.counterparty.trim(),
            chargeScope: draft.chargeScope.trim(),
            currency: draft.currency.trim(),
          },
        }
      : {}),
    ...(draft.requiredBases.includes('CREDIT_POLICY')
      ? { credit: { level: draft.creditLevel.trim(), chargeType: draft.creditChargeType.trim() } }
      : {}),
  };
}

/** 表单里有没有还没登记的输入：离开前要不要问一句。 */
export function resolutionKeyDirty(draft: ResolutionKeyDraft): boolean {
  return Object.values(draft).some((value) => (Array.isArray(value) ? value.length > 0 : value.trim() !== ''));
}

/** 「解析键」签上必需依据那一格：按登记的次序逐种中文名。 */
export function requiredBasesText(bases: readonly string[]): string {
  return bases.map((base) => labelOf(publicationKindLabels, base)).join('、');
}

/** 结算那一格：没登结算节就是不要结算依据，不是缺数据。 */
export function resolutionKeySettlementText(key: ResolutionKeyRecord): string {
  if (!key.settlement) return '不要结算依据';
  return `${key.settlement.counterparty} · ${key.settlement.chargeScope} · ${key.settlement.currency}`;
}

/** 信用那一格，同结算那一格。 */
export function resolutionKeyCreditText(key: ResolutionKeyRecord): string {
  if (!key.credit) return '不要信用依据';
  return `${key.credit.level} · ${key.credit.chargeType}`;
}
