// 供应商协议的地址。协议的列表在「供应商与采购」，这个模块名下只剩两样：看某一份（对象地址，version-object-address.ts），和填表——
// 签订、续签、变更、复制（`?tab=publish`）。纯函数、只引零依赖的 address-query，node:test 直接跑。

import { ADDRESS_KEYWORD_PARAM, hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

const formParam = 'tab';
const formValue = 'publish';

/** 填表那一页的地址；续签、复制与预填各自往上加键。 */
export const supplierAgreementFormHash = `#/supplier-agreements?${formParam}=${formValue}`;

export function isSupplierAgreementForm(hash: string): boolean {
  return hashQueryValue(hash, formParam) === formValue;
}

/** 「供应商与采购」的地址；带上编号或名称就按它筛好。 */
export function supplierWorkspaceHash(keyword = ''): string {
  return hashWithQueryValue('#/supplier-workspace', ADDRESS_KEYWORD_PARAM, keyword);
}

/** 协议列表原来的地址改道到「供应商与采购」，只带检索词过去；别的筛选那边没有。填表与某一份协议的地址不动。 */
export function migrateSupplierAgreementsHash(hash: string): string {
  if (!/^#\/?supplier-agreements\/?$/.test(hash.split('?')[0]) || isSupplierAgreementForm(hash)) return hash;
  return supplierWorkspaceHash(hashQueryValue(hash, ADDRESS_KEYWORD_PARAM));
}

/**
 * 「签订协议」可以带着供应商进来：往来单位页给一家还没有协议的供应商指路时，把它的编码写进地址，表单的供应商一格照它填好。
 * 只带这一格——我方公司主体、价格表与有效期要签的人自己定。
 */
export const SUPPLIER_AGREEMENTS_SUPPLIER_PARAM = 'supplier';

/** 签约主体也已经定了时一并带上：从「供应商与采购」把供应商或一份协议拖到另一家主体上。 */
export const SUPPLIER_AGREEMENTS_ENTITY_PARAM = 'entity';
/** 冲着哪项服务起草的，表单先勾上它：从服务覆盖的一格里起草。 */
export const SUPPLIER_AGREEMENTS_SERVICE_PARAM = 'service';
/** 双方的合作从什么时候开始；协议默认不早于它生效。 */
export const SUPPLIER_AGREEMENTS_NOT_BEFORE_PARAM = 'notBefore';
/** 要逐份续签的几份，编号@版本，逗号隔开。 */
export const SUPPLIER_AGREEMENTS_RENEWALS_PARAM = 'renewals';
/** 续签到哪一天（含）：从有效期视图把条的右端拖到那里。 */
export const SUPPLIER_AGREEMENTS_UNTIL_PARAM = 'until';
/** 那一天是什么时候定的，毫秒数；本机草稿比它旧的，截止日以这一次为准。 */
export const SUPPLIER_AGREEMENTS_ASKED_PARAM = 'asked';

/** 给这家供应商签协议的地址。 */
export function supplierAgreementForSupplierHash(partyId: string): string {
  return supplierAgreementDraftHash({ supplierId: partyId });
}

/** 地址上带着的供应商；没带或只有空白答空串。 */
export function supplierAgreementsSupplierOf(hash: string): string {
  const supplier = hashQueryValue(hash, SUPPLIER_AGREEMENTS_SUPPLIER_PARAM);
  return supplier.trim() === '' ? '' : supplier;
}

/** 地址上带着的签约主体；没带或只有空白答空串。 */
export function supplierAgreementsEntityOf(hash: string): string {
  return hashQueryValue(hash, SUPPLIER_AGREEMENTS_ENTITY_PARAM).trim();
}

/** 地址上带着的服务类型；没带或只有空白答空串，是不是词表里的词由表单认。 */
export function supplierAgreementsServiceOf(hash: string): string {
  return hashQueryValue(hash, SUPPLIER_AGREEMENTS_SERVICE_PARAM).trim();
}

/** 地址上带着的合作起始时刻；没带或认不出是时刻的答空串。 */
export function supplierAgreementsNotBeforeOf(hash: string): string {
  const at = hashQueryValue(hash, SUPPLIER_AGREEMENTS_NOT_BEFORE_PARAM);
  return Number.isFinite(Date.parse(at)) ? at : '';
}

/** 起草一份协议的地址；双方与服务知道几格带几格。 */
export function supplierAgreementDraftHash(known: { supplierId?: string; companyId?: string; service?: string }): string {
  const given: [string, string | undefined][] = [
    [SUPPLIER_AGREEMENTS_SUPPLIER_PARAM, known.supplierId],
    [SUPPLIER_AGREEMENTS_ENTITY_PARAM, known.companyId],
    [SUPPLIER_AGREEMENTS_SERVICE_PARAM, known.service],
  ];
  return given.reduce((hash, [key, value]) => hashWithQueryValue(hash, key, value ?? ''), supplierAgreementFormHash);
}

export interface RenewalItem {
  objectId: string;
  version: string;
}

/** 只有一份也写上：协议页据它换掉上一回没办完的队列，不写的话会接着那一队往下走。 */
export function withSupplierAgreementRenewals(hash: string, items: readonly RenewalItem[]): string {
  return hashWithQueryValue(hash, SUPPLIER_AGREEMENTS_RENEWALS_PARAM, items.map((i) => i.objectId + '@' + i.version).join(','));
}

/** 地址上点名的几份；缺编号或版本的那一份略过。 */
export function supplierAgreementRenewalsOf(hash: string): RenewalItem[] {
  return hashQueryValue(hash, SUPPLIER_AGREEMENTS_RENEWALS_PARAM)
    .split(',')
    .flatMap((text) => {
      const at = text.lastIndexOf('@');
      return at > 0 && at < text.length - 1 ? [{ objectId: text.slice(0, at), version: text.slice(at + 1) }] : [];
    });
}

/** 定下来的续签截止日。 */
export interface RenewalUntil {
  day: string;
  asked: number;
}

export function withSupplierAgreementUntil(hash: string, until: RenewalUntil): string {
  return hashWithQueryValue(hashWithQueryValue(hash, SUPPLIER_AGREEMENTS_UNTIL_PARAM, until.day), SUPPLIER_AGREEMENTS_ASKED_PARAM, String(until.asked));
}

/** 地址上带着的续签截止日；没带或不像日期的答 null，日子合不合理由续签表单认。 */
export function supplierAgreementsUntilOf(hash: string): RenewalUntil | null {
  const day = hashQueryValue(hash, SUPPLIER_AGREEMENTS_UNTIL_PARAM);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? { day, asked: Number(hashQueryValue(hash, SUPPLIER_AGREEMENTS_ASKED_PARAM)) || 0 } : null;
}
