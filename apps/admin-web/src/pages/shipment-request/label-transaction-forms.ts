import type { GuidedFieldSpec, GuidedFormDefinition } from '../../components/guided-form/guided-forms';

/**
 * 面单交易经办各口的逐格表单。格名就是各口载荷的键；哪一格必填、哪两格成对、封闭词有哪几个，照各口的受理门写，
 * 表单先拦一遍，免得整份交上去才被答「内容格式不对」而不指是哪一格。不替租户填任何取值。
 */

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({
  path,
  label,
  kind: 'text',
  required: true,
  ...extra,
});

const transaction = text('transaction', '面单交易', { hint: '点开面单，在右栏的技术详情里' });
const newTransaction = text('transaction', '面单交易标识', { autoIdPrefix: 'LT', hint: '给这笔交易起的标识；重录同一笔要用同一个' });
const parcels: GuidedFieldSpec = { path: 'parcels', label: '覆盖的包裹号', kind: 'string-list', required: true, hint: '一行一个，或用逗号隔开' };
const instantHint = '写全秒与时区；北京时间写 +08:00，不要写 Z';

const priorLinkFields: GuidedFieldSpec[] = [
  text('priorTransaction', '原交易', { required: false, hint: '重试或替代另一笔时填，与下一格成对' }),
  {
    path: 'priorLink',
    label: '与原交易的关系',
    kind: 'select',
    options: [
      { value: 'RETRY', label: '重试' },
      { value: 'REPLACEMENT', label: '替代' },
    ],
  },
];

/** 原交易与关系两格成对：给了一格没给另一格，受理门拒。 */
function priorLinkPaired(payload: Record<string, unknown>): string | null {
  if (Boolean(payload.priorTransaction) !== Boolean(payload.priorLink)) return '原交易与它的关系要一起填，或都不填';
  return null;
}

/** 渠道端点上 USPS 连接器要的固定取值。键名是 USPS 接口的字段名，照原样写。 */
const uspsSettings: GuidedFieldSpec[] = [
  text('settings.mailClass', '邮寄类别 mailClass', { placeholder: 'USPS_GROUND_ADVANTAGE' }),
  text('settings.rateIndicator', '费率标识 rateIndicator'),
  text('settings.processingCategory', '处理类别 processingCategory'),
  text('settings.CRID', 'CRID'),
  text('settings.MID', 'MID'),
  {
    path: 'settings.accountType',
    label: '付款账户类型 accountType',
    kind: 'select',
    required: true,
    options: [
      { value: 'EPS', label: 'EPS' },
      { value: 'PERMIT', label: 'PERMIT' },
    ],
  },
  text('settings.accountNumber', '付款账户号 accountNumber'),
  text('settings.imageType', '面单格式 imageType', { required: false }),
  text('settings.labelType', '面单尺寸 labelType', { required: false }),
  text('settings.manifestMID', '清单用 MID manifestMID', { required: false }),
  text('settings.senderZIPCode', '交寄邮编 senderZIPCode', { required: false }),
  text('settings.mailingTimeZone', '交寄地时区 mailingTimeZone（如 America/Los_Angeles；面单上的交寄日期按它取当天，不填按 UTC）', { required: false }),
  text('settings.destinationEntryFacilityType', '入口设施类型 destinationEntryFacilityType', { required: false }),
];

const forms = {
  establishment: {
    fields: [
      newTransaction,
      parcels,
      text('basis.channelAccount', '渠道账号'),
      text('basis.accountHolder', '账号属于谁'),
      text('basis.channelServicer', '渠道服务方'),
      text('basis.settlementCounterparty', '结算对象'),
      text('basis.contract', '合同'),
      text('basis.rate', '费率'),
      text('basis.responsibilityBasis', '接受时的商业解析引用'),
      text('original', '所凭原件', { required: false, hint: '合同或指令的编号或存档引用' }),
      ...priorLinkFields,
    ],
    validate: (_values, payload) => priorLinkPaired(payload),
  },
  'selected-establishment': {
    fields: [newTransaction, parcels, text('scope', '业务范围'), text('mapping', '产品与渠道的映射'), ...priorLinkFields],
    validate: (_values, payload) => priorLinkPaired(payload),
  },
  'tie-ruling': {
    fields: [
      newTransaction,
      parcels,
      text('scope', '业务范围'),
      text('mapping', '产品与渠道的映射'),
      text('candidate', '定给哪个渠道', { hint: '一样便宜的几家之一，在「渠道怎么选 › 一样便宜过的」那一次上' }),
      text('basis', '凭什么定它', { hint: '指令、邮件或会议纪要的编号或存档引用' }),
      ...priorLinkFields,
    ],
    validate: (_values, payload) => priorLinkPaired(payload),
  },
  submission: { fields: [transaction] },
  'channel-result': {
    fields: [
      transaction,
      {
        path: 'outcome',
        label: '交易结果',
        kind: 'select',
        required: true,
        options: [
          { value: 'SUCCEEDED', label: '成功' },
          { value: 'PARTIALLY_SUCCEEDED', label: '部分成功' },
          { value: 'FAILED', label: '失败' },
        ],
      },
      { path: 'observedAt', label: '渠道给出结果的时间', kind: 'datetime', required: true, hint: `${instantHint}；不能晚于现在、不能早于提交渠道的时间` },
      {
        path: 'parcels',
        label: '包裹结果',
        kind: 'rows',
        required: true,
        rowLabel: '包裹结果',
        hint: '覆盖的每件包裹各一行',
        rowFields: [
          text('parcel', '包裹号'),
          { path: 'accepted', label: '渠道已受理', kind: 'boolean' },
          text('identifier', '渠道面单号', { required: false, hint: '已受理的填' }),
          text('reason', '未受理原因', { required: false, hint: '未受理的填' }),
        ],
      },
      text('original', '所凭原件', { hint: '渠道回执、邮件或门户截图的编号或存档引用' }),
    ],
    validate: (_values, payload) => {
      const rows = Array.isArray(payload.parcels) ? (payload.parcels as Record<string, unknown>[]) : [];
      for (const row of rows) {
        if (row.accepted === true && !row.identifier) return `包裹 ${String(row.parcel)} 已受理，要填渠道面单号`;
        if (row.accepted !== true && !row.reason) return `包裹 ${String(row.parcel)} 未受理，要填原因`;
      }
      return null;
    },
  },
  uncertainty: { fields: [transaction] },
  'follow-up': {
    fields: [
      transaction,
      {
        path: 'kind',
        label: '动作',
        kind: 'select',
        required: true,
        options: [
          { value: 'CHANNEL_VOID', label: '渠道作废' },
          { value: 'CHANNEL_REFUND', label: '渠道退款' },
          { value: 'REPLACEMENT', label: '替换' },
        ],
      },
      text('reason', '原因'),
      { path: 'occurredAt', label: '渠道那边发生的时间', kind: 'datetime', required: true, hint: `${instantHint}；不能晚于现在` },
      { path: 'parcels', label: '涉及的包裹号', kind: 'string-list', hint: '只涉及部分包裹时填；不填即整笔' },
    ],
  },
  'channel-dispatch': { fields: [transaction] },
  'channel-settlement': { fields: [transaction] },
  'channel-void': {
    fields: [transaction, text('parcel', '包裹号', { hint: '要作废面单的那一件，一次一件' }), text('reason', '原因')],
  },
  'channel-endpoint': {
    fields: [
      text('channelAccount', '渠道账号', { hint: '与建立交易时填的渠道账号是同一个' }),
      { path: 'kind', label: '连接器', kind: 'select', required: true, options: [{ value: 'USPS', label: 'USPS' }] },
      text('endpoint', '渠道接口地址', { placeholder: 'https://', hint: '只收 https' }),
      text('credentialVar', '凭据变量名', {
        hint: '形如 IDP_PARCEL_LABEL_<本公司租户标识>__<名字>，例如 IDP_PARCEL_LABEL_SYN_TENANT_01__USPS；这里只填名字，值由部署方配在服务器上',
      }),
      { path: 'timeoutMs', label: '一次调用最多等多少毫秒', kind: 'integer', required: true },
      ...uspsSettings,
    ],
  },
} satisfies Record<string, GuidedFormDefinition>;

export type LabelTransactionEntryId = keyof typeof forms;

export function labelTransactionEntryForm(id: LabelTransactionEntryId): GuidedFormDefinition {
  return forms[id];
}
