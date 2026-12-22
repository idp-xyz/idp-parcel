// 供应商协议页「地址 → 视图」的判读（票 commercial-registers-edit-containers/03）。纯函数、只引零依赖的 address-query，node:test 直接跑。
// 两种视图由 hash 的 `?tab=` 定：缺省是目录工作台；`publish` 是「签订协议」登记视图。做法与服务产品页同一套。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

export const SUPPLIER_AGREEMENTS_VIEW_PARAM = 'tab';

export type SupplierAgreementsView = 'catalogue' | 'publish';

export function supplierAgreementsViewOf(hash: string): SupplierAgreementsView {
  return hashQueryValue(hash, SUPPLIER_AGREEMENTS_VIEW_PARAM) === 'publish' ? 'publish' : 'catalogue';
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
/** 办完回哪张标签；不带就回本页目录。 */
export const SUPPLIER_AGREEMENTS_BACK_PARAM = 'back';
/** 本页的标签是为这一次办理临时开的，办完连标签一起关掉。 */
export const SUPPLIER_AGREEMENTS_TEMPORARY_PARAM = 'temporary';
/** 要逐份续签的几份，编号@版本，逗号隔开。 */
export const SUPPLIER_AGREEMENTS_RENEWALS_PARAM = 'renewals';
/** 续签到哪一天（含）：从有效期视图把条的右端拖到那里。 */
export const SUPPLIER_AGREEMENTS_UNTIL_PARAM = 'until';
/** 那一天是什么时候定的，毫秒数；本机草稿比它旧的，截止日以这一次为准。 */
export const SUPPLIER_AGREEMENTS_ASKED_PARAM = 'asked';

const viewOnlyParams = [
  'mode',
  'from',
  'version',
  SUPPLIER_AGREEMENTS_SUPPLIER_PARAM,
  SUPPLIER_AGREEMENTS_ENTITY_PARAM,
  SUPPLIER_AGREEMENTS_SERVICE_PARAM,
  SUPPLIER_AGREEMENTS_NOT_BEFORE_PARAM,
  SUPPLIER_AGREEMENTS_BACK_PARAM,
  SUPPLIER_AGREEMENTS_TEMPORARY_PARAM,
  SUPPLIER_AGREEMENTS_RENEWALS_PARAM,
  SUPPLIER_AGREEMENTS_UNTIL_PARAM,
  SUPPLIER_AGREEMENTS_ASKED_PARAM,
];

/** 进出登记视图的地址：只改视图键，路径与检索词等别的键原样；回目录时键不写，带进来的供应商一并去掉，下次进来是空表单。 */
export function supplierAgreementsViewHash(hash: string, view: SupplierAgreementsView): string {
  const next = hashWithQueryValue(hash, SUPPLIER_AGREEMENTS_VIEW_PARAM, view === 'catalogue' ? '' : view);
  return view === 'catalogue' ? viewOnlyParams.reduce((h, k) => hashWithQueryValue(h, k, ''), next) : next;
}

/** 给这家供应商签协议的地址。 */
export function supplierAgreementForSupplierHash(partyId: string): string {
  return hashWithQueryValue(supplierAgreementsViewHash('#/supplier-agreements', 'publish'), SUPPLIER_AGREEMENTS_SUPPLIER_PARAM, partyId);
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

// 回程只认这一张标签：地址可能是别人发来的，不照着它把人送到任意一页。
const returnTabs: readonly string[] = ['supplier-workspace'];

export function supplierAgreementsReturnOf(hash: string): { tab: string; temporary: boolean } | null {
  const tab = hashQueryValue(hash, SUPPLIER_AGREEMENTS_BACK_PARAM);
  return returnTabs.includes(tab) ? { tab, temporary: hashQueryValue(hash, SUPPLIER_AGREEMENTS_TEMPORARY_PARAM) === '1' } : null;
}

export function withSupplierAgreementsReturn(hash: string, back: { tab: string; temporary: boolean } | null): string {
  if (!back) return hash;
  return hashWithQueryValue(hashWithQueryValue(hash, SUPPLIER_AGREEMENTS_BACK_PARAM, back.tab), SUPPLIER_AGREEMENTS_TEMPORARY_PARAM, back.temporary ? '1' : '');
}

/** 对象页自己改写地址（换页签、换版本）时把来处带上；当前地址没有来处就原样。 */
export const keepSupplierAgreementsReturn = (next: string): string => withSupplierAgreementsReturn(next, supplierAgreementsReturnOf(window.location.hash));

/** 起草一份协议的地址；双方与服务知道几格带几格。 */
export function supplierAgreementDraftHash(known: { supplierId?: string; companyId?: string; service?: string }): string {
  const given: [string, string | undefined][] = [
    [SUPPLIER_AGREEMENTS_SUPPLIER_PARAM, known.supplierId],
    [SUPPLIER_AGREEMENTS_ENTITY_PARAM, known.companyId],
    [SUPPLIER_AGREEMENTS_SERVICE_PARAM, known.service],
  ];
  return given.reduce((hash, [key, value]) => hashWithQueryValue(hash, key, value ?? ''), supplierAgreementsViewHash('#/supplier-agreements', 'publish'));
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
