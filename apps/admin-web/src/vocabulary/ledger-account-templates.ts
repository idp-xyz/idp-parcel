// 随产品发布的两套会计科目参考模板：按《企业会计准则》（财会〔2006〕18 号附录，合同负债随 2017 年修订的收入准则增设）与
// 《小企业会计准则》（财会〔2011〕17 号附录）的一级科目编号，只收结算对接用得到的那几个，加物流企业常见的明细。
//
// 模板是参考配置，不是租户取值：附录说科目编号供参考、明细由企业自设，租户财务系统里的编码与名称才算数。所以模板只在「账务 →
// 会计科目」页上供勾选采用，采用后照财务系统改；不会自己登进任何租户。产品不记账，模板也就不收银行存款以外的资产、负债明细，
// 不收应交税费——税在租户的财务系统与发票里。

export type LedgerAccountCategory = 'ASSET' | 'LIABILITY' | 'COMMON' | 'EQUITY' | 'COST' | 'PROFIT_LOSS';
export type BalanceDirection = 'DEBIT' | 'CREDIT';

export const ledgerAccountCategoryLabels: Record<LedgerAccountCategory, string> = {
  ASSET: '资产类',
  LIABILITY: '负债类',
  COMMON: '共同类',
  EQUITY: '所有者权益类',
  COST: '成本类',
  PROFIT_LOSS: '损益类',
};

export const balanceDirectionLabels: Record<BalanceDirection, string> = { DEBIT: '借', CREDIT: '贷' };

export interface LedgerAccountTemplateEntry {
  code: string;
  name: string;
  category: LedgerAccountCategory;
  direction: BalanceDirection;
  parent?: string;
  /** 这个科目在物流结算里记什么。 */
  note?: string;
}

export interface LedgerAccountTemplate {
  id: 'enterprise' | 'small-enterprise';
  label: string;
  /** 适用谁，选模板时给财务看。 */
  appliesTo: string;
  entries: readonly LedgerAccountTemplateEntry[];
}

type Shape = Omit<LedgerAccountTemplateEntry, 'code' | 'parent'>;

/** 一级科目连同明细：明细编码是上级编码接两位序号，与用友、金蝶的默认分级一致；租户的分级不同就采用后改。 */
function withDetails(code: string, top: Shape, details: readonly [name: string, note?: string][] = []): LedgerAccountTemplateEntry[] {
  return [
    { code, ...top },
    ...details.map(([name, note], index) => ({
      code: `${code}${String(index + 1).padStart(2, '0')}`,
      name,
      category: top.category,
      direction: top.direction,
      parent: code,
      note,
    })),
  ];
}

const incomeDetails: readonly [string, string?][] = [
  ['运费收入', '干线、末端派送与基础运费'],
  ['附加费收入', '燃油、偏远、住宅、超长超重等附加费'],
  ['报关清关收入', '本公司自己提供的报关、清关服务；代垫的税费不在这里'],
  ['仓储收入', '入库、存储、出库与订单处理'],
  ['增值服务收入', '保价、签收、改派、贴标等增值服务'],
];

const costDetails: readonly [string, string?][] = [
  ['运费成本', '付给承运商、派送商的运费'],
  ['附加费成本', '承运商收的燃油、偏远等附加费'],
  ['报关清关成本', '付给报关行、清关代理的服务费'],
  ['仓储成本', '付给仓库的作业与存储费'],
  ['增值服务成本', '保险、签收、改派等外购服务'],
];

/** 两套准则共用的资产、负债科目：编号在两个附录里相同。 */
function sharedBalanceSheet(withContractLiability: boolean): LedgerAccountTemplateEntry[] {
  return [
    ...withDetails('1002', { name: '银行存款', category: 'ASSET', direction: 'DEBIT', note: '收付款核销对到的银行账户' }),
    ...withDetails('1122', { name: '应收账款', category: 'ASSET', direction: 'DEBIT', note: '客户欠的运费等，按客户辅助核算' }),
    ...withDetails('1123', { name: '预付账款', category: 'ASSET', direction: 'DEBIT', note: '预付给供应商的款，按供应商辅助核算' }),
    ...withDetails('1221', { name: '其他应收款', category: 'ASSET', direction: 'DEBIT' }, [
      ['代垫款项', '替客户垫付、再向客户收回的钱，如代垫的关税与查验费；代理人身份收付，不算收入'],
    ]),
    ...withDetails('2202', { name: '应付账款', category: 'LIABILITY', direction: 'CREDIT', note: '欠承运商、仓库等供应商的钱，按供应商辅助核算' }),
    ...withDetails('2203', { name: '预收账款', category: 'LIABILITY', direction: 'CREDIT', note: '客户预付的运费' }),
    ...(withContractLiability
      ? withDetails('2205', { name: '合同负债', category: 'LIABILITY', direction: 'CREDIT', note: '已收客户款、服务还没完成的部分（收入准则）' })
      : []),
    ...withDetails('2241', { name: '其他应付款', category: 'LIABILITY', direction: 'CREDIT' }, [
      ['代收款项', '先向客户收、再转付给他人的钱；代理人身份收付，不算收入'],
    ]),
  ];
}

export const ledgerAccountTemplates: readonly LedgerAccountTemplate[] = [
  {
    id: 'enterprise',
    label: '企业会计准则（一般企业）',
    appliesTo: '执行《企业会计准则》的企业：上市公司、大中型企业与选用它的小企业。收入成本科目在 6 字头。',
    entries: [
      ...sharedBalanceSheet(true),
      ...withDetails('6001', { name: '主营业务收入', category: 'PROFIT_LOSS', direction: 'CREDIT' }, incomeDetails),
      ...withDetails('6051', { name: '其他业务收入', category: 'PROFIT_LOSS', direction: 'CREDIT', note: '主营以外的收入' }),
      ...withDetails('6401', { name: '主营业务成本', category: 'PROFIT_LOSS', direction: 'DEBIT' }, costDetails),
      ...withDetails('6402', { name: '其他业务成本', category: 'PROFIT_LOSS', direction: 'DEBIT', note: '其他业务收入对应的成本' }),
      ...withDetails('6603', { name: '财务费用', category: 'PROFIT_LOSS', direction: 'DEBIT' }, [['汇兑损益', '外币费用按本位币换算产生的差额']]),
    ],
  },
  {
    id: 'small-enterprise',
    label: '小企业会计准则',
    appliesTo: '执行《小企业会计准则》的小型企业。收入成本科目在 5 字头，不设合同负债，预收的款记预收账款。',
    entries: [
      ...sharedBalanceSheet(false),
      ...withDetails('5001', { name: '主营业务收入', category: 'PROFIT_LOSS', direction: 'CREDIT' }, incomeDetails),
      ...withDetails('5051', { name: '其他业务收入', category: 'PROFIT_LOSS', direction: 'CREDIT', note: '主营以外的收入' }),
      ...withDetails('5401', { name: '主营业务成本', category: 'PROFIT_LOSS', direction: 'DEBIT' }, costDetails),
      ...withDetails('5402', { name: '其他业务成本', category: 'PROFIT_LOSS', direction: 'DEBIT', note: '其他业务收入对应的成本' }),
      ...withDetails('5603', { name: '财务费用', category: 'PROFIT_LOSS', direction: 'DEBIT' }, [['汇兑损益', '外币费用按本位币换算产生的差额']]),
    ],
  },
];
