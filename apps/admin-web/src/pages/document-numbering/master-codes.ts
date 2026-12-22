export const masterNames = {
  LEGAL_ENTITY: '公司主体',
  BUSINESS_PARTY: '往来单位',
  CUSTOMER: '客户',
  SUPPLIER: '供应商',
  CUSTOMER_ACCOUNT: '客户账户',
  SERVICE_PRODUCT: '服务产品',
  SUPPLIER_AGREEMENT: '供应商协议',
  CUSTOMER_CONTRACT: '客户合同',
  SETTLEMENT_POLICY: '结算政策',
  ACCEPTANCE_RULE_PACKAGE: '接单规则包',
  PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY: '接受前财务控制策略',
  PRICE_RULE: '价格政策',
  CREDIT_POLICY: '信用政策',
  CUSTOMER_SERVICE_RULE: '客户服务规则',
  AUTHORIZATION_RULE: '授权规则',
  COMMERCIAL_SCOPE: '业务范围',
  CHANNEL_PRODUCT: '渠道产品',
  LOGISTICS_NODE: '网点',
  NETWORK_CONNECTION: '网络连接',
  NETWORK_LINE: '线路',
  SERVICE_AREA: '服务区域',
  ROUTE_STRATEGY: '路线策略',
  WAREHOUSE: '仓库',
  LOCATION_TYPE: '库位类型',
  PACKAGING_MATERIAL: '包材',
} as const;
export type MasterKind = keyof typeof masterNames;
export const masterKinds = Object.keys(masterNames) as MasterKind[];

export interface MasterFormat {
  prefix: string;
  width: number;
  start: number;
  allowManual: boolean;
}

export interface MasterChange extends MasterFormat {
  kind: MasterKind;
  revision: number;
  reason: string;
}

export interface MasterRule extends MasterFormat {
  kind: MasterKind;
  space: MasterKind;
  revision: number;
  count: number;
  pending: number;
  last: string;
  high: number;
  next: string;
  history: (MasterFormat & { revision: number; at: string; by: string; reason: string })[];
}

export interface MasterAnswer {
  outcome: 'PREVIEW' | 'UNCHANGED' | 'REGISTERED' | 'ASSIGNED' | 'STALE_RULE' | 'EXHAUSTED' | 'REQUEST_CONFLICT' | 'PREFIX_CONFLICT';
  code?: string;
  conflictKind?: MasterKind;
  high?: number;
}

export function masterTemplate(format: MasterFormat) {
  return `${format.prefix}-{seq:${format.width}}`;
}

// 复制历史格式时仍以当前版本做并发校验。客户和供应商沿用往来单位此刻的手填权限。
export function changeOf(rule: MasterRule, format: MasterFormat = rule): MasterChange {
  const { kind, revision } = rule;
  const { prefix, width, start } = format;
  const allowManual = rule.space === kind ? format.allowManual : rule.allowManual;
  return { kind, revision, prefix, width, start, allowManual, reason: '' };
}

export function formatIssues(draft: MasterChange) {
  const errors: Partial<Record<'prefix' | 'width' | 'start', string>> = {};
  if (!/^[A-Z][A-Z0-9]{0,11}$/.test(draft.prefix)) errors.prefix = '前缀以英文字母开头，限 1 至 12 位大写字母或数字。';
  if (!Number.isInteger(draft.width) || draft.width < 1 || draft.width > 12) errors.width = '流水位数须为 1 至 12 的整数。';
  if (!Number.isSafeInteger(draft.start) || draft.start < 1 || draft.start > 999999999999) errors.start = '起始流水须为不超过 12 位的正整数。';
  return errors;
}

export function masterIssue(answer: MasterAnswer) {
  switch (answer.outcome) {
    case 'PREFIX_CONFLICT': return `前缀已由「${answer.conflictKind ? masterNames[answer.conflictKind] : '其他规则'}」使用，请换一个前缀。`;
    case 'STALE_RULE': return '规则已更新，请刷新后重试。';
    case 'EXHAUSTED': return '当前前缀的流水已用完，请更换前缀。';
    case 'REQUEST_CONFLICT': return '本次取号请求已用于其他操作，请重新建档。';
    default: return '';
  }
}

export function visibleMasterRules(rows: MasterRule[], search: string, filter: string) {
  const q = search.trim().toUpperCase();
  return rows.filter(r => (filter === 'ALL' || (filter === 'CUSTOM' ? r.revision > 0 : !r.revision))
    && [masterNames[r.kind], r.prefix, r.next, r.last, r.kind].some(s => s.toUpperCase().includes(q)))
    .sort((a, b) => masterKinds.indexOf(a.kind) - masterKinds.indexOf(b.kind));
}
