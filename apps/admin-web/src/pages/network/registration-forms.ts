// 网络目录七族的逐格登记表单（纯 TypeScript，node:test 钉着）：表单定义、报文与表单值互转、照册上某一版改出新版的预填。
//
// 表单装出的就是受控登记命令 parcel-network-register 吃的那份快照，只差 tenant_id 一格：在线口的租户取登录的操作者，带了即拒。
// 键与形状照服务端网络目录登记的译装（registrationjson 包）写。引用在不在册、段链接不接得上、两端是不是同一个网点，都归受理门
// 答，这里不重写一遍：重写就是两处口径。
//
// 稳定定义各族的一行有两种写法（同一包注）：直接填内容，或采用随产品发布的参考配置。采用行只许带身份、版本号与生效时点（网点
// 另可带名称），带了内容格或依据格整行拒，所以表单头一格选写法，选了采用就把内容格收起来。停运与恢复是陈述，只有直接写法。

import {
  guidedValuesOf,
  type GuidedFieldSpec,
  type GuidedFormDefinition,
  type GuidedFormValues,
  type GuidedNumberingAnswer,
  type GuidedSelectOption,
} from '../../components/guided-form/guided-forms';
import { labelFor } from '../../vocabulary/status';
import { currencyMinorScale, currentRefdataNames, type RefdataNames } from '../refdata-names';
import { majorOfMinor, minorOfMajor } from '../settlement/money';
import type { NetworkCatalogFamily, NetworkVersionRecord } from './api';

/** 挑选框的候选，都取已有的读口；读不回时是空表，格照样能手填。 */
export interface NetworkFormChoices {
  nodes: readonly GuidedSelectOption[];
  connections: readonly GuidedSelectOption[];
  lines: readonly GuidedSelectOption[];
  /** 外包段挑的采购价卡方案，值是「方案标识/方案版本」。 */
  buyPlans: readonly GuidedSelectOption[];
  /** 自营段挑的内部价卡方案，值的写法同上。 */
  internalPolicies: readonly GuidedSelectOption[];
  timeZones: readonly GuidedSelectOption[];
  countries: readonly GuidedSelectOption[];
  currencies: readonly GuidedSelectOption[];
  servicePurposes: readonly GuidedSelectOption[];
  /** 服务产品编码：适用服务可以指名某一个产品，只对它适用。 */
  serviceProducts: readonly GuidedSelectOption[];
}

export const emptyNetworkFormChoices: NetworkFormChoices = {
  nodes: [],
  connections: [],
  lines: [],
  buyPlans: [],
  internalPolicies: [],
  timeZones: [],
  countries: [],
  currencies: [],
  servicePurposes: [],
  serviceProducts: [],
};

/** 有写法之分的五族；停运与恢复只有直接写法。 */
function hasAdoption(family: NetworkCatalogFamily): boolean {
  return family !== 'availability-adjustment';
}

const writingField: GuidedFieldSpec = {
  path: 'writing',
  label: '写法',
  kind: 'select',
  required: true,
  local: true,
  initial: 'direct',
  options: [
    { value: 'direct', label: '直接填写内容' },
    { value: 'adopt', label: '采用随产品发布的参考配置' },
  ],
  hint: '采用参考配置只填编码、版本号与生效时间，内容取自那份配置；要改内容就直接填写。',
};

const writesDirectly = (values: GuidedFormValues) => values.writing !== 'adopt';

function direct(field: GuidedFieldSpec): GuidedFieldSpec {
  return { ...field, shownWhen: writesDirectly };
}

function code(label: string): GuidedFieldSpec {
  return { path: 'code', label, kind: 'text', required: true };
}

const versionField: GuidedFieldSpec = {
  path: 'version',
  label: '版本号',
  kind: 'integer',
  required: true,
  hint: '新登一条填 1；改已有的一条，填比册上最新那一版大的数',
};

/** 一族的「下一版叫什么」：页面接服务端的版本号读口传进来。服务日历按适用对象问，其余按编码问。 */
export type NetworkVersionNumbering = (
  family: NetworkCatalogFamily,
  subject: { code: string; targetKind?: string },
) => Promise<GuidedNumberingAnswer | null>;

const trimmed = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/**
 * 版本号一格。页面给了排号读口就由系统排（人不填，表单照服务端答的号送）；没给（纯函数测试、把快照摊回表单）时仍是可填的整数格，
 * 报文形状两者相同。
 */
function versionFieldOf(family: NetworkCatalogFamily, numbering: NetworkVersionNumbering | undefined): GuidedFieldSpec {
  if (numbering === undefined) return versionField;
  const calendar = family === 'service-calendar';
  return {
    path: 'version',
    label: '版本号',
    kind: 'integer',
    required: true,
    numbering: {
      subject: calendar ? '对象' : family === 'availability-adjustment' ? '调整编码' : '编码',
      keyOf: (form) => {
        const code = trimmed(calendar ? form.target_code : form.code);
        const kind = trimmed(form.target_kind);
        if (code === '' || (calendar && kind === '')) return null;
        return JSON.stringify(calendar ? [code, kind] : [code]);
      },
      read: (key) => {
        const [code, targetKind] = JSON.parse(key) as [string, string?];
        return numbering(family, targetKind === undefined ? { code } : { code, targetKind });
      },
    },
  };
}

const effectiveFields: readonly GuidedFieldSpec[] = [
  { path: 'effective_from', label: '生效起', kind: 'datetime', required: true },
  { path: 'effective_to', label: '生效止', kind: 'datetime', hint: '一般不填：同一对象登了新版，这一版到新版生效时自动截止' },
];

const tailFields: readonly GuidedFieldSpec[] = [
  direct({ path: 'basis', label: '登记依据', kind: 'text', hint: '这一版凭什么登，如变更单号；可不填' }),
  {
    path: 'adopt',
    label: '参考配置',
    kind: 'text',
    required: true,
    shownWhen: (values) => values.writing === 'adopt',
    placeholder: 'network-routing/network-catalog/SYN-CN-SG@1',
    hint: '随产品发布的网络目录参考配置的标识与版本；这一行的编码要在那份配置里',
  },
];

function timeZoneField(choices: NetworkFormChoices): GuidedFieldSpec {
  return direct({
    path: 'business_timezone',
    label: '业务时区',
    kind: 'text',
    required: true,
    placeholder: 'Asia/Shanghai',
    suggestions: choices.timeZones,
    hint: '截单、出车这些「当地几点」都按它算',
  });
}

function scopeField(choices: NetworkFormChoices): GuidedFieldSpec {
  return direct({
    path: 'applicable_scopes',
    label: '适用服务',
    kind: 'rows',
    rowLabel: '适用服务',
    itemPath: 'scope',
    required: true,
    hint: '填服务形态，这一形态的全部产品都适用；填产品编码，只对那个产品适用。可以填多项',
    rowFields: [
      {
        path: 'scope',
        label: '服务形态或产品编码',
        kind: 'text',
        required: true,
        suggestions: [...choices.servicePurposes, ...choices.serviceProducts],
      },
    ],
  });
}

function options(codes: readonly string[]): GuidedSelectOption[] {
  return codes.map((value) => ({ value, label: labelFor(value) }));
}

const targetKinds = ['NODE', 'CONNECTION', 'LINE'] as const;
// 服务日历只给网点与运输连接登：线路的时刻由它经过的网点与连接决定，登记口拒线路日历（CALENDAR_TARGET_NOT_TIMED）。
const calendarTargetKinds = ['NODE', 'CONNECTION'] as const;

function targetFields(choices: NetworkFormChoices, kinds: readonly string[]): GuidedFieldSpec[] {
  return [
    { path: 'target_kind', label: '适用对象', kind: 'select', required: true, options: options(kinds) },
    {
      path: 'target_code',
      label: '具体是哪一个',
      kind: 'text',
      required: true,
      hint: '填编码或从候选里挑，挑中后下面显示它的名称',
      suggestions: (values) =>
        values.target_kind === 'NODE' ? choices.nodes : values.target_kind === 'CONNECTION' ? choices.connections : values.target_kind === 'LINE' ? choices.lines : [],
    },
  ];
}

/** 日历的内容格按适用对象分（登记口同一条，见 CALENDAR_FIELD_NOT_FOR_TARGET）：网点登截单、处理与派送，运输连接只登运输时长。 */
function calendarField(field: GuidedFieldSpec, kind: 'NODE' | 'CONNECTION'): GuidedFieldSpec {
  return { ...field, shownWhen: (values) => writesDirectly(values) && values.target_kind === kind };
}

/**
 * 线路各段的候选：表单上按先后填的每条运输连接一段，之后那一位是末端派送（交付段）；只派送、不经连接的线路只有交付段。段号仍是
 * 报文里的下标（从 0 起），人看到的是「第几段：从哪到哪」。
 */
export function lineLegChoices(form: GuidedFormValues, choices: Pick<NetworkFormChoices, 'connections'>): GuidedSelectOption[] {
  const segments = (Array.isArray(form.segments) ? (form.segments as GuidedFormValues[]) : [])
    .map((row) => trimmed(row.connection))
    .filter((code) => code !== '');
  const named = new Map(choices.connections.map((option) => [option.value, option.label]));
  const legs = segments.map((code, index) => ({ value: String(index), label: `第 ${index + 1} 段：${named.get(code) ?? code}` }));
  if (segments.length > 0 || trimmed(form.sole_node) !== '') {
    legs.push({ value: String(segments.length), label: `第 ${segments.length + 1} 段：末端派送（交付段）` });
  }
  return legs;
}

function nodeRows(path: string, label: string, rowLabel: string, choices: NetworkFormChoices): GuidedFieldSpec {
  return direct({
    path,
    label,
    kind: 'rows',
    rowLabel,
    itemPath: 'node',
    rowFields: [{ path: 'node', label: '网点编码', kind: 'text', required: true, suggestions: choices.nodes }],
  });
}

/** 改道门槛照比较币种的元填，报文要最小单位；这一格只在表单里，提交前由 networkSnapshotOf 换过去。 */
const thresholdMajorPath = 'auto_reroute_improvement_threshold';
const thresholdCurrencyPath = 'auto_reroute_threshold_currency';
const thresholdMinorPath = 'auto_reroute_improvement_threshold_minor';

function strategyValidate(_values: GuidedFormValues, payload: Record<string, unknown>): string | null {
  if (('freeze_form' in payload) !== ('freeze_remaining_segments' in payload)) return '「何时不再改道」和「剩余段数」要一起填，或都不填';
  if (('auto_reroute_form' in payload) !== (thresholdMajorPath in payload)) return '自动改道方式与改善门槛要一起填，或都不填';
  if (thresholdMajorPath in payload) {
    const scale = currencyMinorScale(String(payload[thresholdCurrencyPath] ?? ''), currentRefdataNames());
    if (scale === undefined) return '改善门槛按哪个币种的元填：先填门槛币种；币种的小数位还没读到时稍后再填';
    if (minorOfMajor(String(payload[thresholdMajorPath]), scale) === null) {
      return scale === 0 ? '改善门槛照元写，这个币种没有小数' : `改善门槛照元写，例如 50.00；小数至多 ${scale} 位`;
    }
  }
  return null;
}

/** 一族的逐格表单。choices 只供挑选，不进报文；读不回时传空表。numbering 给了，版本号由系统排。 */
export function networkRegistrationForm(
  family: NetworkCatalogFamily,
  choices: NetworkFormChoices,
  numbering?: NetworkVersionNumbering,
): GuidedFormDefinition {
  const versionField = versionFieldOf(family, numbering);
  switch (family) {
    case 'node':
      return {
        fields: [
          writingField,
          { ...code('网点编码'), masterKind: 'LOGISTICS_NODE' },
          { path: 'display_name', label: '网点名称', kind: 'text', hint: '运营认得的叫法，如「上海枢纽」；可不填，不填就以编码称呼' },
          versionField,
          ...effectiveFields,
          timeZoneField(choices),
          ...tailFields,
        ],
      };
    case 'connection':
      return {
        fields: [
          writingField,
          { ...code('连接编码'), masterKind: 'NETWORK_CONNECTION' },
          versionField,
          ...effectiveFields,
          direct({ path: 'from_node', label: '出发网点', kind: 'text', required: true, suggestions: choices.nodes }),
          direct({ path: 'to_node', label: '到达网点', kind: 'text', required: true, suggestions: choices.nodes }),
          timeZoneField(choices),
          ...tailFields,
        ],
      };
    case 'line':
      return {
        fields: [
          writingField,
          { ...code('线路编码'), masterKind: 'NETWORK_LINE' },
          versionField,
          ...effectiveFields,
          direct({
            path: 'segments',
            label: '经过的运输（按先后）',
            kind: 'rows',
            rowLabel: '运输',
            itemPath: 'connection',
            hint: '前一条的到达网点要是后一条的出发网点；只派送、不经连接的线路不填这里，填唯一网点',
            rowFields: [{ path: 'connection', label: '连接编码', kind: 'text', required: true, suggestions: choices.connections }],
          }),
          direct({ path: 'sole_node', label: '唯一网点', kind: 'text', suggestions: choices.nodes, hint: '只派送、不经连接的线路填它，与运输二选一' }),
          timeZoneField(choices),
          scopeField(choices),
          direct({
            path: 'cost_bases',
            label: '各段的成本依据',
            kind: 'rows',
            rowLabel: '成本依据',
            hint: '每一段挂一行：外包的挂采购价卡，自营的挂内部价格政策。末端派送单独计价时才给交付段挂',
            rowFields: [
              {
                path: 'segment_index',
                label: '哪一段',
                kind: 'integer',
                required: true,
                allowZero: true,
                pickFrom: (_row, form) => lineLegChoices(form, choices),
              },
              {
                path: 'kind',
                label: '这一段怎么算成本',
                kind: 'select',
                required: true,
                options: [
                  { value: 'SUPPLIER_BUY_PLAN', label: '外包段 · 采购价卡方案' },
                  { value: 'INTERNAL_POLICY', label: '自营段 · 内部价格政策' },
                ],
              },
              {
                path: 'reference',
                label: '价卡或政策',
                kind: 'text',
                required: true,
                placeholder: '编号/版本',
                suggestions: (row) => (row.kind === 'SUPPLIER_BUY_PLAN' ? choices.buyPlans : row.kind === 'INTERNAL_POLICY' ? choices.internalPolicies : []),
              },
            ],
          }),
          ...tailFields,
        ],
      };
    case 'service-area':
      return {
        fields: [
          writingField,
          { ...code('区域编码'), masterKind: 'SERVICE_AREA' },
          versionField,
          ...effectiveFields,
          direct({ path: 'coverage.country', label: '覆盖的国家或地区', kind: 'text', placeholder: 'CN', suggestions: choices.countries, hint: '两位代码；不登覆盖就都不填' }),
          direct({ path: 'coverage.postal_prefixes', label: '邮编前缀', kind: 'string-list', hint: '一行一个；不填即这个国家或地区全境' }),
          nodeRows('coverage.origin_nodes', '揽收网点', '揽收网点', choices),
          nodeRows('coverage.destination_nodes', '派送网点', '派送网点', choices),
          ...tailFields,
        ],
      };
    case 'service-calendar':
      return {
        fields: [
          writingField,
          ...targetFields(choices, calendarTargetKinds),
          versionField,
          ...effectiveFields,
          calendarField(
            {
              path: 'cutoff_local_minute',
              label: '截单时刻',
              kind: 'minute-of-day',
              hint: '网点所在时区的当地时间；到达不早于它的货排到次日处理。不截单就不填',
            },
            'NODE',
          ),
          calendarField(
            {
              path: 'processing_minutes',
              label: '处理时长（分钟）',
              kind: 'integer',
              required: true,
              allowZero: true,
              hint: '货到网点后多久能发出，如 240 即 4 小时；写 0 才是零分钟',
            },
            'NODE',
          ),
          calendarField(
            {
              path: 'delivery_minutes',
              label: '派送时长（分钟）',
              kind: 'integer',
              allowZero: true,
              hint: '这个网点负责末端派送时填：从出车到交到收件人要多久。不填，路线到这个网点就结束（例如在这里交给别家派送）',
            },
            'NODE',
          ),
          calendarField(
            {
              path: 'delivery_departure_local_minute',
              label: '派送出车时刻',
              kind: 'minute-of-day',
              hint: '登了派送时长才用得上：到站备好不晚于出车时刻就当天派，晚了排次日',
            },
            'NODE',
          ),
          calendarField(
            {
              path: 'buffer_minutes',
              label: '运输时长（分钟）',
              kind: 'integer',
              required: true,
              allowZero: true,
              hint: '从出发网点发出到到达网点收到要多久，含路上与交接，如 1440 即 1 天；路线规划按它排这一段的到达时刻',
            },
            'CONNECTION',
          ),
          ...tailFields,
        ],
      };
    case 'availability-adjustment':
      return {
        fields: [
          code('调整编码'),
          versionField,
          ...targetFields(choices, targetKinds),
          { path: 'kind', label: '调整种类', kind: 'select', required: true, options: options(['SUSPENSION', 'CLOSURE', 'RESUMPTION', 'SCOPE_ADJUSTMENT']) },
          { path: 'source', label: '消息来源', kind: 'text', required: true, hint: '谁通知的，如气象台、承运商公告编号' },
          { path: 'effective_at', label: '开始时间', kind: 'datetime', required: true },
          { path: 'lifted_at', label: '解除时间', kind: 'datetime', hint: '已知何时解除就填，不知道先空着，之后用同一个调整编码再登一版补上' },
        ],
      };
    case 'route-strategy':
      return {
        fields: [
          writingField,
          { ...code('策略编码'), masterKind: 'ROUTE_STRATEGY' },
          versionField,
          ...effectiveFields,
          scopeField(choices),
          direct({ path: 'ranking_form', label: '排序方式', kind: 'select', options: options(['COST_SINGLE_DIMENSION']), hint: '可不填，不填即这一版没声明' }),
          direct({ path: 'freeze_form', label: '何时不再改道', kind: 'select', options: options(['REMAINING_SEGMENT_COUNT']) }),
          direct({ path: 'freeze_remaining_segments', label: '剩余段数', kind: 'integer', allowZero: true, hint: '和上一格一起填' }),
          direct({ path: 'auto_reroute_form', label: '自动改道', kind: 'select', options: options(['COST_IMPROVEMENT']) }),
          direct({ path: thresholdMajorPath, label: '改善门槛（元）', kind: 'decimal', hint: '与自动改道一起填：新路线省下的成本严格大于它才自动改' }),
          direct({ path: thresholdCurrencyPath, label: '门槛币种', kind: 'text', suggestions: choices.currencies, hint: '门槛按这个币种的元填，提交时换成它的最小单位；它本身不登记' }),
          direct({
            path: 'comparison_currency',
            label: '比较币种',
            kind: 'text',
            placeholder: 'CNY',
            suggestions: choices.currencies,
            hint: '各段价卡币种不齐时换算到它再比；不登时那种情况停下不比',
          }),
          ...tailFields,
        ],
        validate: strategyValidate,
      };
  }
}

/**
 * 表单装出的报文 → 登记口吃的快照。只有路线策略要换：改善门槛从元换成最小单位、门槛币种拿掉。直接粘的快照里写的就是最小单位，
 * 原样交；换不成的原样交（写进最小单位那一格），由服务端答格式不对。
 */
export function networkSnapshotOf(
  family: NetworkCatalogFamily,
  payload: unknown,
  names: RefdataNames = currentRefdataNames(),
): unknown {
  if (family !== 'route-strategy' || typeof payload !== 'object' || payload === null || Array.isArray(payload)) return payload;
  if (!(thresholdMajorPath in payload) && !(thresholdCurrencyPath in payload)) return payload;
  const { [thresholdMajorPath]: major, [thresholdCurrencyPath]: currency, ...rest } = payload as Record<string, unknown>;
  if (major === undefined || thresholdMinorPath in rest) return rest;
  const scale = currencyMinorScale(String(currency ?? ''), names);
  const minor = scale === undefined ? null : minorOfMajor(String(major), scale);
  return { ...rest, [thresholdMinorPath]: minor === null ? String(major) : Number(minor) };
}

/**
 * 一份快照摊回表单值：networkSnapshotOf 与表单装配的反向。写法看有没有 adopt；路线策略的门槛从最小单位换回元，门槛币种取比较币种
 * （没登比较币种、或小数位还没读到时门槛空着，要人重填）。
 */
export function networkFormValuesOf(
  family: NetworkCatalogFamily,
  snapshot: Record<string, unknown>,
  names: RefdataNames = currentRefdataNames(),
): GuidedFormValues {
  const form = networkRegistrationForm(family, emptyNetworkFormChoices);
  const values = guidedValuesOf(form.fields, snapshot);
  if (hasAdoption(family)) values.writing = typeof snapshot.adopt === 'string' ? 'adopt' : 'direct';
  const minor = snapshot[thresholdMinorPath];
  if (family === 'route-strategy' && typeof minor === 'number' && Number.isInteger(minor)) {
    const currency = typeof snapshot.comparison_currency === 'string' ? snapshot.comparison_currency : '';
    const scale = currencyMinorScale(currency, names);
    if (scale !== undefined) {
      values[thresholdMajorPath] = majorOfMinor(BigInt(minor), scale);
      values[thresholdCurrencyPath] = currency;
    }
  }
  return values;
}

/** 读口的一行 → 登记快照的写法（驼峰换成登记口的键）。读口不带的格（依据）缺席。 */
export function snapshotOfRecord(family: NetworkCatalogFamily, record: NetworkVersionRecord): Record<string, unknown> {
  const snapshot: Record<string, unknown> = {};
  const put = (key: string, value: unknown) => {
    if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) return;
    snapshot[key] = value;
  };
  if (family === 'service-calendar') {
    put('target_kind', record.targetKind);
    put('target_code', record.targetCode);
  } else {
    put('code', record.code);
  }
  put('version', record.version);
  put('effective_from', record.effectiveFrom);
  put('effective_to', record.effectiveTo);
  switch (family) {
    case 'node':
      put('display_name', record.displayName);
      put('business_timezone', record.businessTimezone);
      break;
    case 'connection':
      put('from_node', record.fromNode);
      put('to_node', record.toNode);
      put('business_timezone', record.businessTimezone);
      break;
    case 'line':
      put('segments', record.segments);
      put('sole_node', record.soleNode);
      put('business_timezone', record.businessTimezone);
      put('applicable_scopes', record.applicableScopes);
      put(
        'cost_bases',
        (record.costBases ?? []).map((basis) => ({ segment_index: basis.segmentIndex, kind: basis.kind, reference: basis.reference })),
      );
      break;
    case 'service-area':
      if (record.coverage) {
        const coverage: Record<string, unknown> = { country: record.coverage.country };
        if (record.coverage.postalPrefixes?.length) coverage.postal_prefixes = record.coverage.postalPrefixes;
        if (record.coverage.originNodes?.length) coverage.origin_nodes = record.coverage.originNodes;
        if (record.coverage.destinationNodes?.length) coverage.destination_nodes = record.coverage.destinationNodes;
        snapshot.coverage = coverage;
      }
      break;
    case 'service-calendar':
      put('cutoff_local_minute', record.cutoffLocalMinute);
      put('processing_minutes', record.processingMinutes);
      put('buffer_minutes', record.bufferMinutes);
      put('delivery_minutes', record.deliveryMinutes);
      put('delivery_departure_local_minute', record.deliveryDepartureLocalMinute);
      break;
    case 'availability-adjustment':
      put('target_kind', record.targetKind);
      put('target_code', record.targetCode);
      put('kind', record.kind);
      put('source', record.source);
      put('effective_at', record.effectiveAt);
      put('lifted_at', record.liftedAt);
      break;
    case 'route-strategy':
      put('applicable_scopes', record.applicableScopes);
      put('ranking_form', record.rankingForm);
      put('comparison_currency', record.comparisonCurrency);
      put('freeze_form', record.freezeForm);
      put('freeze_remaining_segments', record.freezeRemainingSegments);
      put('auto_reroute_form', record.autoRerouteForm);
      put(thresholdMinorPath, record.autoRerouteImprovementThresholdMinor);
      break;
  }
  return snapshot;
}

/**
 * 「照这一版改出新版」的预填：内容照抄这一版，写法是直接填写。版本号不预填：由系统按册上已有的版本往下排（版本号一格的排号读口），
 * 页面只看得到眼前这一页，自己数会撞上页外的号。生效起止与依据留空要人填——新版从哪一刻起、凭什么改，是这次要说的话。停运与恢复
 * 的开始与解除时间是内容，照抄。
 */
export function nextVersionValues(family: NetworkCatalogFamily, record: NetworkVersionRecord): GuidedFormValues {
  const values = networkFormValuesOf(family, snapshotOfRecord(family, record));
  delete values.version;
  if (family !== 'availability-adjustment') {
    delete values.effective_from;
    delete values.effective_to;
  }
  // 直接填写是写法格的起始值，不算带进来的格。
  delete values.writing;
  return values;
}

/** 册上的编码 → 挑选框候选：同一编码只留一项，取读回里版本号最大那一版的叫法。 */
export function codeChoicesOf(
  records: readonly NetworkVersionRecord[],
  labelOf: (record: NetworkVersionRecord) => string,
): GuidedSelectOption[] {
  const latest = new Map<string, NetworkVersionRecord>();
  for (const record of records) {
    if (!record.code) continue;
    const seen = latest.get(record.code);
    if (seen === undefined || record.version > seen.version) latest.set(record.code, record);
  }
  return [...latest.values()].map((record) => ({ value: record.code ?? '', label: labelOf(record) }));
}

/** 采购价卡 → 成本依据的候选：值是「编号/版本」，同一版只留一项。 */
export function buyPlanChoicesOf(cards: readonly { planId: string; planVersion: string; direction: string }[]): GuidedSelectOption[] {
  const seen = new Set<string>();
  const choices: GuidedSelectOption[] = [];
  for (const card of cards) {
    const value = `${card.planId}/${card.planVersion}`;
    if (card.direction !== 'BUY' || seen.has(value)) continue;
    seen.add(value);
    choices.push({ value, label: '采购价卡' });
  }
  return choices;
}
