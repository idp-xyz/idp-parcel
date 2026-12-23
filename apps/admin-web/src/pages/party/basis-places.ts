// 接单要的每一种依据在哪一页看、缺了去哪一页登。纯函数。
import type { CommercialPolicyKind } from './api';
import { ADDRESS_KEYWORD_PARAM, hashWithQueryValue } from '../../templates/address-query';
import { channelAskHash } from './channel-workspace-address';
import { policiesHash } from './commercial-policies-address';
import { supplierAgreementFormHash } from './supplier-agreements-address';
import { versionObjectHash } from './version-object-address';

const registers: readonly string[] = ['ACCEPTANCE_RULE_PACKAGE', 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY', 'SETTLEMENT_POLICY', 'CREDIT_POLICY', 'CUSTOMER_SERVICE_RULE', 'AUTHORIZATION_RULE'];
const pages: Readonly<Record<string, string>> = { SERVICE_PRODUCT: 'service-products', CUSTOMER_CONTRACT: 'party-contracts', SUPPLIER_AGREEMENT: 'supplier-agreements' };

/** 找到的那一版的整页；不知道是哪一版时是空串。 */
export function basisSeenAt(kind: string, objectId: string | undefined, version: string | undefined): string {
  if (!objectId || !version) return '';
  if (registers.includes(kind)) return versionObjectHash('commercial-policies', objectId, version, { register: kind });
  return pages[kind] ? versionObjectHash(pages[kind], objectId, version) : '';
}
/** 缺了、或同时有两份时去的那本册；合同在本页办，不给地址。`contract` 是接单时找到的那份合同，怎么结照着它定。 */
export function basisBookAt(kind: string, contract = ''): string {
  if (!registers.includes(kind)) return kind === 'SERVICE_PRODUCT' ? '#/service-products' : kind === 'SUPPLIER_AGREEMENT' ? '#/supplier-workspace' : '';
  const at = policiesHash('#/commercial-policies', { tab: 'registers', register: kind as CommercialPolicyKind });
  return kind === 'SETTLEMENT_POLICY' && contract ? hashWithQueryValue(at, ADDRESS_KEYWORD_PARAM, contract) : at;
}
/** 缺了去登一份：直接打开那本册的空表单。怎么结是照着合同定的，去那份合同那一行。 */
export function basisAddAt(kind: string, contract = ''): string {
  if (kind === 'SERVICE_PRODUCT') return channelAskHash({ open: 'product' });
  if (kind === 'SUPPLIER_AGREEMENT') return supplierAgreementFormHash;
  if (kind === 'SETTLEMENT_POLICY') return basisBookAt(kind, contract);
  return registers.includes(kind) ? policiesHash('#/commercial-policies', { tab: 'publish', register: kind as CommercialPolicyKind }) : '';
}
