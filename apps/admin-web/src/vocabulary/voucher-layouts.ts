// 凭证导出文件的列词表与随产品发布的参考版式。列词与封闭集以 settlementaccounting/domain/voucher_layout.go 为准。
//
// 用友与金蝶各产品、各版本的导入模板列不一样，产品写死一种，换个版本就导不进去；所以版式由租户照自己系统的模板对，这里只给起点。
// 两套软件的参考版式按公开资料整理，没有在真系统里导过，页面照这句话告诉人先拿一张凭证试导。

export type LayoutFile = 'XLSX' | 'CSV' | 'TXT';
export type LayoutEncoding = 'UTF-8' | 'GB18030';
export type LayoutSeparator = 'COMMA' | 'TAB';
export type LayoutDateFormat = 'YYYY-MM-DD' | 'YYYY/M/D' | 'YYYYMMDD';

export const layoutFieldLabels = {
  VOUCHER_DATE: '凭证日期',
  FISCAL_YEAR: '会计年度',
  FISCAL_PERIOD: '会计期间',
  VOUCHER_WORD: '凭证字',
  VOUCHER_NUMBER: '凭证号',
  ENTRY_NUMBER: '分录号',
  ATTACHMENTS: '附件数',
  SUMMARY: '摘要',
  ACCOUNT_CODE: '科目编码',
  ACCOUNT_NAME: '科目名称',
  DEBIT: '借方金额（本位币）',
  CREDIT: '贷方金额（本位币）',
  CURRENCY: '币种',
  RATE: '汇率',
  ORIGINAL_AMOUNT: '原币金额',
  ORIGINAL_DEBIT: '原币借方金额',
  ORIGINAL_CREDIT: '原币贷方金额',
  FOREIGN_AMOUNT: '外币金额（本位币凭证写 0）',
  FOREIGN_RATE: '外币汇率（本位币凭证写 0）',
  CUSTOMER_CODE: '客户编码',
  CUSTOMER_NAME: '客户名称',
  SUPPLIER_CODE: '供应商编码',
  SUPPLIER_NAME: '供应商名称',
  COUNTERPARTY_CODE: '往来单位编码（不分客户供应商）',
  COUNTERPARTY_NAME: '往来单位名称（不分客户供应商）',
  AUXILIARY_ITEM: '核算项目（客户---编码---名称）',
  CONSTANT: '固定内容',
  BLANK: '留空',
} as const;

export type LayoutField = keyof typeof layoutFieldLabels;

/** 缺了哪一格，凭证都拼不回来。与服务端同一份。 */
export const requiredLayoutFields: readonly LayoutField[] = ['VOUCHER_DATE', 'VOUCHER_NUMBER', 'SUMMARY', 'ACCOUNT_CODE', 'DEBIT', 'CREDIT'];

export interface LayoutColumn {
  header: string;
  field: LayoutField;
  constant?: string;
}

export interface VoucherLayout {
  name: string;
  file: LayoutFile;
  encoding?: LayoutEncoding;
  separator?: LayoutSeparator;
  sheet?: string;
  /** 表头之前原样写的一行，只有文本文件有。 */
  preamble?: string;
  headerless?: boolean;
  dateFormat: LayoutDateFormat;
  entryFromZero?: boolean;
  currencyWords?: { currency: string; word: string }[];
  columns: LayoutColumn[];
}

export interface VoucherLayoutTemplate {
  id: string;
  label: string;
  note: string;
  layout: VoucherLayout;
}

const columns = (...pairs: [string, LayoutField][]): LayoutColumn[] => pairs.map(([header, field]) => ({ header, field }));

export const voucherLayoutTemplates: readonly VoucherLayoutTemplate[] = [
  {
    id: 'general',
    label: '通用工作簿',
    note: '凭证上的格都列出来，适合先给会计看，或照财务系统的模板删改。',
    layout: {
      name: '通用工作簿',
      file: 'XLSX',
      sheet: '凭证',
      dateFormat: 'YYYY-MM-DD',
      columns: columns(
        ['凭证日期', 'VOUCHER_DATE'],
        ['会计年度', 'FISCAL_YEAR'],
        ['会计期间', 'FISCAL_PERIOD'],
        ['凭证字', 'VOUCHER_WORD'],
        ['凭证号', 'VOUCHER_NUMBER'],
        ['分录号', 'ENTRY_NUMBER'],
        ['摘要', 'SUMMARY'],
        ['科目编码', 'ACCOUNT_CODE'],
        ['科目名称', 'ACCOUNT_NAME'],
        ['币种', 'CURRENCY'],
        ['汇率', 'RATE'],
        ['原币金额', 'ORIGINAL_AMOUNT'],
        ['借方金额', 'DEBIT'],
        ['贷方金额', 'CREDIT'],
        ['客户编码', 'CUSTOMER_CODE'],
        ['客户名称', 'CUSTOMER_NAME'],
        ['供应商编码', 'SUPPLIER_CODE'],
        ['供应商名称', 'SUPPLIER_NAME'],
      ),
    },
  },
  {
    id: 'yonyou-u8',
    label: '用友 U8 总账工具（TXT）',
    note: '前 11 列的次序有公开资料可查，后面的往来列和首行请对着贵司「总账工具」导出的一份文件核。',
    layout: {
      name: '用友 U8 总账工具',
      file: 'TXT',
      encoding: 'GB18030',
      separator: 'COMMA',
      preamble: '填制凭证,V800',
      headerless: true,
      dateFormat: 'YYYY-MM-DD',
      columns: columns(
        ['制单日期', 'VOUCHER_DATE'],
        ['凭证类别字', 'VOUCHER_WORD'],
        ['凭证号', 'VOUCHER_NUMBER'],
        ['附单据数', 'ATTACHMENTS'],
        ['摘要', 'SUMMARY'],
        ['科目编码', 'ACCOUNT_CODE'],
        ['借方', 'DEBIT'],
        ['贷方', 'CREDIT'],
        ['数量', 'BLANK'],
        ['外币', 'FOREIGN_AMOUNT'],
        ['汇率', 'FOREIGN_RATE'],
        ['制单人', 'BLANK'],
        ['结算方式', 'BLANK'],
        ['票号', 'BLANK'],
        ['票号发生日期', 'BLANK'],
        ['部门编码', 'BLANK'],
        ['个人编码', 'BLANK'],
        ['客户编码', 'CUSTOMER_CODE'],
        ['供应商编码', 'SUPPLIER_CODE'],
      ),
    },
  },
  {
    id: 'kingdee',
    label: '金蝶（工作簿）',
    note: '金蝶各产品的表头叫法不一，请从贵司系统下载凭证导入模板，把表头改成一字不差。',
    layout: {
      name: '金蝶凭证导入',
      file: 'XLSX',
      sheet: '凭证',
      dateFormat: 'YYYY-MM-DD',
      currencyWords: [{ currency: 'CNY', word: '人民币' }],
      columns: columns(
        ['凭证日期', 'VOUCHER_DATE'],
        ['会计年度', 'FISCAL_YEAR'],
        ['会计期间', 'FISCAL_PERIOD'],
        ['凭证字', 'VOUCHER_WORD'],
        ['凭证号', 'VOUCHER_NUMBER'],
        ['分录序号', 'ENTRY_NUMBER'],
        ['摘要', 'SUMMARY'],
        ['科目代码', 'ACCOUNT_CODE'],
        ['科目名称', 'ACCOUNT_NAME'],
        ['币别', 'CURRENCY'],
        ['汇率', 'RATE'],
        ['原币金额', 'ORIGINAL_AMOUNT'],
        ['借方金额', 'DEBIT'],
        ['贷方金额', 'CREDIT'],
        ['附件数', 'ATTACHMENTS'],
        ['核算项目', 'AUXILIARY_ITEM'],
      ),
    },
  },
];
