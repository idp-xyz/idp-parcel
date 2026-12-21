// 界面用语词典 · 单据编号（设置 → 编号规则 → 单据编号，ADR-0355 决定五、六、八）。
//
// 规则册读口与预览口交回的全是码：类型代码（`SHIPMENT`）、重置周期（`MONTHLY`）、日期时区来路、登记拒因
// （`TEMPLATE_REPEATS_ACROSS_PERIODS`）。运营看的是「运单」「每月从 1 重排」「格式缺了年」。这里收随产品发布的界面词，
// 和 status.ts 一样一处定义；本册只追加条目，不改别的册。
//
// 码的出处是 internal/platform/docnumber 与它的 HTTP 口（docnumberhttp 包注释是契约）；各上下文改了自己那一类的声明
// （例如 04、05 核定某类其实有开立方业务时区）时，界面词不用跟着改——词按码给，来路按读口答的来路说。
//
// 查不到的码**不在这里猜**：调用方（pages/document-numbering/rows.ts）把它如实露出并说「界面还没有这一类的叫法」，
// 不把码当成中文词端上屏，也不悄悄丢掉一行。

/** 一类单据在界面上的叫法：单据名与它的号叫什么。ADR-0355 决定十一：委托的单据号在界面上叫「运单号」。 */
export interface DocumentTypeWords {
  name: string;
  numberName: string;
}

/**
 * 各上下文声明进规则册的单据：ADR-0355 决定二所列的那些，加仓配声明的入库预报、出库请求、退货预报。单据名取管理台各页
 * 已在用的叫法，不另造；仓配三类的号名取作业台上扫的那个叫法（「扫入库单号」「扫出库单号」）。
 */
export const documentTypeWords: Readonly<Record<string, DocumentTypeWords>> = {
  SHIPMENT: { name: '运单', numberName: '运单号' },
  CUSTOMER_STATEMENT: { name: '客户对账单', numberName: '对账单号' },
  STATEMENT_DISPUTE: { name: '对账单争议', numberName: '争议号' },
  AUDITED_PAYABLE: { name: '审核应付', numberName: '应付单号' },
  EXCEPTION_CASE: { name: '异常案件', numberName: '案件号' },
  CLAIM: { name: '客户索赔', numberName: '索赔号' },
  CUSTOMS_CASE: { name: '清关单', numberName: '清关单号' },
  DELIVERY_PRE_ADVICE: { name: '客户送货预报', numberName: '预报号' },
  DELIVERY_HANDOVER_NOTE: { name: '送货交接单', numberName: '交接单号' },
  BOOKING: { name: '订舱', numberName: '订舱号' },
  TRANSPORT_COMMISSION: { name: '运输委托', numberName: '委托号' },
  INBOUND_PRE_ADVICE: { name: '入库预报', numberName: '入库单号' },
  OUTBOUND_REQUEST: { name: '出库请求', numberName: '出库单号' },
  RETURN_PRE_ADVICE: { name: '退货预报', numberName: '退货单号' },
};

/**
 * 每类单据用在哪一块业务上，取管理台导航分组的叫法。只为让第一次来的人在十几行里找得到「订舱号」「交接单号」是谁的号；
 * 表里没有的类型不猜，那一格留空。
 */
export const documentTypeAreaWords: Readonly<Record<string, string>> = {
  SHIPMENT: '运单',
  CUSTOMER_STATEMENT: '结算',
  STATEMENT_DISPUTE: '结算',
  AUDITED_PAYABLE: '结算',
  EXCEPTION_CASE: '异常与索赔',
  CLAIM: '异常与索赔',
  CUSTOMS_CASE: '清关',
  DELIVERY_PRE_ADVICE: '网点作业',
  DELIVERY_HANDOVER_NOTE: '网点作业',
  BOOKING: '运输',
  TRANSPORT_COMMISSION: '运输',
  INBOUND_PRE_ADVICE: '仓配',
  OUTBOUND_REQUEST: '仓配',
  RETURN_PRE_ADVICE: '仓配',
};

/** 重置周期（docnumber.ResetPeriod 的封闭五值）：列上的短词与详情里的一句。 */
export const resetPeriodWords: Readonly<Record<string, { short: string; sentence: string }>> = {
  DAILY: { short: '按日', sentence: '流水每天从 1 起重新数' },
  MONTHLY: { short: '按月', sentence: '流水每月从 1 起重新数' },
  QUARTERLY: { short: '按季', sentence: '流水每季从 1 起重新数' },
  YEARLY: { short: '按年', sentence: '流水每年从 1 起重新数' },
  CONTINUOUS: { short: '不重置', sentence: '流水一直往下数，不重新从 1 起' },
};

const resetPeriodEvery: Readonly<Record<string, string>> = { DAILY: '每天', MONTHLY: '每月', QUARTERLY: '每季', YEARLY: '每年' };

/** 起始流水不是 1 时「流水重排」那一句：每个周期数起的是起始流水，照说「从 1 起」就说错了。认不出的周期码答空串。 */
export function resetSentenceFrom(code: string, startSequence: number): string {
  const every = resetPeriodEvery[code];
  if (every !== undefined) return `流水${every}从 ${startSequence} 起重新数`;
  if (code === 'CONTINUOUS') return `流水从 ${startSequence} 起一直往下数，不重排`;
  return '';
}

/**
 * 开立方业务时区的那一方叫什么（ADR-0355 决定七点名网点与结算账户）。读口只答「按开立方业务时区」，不答开立方是谁；
 * 这里按类型给一句人话，表里没有的类型说「开立方」——声明改了也不至于说错。
 */
export const issuerWordsByType: Readonly<Record<string, string>> = {
  CUSTOMER_STATEMENT: '结算账户',
  // 争议按被争对账单那个结算账户、审核应付按应付归入的结算账户（settlement-accounting CONTEXT，票 document-numbering/05）。
  STATEMENT_DISPUTE: '结算账户',
  AUDITED_PAYABLE: '结算账户',
  DELIVERY_PRE_ADVICE: '网点',
  DELIVERY_HANDOVER_NOTE: '网点',
  // 仓配三类按交仓登记的业务时区（warehousefulfillment 的单据号类型声明）。
  INBOUND_PRE_ADVICE: '仓',
  OUTBOUND_REQUEST: '仓',
  RETURN_PRE_ADVICE: '仓',
};

export const genericIssuerWord = '开立方';

/**
 * 登记拒因（docnumberhttp 的 reasonCodes 一表，登记口与预览口共用）：每条说清为什么不能登、怎么改。
 * `MALFORMED_REQUEST` 也在这一表：登记口拿它答「格式或生效时刻没填」。
 */
export const registrationRejectionWords: Readonly<Record<string, string>> = {
  DOCUMENT_TYPE_NOT_DECLARED: '系统里没有这一类单据；请刷新页面后重试，仍不行请联系产品支持。',
  TEMPLATE_UNPARSEABLE:
    '格式里有认不出的写法：花括号里只能写下面列出的部件（如 {yyyy}、{seq:6}），花括号要成对；格式也不能是空的。',
  TEMPLATE_WITHOUT_SEQUENCE: '格式里没有流水号。每个号都要带一段流水（{seq} 或加扰流水），只靠日期或随机数会出重复的号。',
  TEMPLATE_NEEDS_UNSUPPLIED_VALUE:
    '格式用了这类单据开立时给不出取值的部件——每类单据只能用「加一段」里列出的那几种（例如运单能带客户账户，带不了网点）。' +
    '给不出取值的部件会出成空的一段，号就少了一截，所以不能登记。',
  CHECK_DIGIT_INCOMPLETE:
    '校验位只配了一半：格式里有校验位就要选一种算法，选了算法格式里就要有校验位这一段。',
  CHECK_ALGORITHM_NOT_RECOGNIZED: '认不出这种校验位算法，请从列表里选一种。',
  START_SEQUENCE_OUT_OF_RANGE: '流水从几数起要填 1 到 999999999999 之间的整数。',
  TEMPLATE_UNRENDERABLE:
    '按这个格式出的号不能用：格式最多 64 个字符、出来的号最多 40 个字符，号里也不能有空格或换行。',
  TEMPLATE_REPEATS_ACROSS_PERIODS:
    '这个格式会在不同周期出同一个号：流水每个周期重新数，而格式里缺了比重置周期更粗的日期部件（例如按月重排却不带年、' +
    '按日重排却不带月或年），下个周期就会出和上个周期一样的号。把年（以及月）加进格式即可。',
  SCRAMBLE_SECRET_NOT_CONFIGURED:
    '格式用了加扰流水，但本公司还没有加扰密钥。先点本页右上的「加扰密钥」生成一把，再登记；不想用加扰就改成普通流水。',
  TIME_ZONE_NOT_RECOGNIZED: '认不出这个时区名，请从列表里选一个。',
  MALFORMED_REQUEST: '提交的内容不完整或写法不对：格式与生效时刻都要填。',
};

/** 两个登记口在 201 / 200 上答的三种结果（docnumber.RegistrationOutcome）。 */
export const registrationOutcomeWords: Readonly<Record<string, string>> = {
  VERSION_REGISTERED: '已登记',
  VERSION_EXISTING: '册上已有完全相同的一版，没有重复登记',
  EFFECTIVE_FROM_TAKEN: '这个生效时刻已经登过另一版；规则只增不改，请换一个生效时刻',
};

/** 模板部件的一条说明：写法、叫法、例子与说明。 */
export interface TemplateTokenGuide {
  /** 填进格式里的写法，例如 `{yyyy}`。带 N 的写法里 N 由插入时选的位数替换。 */
  token: string;
  label: string;
  example: string;
  note?: string;
}

/** 校验位算法的叫法（docnumber.CheckAlgorithm）。 */
export const checkAlgorithmWords: Readonly<Record<string, string>> = {
  NONE: '不带校验位',
  MOD10: '模 10（GS1，条码与箱唛常用）',
  LUHN: 'Luhn（银行卡号用的那一种）',
  MOD11: '模 11（余 10 时写成 X）',
};

/** 校验位那一段在列表与版本里的短写法。 */
export const checkAlgorithmShortWords: Readonly<Record<string, string>> = {
  NONE: '不带',
  MOD10: '模 10',
  LUHN: 'Luhn',
  MOD11: '模 11',
};

/**
 * 随开立方取值的部件在每类单据上叫什么（各上下文的单据号类型声明里的 Context）。同是 `{site}`，交接单上是网点、
 * 入库预报上是仓；表里没有的类型用通用叫法。
 */
export const contextTokenWordsByType: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  SHIPMENT: { owner: '客户账户' },
  CUSTOMER_STATEMENT: { le: '法人' },
  STATEMENT_DISPUTE: { le: '法人' },
  AUDITED_PAYABLE: { le: '法人' },
  DELIVERY_PRE_ADVICE: { site: '网点' },
  DELIVERY_HANDOVER_NOTE: { site: '网点' },
  INBOUND_PRE_ADVICE: { site: '仓', owner: '货主' },
  OUTBOUND_REQUEST: { site: '仓', owner: '货主' },
  RETURN_PRE_ADVICE: { site: '仓', owner: '货主' },
};

export const genericContextTokenWords: Readonly<Record<string, string>> = {
  le: '法人',
  site: '网点或仓',
  owner: '客户或货主',
};

export function contextTokenWord(documentType: string | undefined, token: string): string {
  return (documentType ? contextTokenWordsByType[documentType]?.[token] : undefined) ?? genericContextTokenWords[token] ?? token;
}

/**
 * 给填格式的人看的部件说明（ADR-0355 决定五）。这里只列每类单据都能用的部件；校验位与随开立方取值的部件按类型另加
 * （checkTokenGuide、contextTokenGuideOf）。花括号以外的字原样出现在号里。
 */
export const templateTokenGuide: readonly TemplateTokenGuide[] = [
  { token: '{yyyy}', label: '年', example: '2026' },
  { token: '{yy}', label: '年（两位）', example: '26' },
  { token: '{mm}', label: '月', example: '11' },
  { token: '{dd}', label: '日', example: '02' },
  { token: '{q}', label: '季度', example: '4', note: '一年四季，写成 1 到 4' },
  {
    token: '{seq:N}',
    label: '流水号',
    example: '{seq:5} → 00042',
    note: '冒号后的数字是最少位数，不足补零；数满了照常进位，不截断',
  },
  {
    token: '{seqx:N}',
    label: '加扰流水',
    example: '{seqx:6} → 803571',
    // 密钥由本公司在这一页上生成。这一句与登记被拒时那句（SCRAMBLE_SECRET_NOT_CONFIGURED）说同一件事、指同一个入口。
    note: '冒号后的数字是位数；外人从号上看不出先后与单量。要先在本页右上的「加扰密钥」里生成一把，没有时登记会被拒',
  },
];

export const checkTokenGuide: TemplateTokenGuide = {
  token: '{check}',
  label: '校验位',
  example: 'P20261102000042 → P202611020000427',
  note: '按号里的数字算出的一位，录错或串了一位当场能验出来；用哪种算法在逐段搭的那一段上选',
};

export function contextTokenGuideOf(documentType: string, token: string, sample: string): TemplateTokenGuide {
  const word = contextTokenWord(documentType, token);
  return {
    token: `{${token}}`,
    label: `${word}代码`,
    example: sample,
    note: `开立时换成这张单据的${word}的代码；带了它，流水就按${word}分开数`,
  };
}

/** 流水按格式里最细的日期部件重排——填格式的人最容易忽略的一条。 */
export const resetRuleSentence =
  '流水按格式里最细的日期部件重新数：有「日」每天、有「月」每月、有「季」每季、只有「年」每年，没有日期部件就一直往下数。';

/** 格式里每个部件在「格式」一格里的叫法（含登不上的那几种：手写里出现时也要读得懂）。随开立方取值的那几个，知道是哪类单据时改用 contextTokenWord 的叫法。 */
export const templateTokenWords: Readonly<Record<string, string>> = {
  yyyy: '年',
  yy: '年',
  mm: '月',
  dd: '日',
  q: '季',
  hh: '时',
  mi: '分',
  ss: '秒',
  ms: '毫秒',
  fy: '财年',
  fyyy: '财年',
  seq: '流水',
  seq36: '字母数字流水',
  seqx: '加扰流水',
  seqx36: '字母数字加扰流水',
  rand: '随机数',
  type: '类型代码',
  site: '网点或仓代码',
  owner: '客户或货主代码',
  region: '区域',
  le: '法人代码',
  check: '校验位',
};

/**
 * 单据没有单据号的两种情形（ADR-0355 决定三、七；GLOSSARY「单据号」）：读口答 `documentNumberAbsence` 时取这里的说法。
 * 各页的技术详情都从这一处取，不各写一份——「上线前开立」与「时区未配置」要分开说，不能一律写成前者。
 */
export const documentNumberAbsenceWords: Readonly<Record<string, string>> = {
  ISSUED_BEFORE_NUMBERING: '上线前开立，无单据号',
  NUMBERING_TIME_ZONE_NOT_CONFIGURED: '开立时单据编号时区未配置，无单据号',
};

/** 无号原因的界面说法；认不出的原因码如实露出，不猜。 */
export function documentNumberAbsenceNote(code: string): string {
  return documentNumberAbsenceWords[code] ?? `无单据号（原因码 ${code}，界面还没有这一种的说法）`;
}

/**
 * 开立答「编号规则撞号」（`NUMBERING_RULE_COLLISION`，ADR-0355 决定八）时的说法：这一次没有开立，指到规则册。
 * `documentType` 是撞号那一类的类型代码，用来说出号名；认不出就泛说「单据号」。
 */
export function numberingCollisionNote(documentType?: string): string {
  const numberName = (documentType && documentTypeWords[documentType]?.numberName) || '单据号';
  return `这一次没有开立：按本公司的编号规则出的${numberName}与已有的号重复了。请到「设置 → 编号规则 → 单据编号」换一个不会与旧号重复的格式后再试。`;
}

/**
 * 开立答「单据号太长」（`DOCUMENT_NUMBER_TOO_LONG`）时的说法：这一次没有开立，指到规则册。本公司的格式带了开立方的
 * 代码，而这张单据的代码比登记时样例里的占位长，号超出了长度上限。只挡这一个开立方，别的照常出号，所以要说清是
 * 「这张单据的代码太长」而不是格式整个不能用。`documentType` 认不出就泛说「开立方」与「单据号」。
 */
export function documentNumberTooLongNote(documentType?: string): string {
  const numberName = (documentType && documentTypeWords[documentType]?.numberName) || '单据号';
  const names = Object.values((documentType && contextTokenWordsByType[documentType]) || {}).join('或') || genericIssuerWord;
  return (
    `这一次没有开立：本公司的编号格式带了${names}代码，而这张单据的${names}代码太长，出的${numberName}超过了 40 个字符。` +
    '请到「设置 → 编号规则 → 单据编号」把格式改短，或去掉代码那一段后再试。'
  );
}
