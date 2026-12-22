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

/** 进出登记视图的地址：只改视图键，路径与检索词等别的键原样；回目录时键不写，带进来的供应商一并去掉，下次进来是空表单。 */
export function supplierAgreementsViewHash(hash: string, view: SupplierAgreementsView): string {
  const next = hashWithQueryValue(hash, SUPPLIER_AGREEMENTS_VIEW_PARAM, view === 'catalogue' ? '' : view);
  return view === 'catalogue' ? ['mode','from','version',SUPPLIER_AGREEMENTS_SUPPLIER_PARAM].reduce((h,k)=>hashWithQueryValue(h,k,''),next) : next;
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
