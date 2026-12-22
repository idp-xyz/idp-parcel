// 引导式表单的字段定义与载荷装配（纯 TypeScript，不引 React，node:test 直接测）。
// 仓配动作与运营决定签共用。逐格校验与嵌套键装配都在这里；不替租户填任何业务默认值。

export type GuidedFieldKind =
  | 'text'
  | 'integer'
  | 'signed-integer'
  | 'decimal'
  | 'datetime'
  | 'date'
  /** 当地一天里的几点几分，人填 HH:MM，报文是当天第几分钟（0–1439 的整数）。 */
  | 'minute-of-day'
  | 'select'
  /** 封闭词里多选，报文里是词的数组，顺序随 options。 */
  | 'choices'
  | 'boolean'
  | 'string-list'
  | 'rows'
  | 'json';

export type WarehouseLookupKind =
  | 'warehouse'
  | 'self-warehouse'
  | 'agent-warehouse'
  | 'zone'
  | 'location-type'
  | 'location'
  | 'outbound-staging-location'
  | 'receiving-location'
  | 'return-staging-location'
  | 'packaging'
  | 'owner'
  | 'service-product'
  // 计价费用代码目录（「账务 › 费用代码」页）：仓储计费方案的规则只用目录里登过的码。
  | 'charge-code';

export interface GuidedSelectOption {
  value: string;
  label: string;
}

/** 系统排的号读回来的样子：下一个号，与这个对象已占住几个号。 */
export interface GuidedNumberingAnswer {
  next: string;
  taken: number;
}

/**
 * 由系统排的号（登记表单上的版本号）：人不填，按 keyOf 从整份表单取出对象，问 read 得下一个号写进这一格，画成不能改的一格。
 * 排法只在服务端一处——页面上的列表是分页读的，自己数会把页外已有的号再排一次。
 */
export interface GuidedNumbering {
  /** 排号要看的对象；对象还没填齐答 null，这一格空着。 */
  keyOf: (form: GuidedFormValues) => string | null;
  /** 问下一个号；读不回答 null。 */
  read: (key: string) => Promise<GuidedNumberingAnswer | null>;
  /** 页面上管这个对象叫什么（编码、适用对象），写进格下那句话。 */
  subject: string;
}

/** 排号这一格此刻的状态：对象没填、在排、没排出来、排好了。 */
export type GuidedNumberingState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; answer: GuidedNumberingAnswer };

/** 格下那句话。 */
export function guidedNumberingNote(state: GuidedNumberingState, subject: string): string {
  switch (state.status) {
    case 'idle':
      return `填了${subject}，系统接着已有的版本往下排。`;
    case 'loading':
      return '正在排…';
    case 'failed':
      return `没读到这个${subject}已有的版本。`;
    case 'ready':
      return state.answer.taken === 0 ? `这个${subject}的第一版。` : `系统排的，接在已有的 ${state.answer.taken} 版之后。`;
  }
}

export interface GuidedFieldSpec {
  /** 只给建立主数据身份的编码格，引用现有档案的字段继续使用查找器。 */
  masterKind?: 'WAREHOUSE' | 'LOGISTICS_NODE'
    | 'NETWORK_CONNECTION' | 'NETWORK_LINE' | 'SERVICE_AREA' | 'ROUTE_STRATEGY' | 'LOCATION_TYPE' | 'PACKAGING_MATERIAL';
  /** JSON 键路径，支持用点号表达一层嵌套，如 address.country、dimensions.length、weight.value。 */
  path: string;
  label: string;
  kind: GuidedFieldKind;
  required?: boolean;
  placeholder?: string;
  hint?: string;
  options?: readonly GuidedSelectOption[];
  /** 从实时名册加载候选下拉列表（仍允许手输），库区与库位按同表单已选仓库联动过滤。 */
  lookup?: WarehouseLookupKind;
  /** 名册读回了就只能从中选，不另给手填框：值只在名册那一处定义（如计价费用代码）。名册没读回或是空的照旧可填，登记口照样核对。 */
  lookupOnly?: boolean;
  /** 新开表单时自动生成可读单据/决定标识的前缀（保留可手动改写）。 */
  autoIdPrefix?: string;
  /**
   * 文本格的建议值：输入框下挂一份候选，照样可以手输。给函数时按这一格所在的那一行算（顶层格给整份表单的值），一行里的
   * 建议因此随同一行别的格变——账号使用授权只列这一行候选渠道上的。第二个入参是整份表单的值：清关单一行角色的授权依据
   * 还要看表单上的辖区。没有候选就不挂。
   */
  suggestions?: readonly GuidedSelectOption[] | ((row: GuidedFormValues, form: GuidedFormValues) => readonly GuidedSelectOption[]);
  /**
   * 只能从这几项里挑：画成下拉、不给手填，值照 kind 解（段号照样写成整数）。按这一格所在的那一行与整份表单算，顶层格两者相同。
   * 候选随表单上别的格变时用它——线路的成本依据挑「哪一段」，段是表单上填的运输连接。
   */
  pickFrom?: (row: GuidedFormValues, form: GuidedFormValues) => readonly GuidedSelectOption[];
  /** 这一格的值由系统排（GuidedNumbering）；只给顶层格。 */
  numbering?: GuidedNumbering;
  /** kind 为 rows 时每一行的列定义。 */
  rowFields?: readonly GuidedFieldSpec[];
  rowLabel?: string;
  /** kind 为 boolean 且为可选停用/标志位时，false 不写入报文（保持缺省即不传）。 */
  omitWhenFalse?: boolean;
  /** kind 为 integer 时是否允许 0（如代理仓库存声明 quantity=0）。 */
  allowZero?: boolean;
  /** kind 为 integer 时，0 不写入报文。商品首版的基准就是不带，带了 0 会被当成给了基准 0。 */
  omitWhenZero?: boolean;
  /** kind 为 rows 且允许空数组（如空库位清点 lines: []）时，无行仍输出 [] 而不是省略该键。 */
  emitEmptyArray?: boolean;
  /**
   * 已经点中的单据带进来的标识。写入报文，引导表单不画输入框：人核对的是单据号，标识留在 JSON 原文里。
   * 没带上时仍按必填拦住，不另造一个号。
   */
  carried?: boolean;
  /**
   * 只读的派生格：值由同一行别的格算出（顶层格按整份表单），画成不能改的一格，报文照它写。领域要求这一格等于别处已登的值时
   * 用它——核销的目标就是所凭映射的目标，换一个服务端只会拒。
   */
  derive?: (row: GuidedFormValues) => string;
  /**
   * 只在此刻的值让它为真时才有这一格：为假时不画、不核、不写进报文。顶层格按整份表单算，行里的格按这一行算。同一口两种
   * 写法互斥时用它——网络目录的采用行只许带身份与生效时点，内容格摆着人就会填，填了服务端整行拒；分诊规则只有自动立案
   * 那一条才有负责团队。
   */
  shownWhen?: (values: GuidedFormValues) => boolean;
  /**
   * kind 为 select 且选项是 true / false 时，报文写布尔。是非题不画成勾选框：不勾就是「否」，等于替租户选了一边。与
   * omitWhenFalse 同给时选「否」不写这一格，摊回表单时缺这一格读成「否」——两种写法二选一、缺省即否的口用它。
   */
  asBoolean?: boolean;
  /** 表单自己的控制格（选写法、换算用的币种）：照样核必填，不写进报文。 */
  local?: boolean;
  /** 控制格的起始值。只给 local 格用：业务格不替租户填默认值。 */
  initial?: string;
  /** kind 为 rows 时，每行只取这一格，报文里是这些值的数组——段链与网点名单是编码的数组，一行一个才挂得上挑选框。 */
  itemPath?: string;
  /**
   * 这一格填成某个值时顺带写进别的格：选中一份结算政策，主体、对方与币种照那份政策上写的落下。顶层格写进整份表单，行里的格
   * 只写进它那一行；第三个入参总是整份表单的值。交回 undefined 是这个值认不出（还在输入、或不在已读回的候选里），什么都不带；
   * 带进来的格人照样能改。
   */
  fills?: (value: string, values: GuidedFormValues, form: GuidedFormValues) => GuidedFormValues | undefined;
}

/** 这一格此刻在不在表单上（shownWhen）。 */
export function guidedFieldShown(field: GuidedFieldSpec, values: GuidedFormValues): boolean {
  return field.shownWhen === undefined || field.shownWhen(values);
}

/**
 * 人改了一格之后这一组格的值：改的那一格落下，它的 fills 认得这个值时连带的几格一并写进去。同一路径摆着几种写法时
 * （按别的格切换的 shownWhen），按改之前此刻画着的那一种算。改的是行里的一格时 values 是那一行，form 另给整份表单的值。
 */
export function guidedValuesAfterChange(
  fields: readonly GuidedFieldSpec[],
  values: GuidedFormValues,
  path: string,
  next: unknown,
  form?: GuidedFormValues,
): GuidedFormValues {
  const changed = { ...values, [path]: next };
  const field = fields.find((candidate) => candidate.path === path && guidedFieldShown(candidate, values));
  if (field?.fills === undefined || typeof next !== 'string') return changed;
  const filled = field.fills(next, changed, form ?? changed);
  return filled === undefined ? changed : { ...changed, ...filled };
}

/** 一格此刻的值：派生格按同一行算，其余取表单里填的。 */
export function fieldValueOf(field: GuidedFieldSpec, row: GuidedFormValues): unknown {
  return field.derive ? field.derive(row) : row[field.path];
}

export type GuidedFormValues = Record<string, unknown>;

export interface GuidedFormSeed {
  targetId: string;
  values: GuidedFormValues;
  nonce: number;
}

export interface GuidedFormDefinition {
  fields: readonly GuidedFieldSpec[];
  /** 跨字段校验，返回一句中文说明或 null。 */
  validate?: (values: GuidedFormValues, payload: Record<string, unknown>) => string | null;
}

export type GuidedBuildResult =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; errors: Record<string, string>; formError?: string };

const intPattern = /^\d+$/;
const signedIntPattern = /^-?\d+$/;
const decimalPattern = /^\d{1,9}(\.\d{1,6})?$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const minuteOfDayPattern = /^([01]\d|2[0-3]):([0-5]\d)$/;
const rfc3339Pattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** 生成易读且不撞号的决定/单据标识（如 DEC-20261124-120835-42）。不替代租户业务取值。 */
export function generateReadableId(prefix: string, now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const tail = String(Math.floor(Math.random() * 90) + 10);
  return `${prefix}-${stamp}-${tail}`;
}

/** 为一组字段生成初始表单值，并与列表行带出的预填值合并。不填任何租户业务默认值。 */
export function initialGuidedValues(
  fields: readonly GuidedFieldSpec[],
  prefill?: GuidedFormValues,
): GuidedFormValues {
  const values: GuidedFormValues = {};
  for (const field of fields) {
    const seeded = prefill?.[field.path];
    if (seeded !== undefined) {
      values[field.path] = seeded;
      continue;
    }
    if (field.kind === 'boolean') {
      values[field.path] = false;
    } else if (field.kind === 'rows') {
      values[field.path] = field.required ? [emptyRowFor(field.rowFields ?? [])] : [];
    } else if (field.kind === 'choices') {
      values[field.path] = [];
    } else if (field.local && field.initial !== undefined) {
      values[field.path] = field.initial;
    } else if (field.autoIdPrefix) {
      values[field.path] = generateReadableId(field.autoIdPrefix);
    } else {
      values[field.path] = '';
    }
  }
  return values;
}

/**
 * 列表行带出的标识里，这张表单认得的那几格。带出的键是按决定口分好的，这里再按格名筛一遍：
 * 表单里没有的格不写进去，免得跟着表单值一起留在状态里。
 */
export function carriedGuidedValues(fields: readonly GuidedFieldSpec[], carried: GuidedFormValues | undefined): GuidedFormValues {
  const known: GuidedFormValues = {};
  if (!carried) return known;
  for (const field of fields) {
    const value = carried[field.path];
    if (value !== undefined) known[field.path] = value;
  }
  return known;
}

/** 带进来的这一格有没有内容：空串、一行都没填的行表是「这一行没有可带的」，不该对人说成带入了。 */
export function carriesContent(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => (typeof item === 'object' && item !== null ? Object.values(item).some(carriesContent) : carriesContent(item)));
  }
  return value !== undefined && value !== null && value !== '';
}

export function emptyRowFor(rowFields: readonly GuidedFieldSpec[]): GuidedFormValues {
  const row: GuidedFormValues = {};
  for (const field of rowFields) {
    if (field.kind === 'boolean') row[field.path] = false;
    else if (field.kind === 'rows' || field.kind === 'choices') row[field.path] = [];
    else row[field.path] = '';
  }
  return row;
}

function setNested(target: Record<string, unknown>, path: string, value: unknown): void {
  const dot = path.indexOf('.');
  if (dot < 0) {
    target[path] = value;
    return;
  }
  const head = path.slice(0, dot);
  const tail = path.slice(dot + 1);
  const child =
    typeof target[head] === 'object' && target[head] !== null && !Array.isArray(target[head])
      ? (target[head] as Record<string, unknown>)
      : {};
  target[head] = child;
  setNested(child, tail, value);
}

function isRowBlank(row: GuidedFormValues, rowFields: readonly GuidedFieldSpec[]): boolean {
  for (const field of rowFields) {
    const raw = row[field.path];
    if (field.kind === 'boolean') {
      if (raw === true) return false;
    } else if (field.kind === 'rows' || field.kind === 'choices') {
      if (Array.isArray(raw) && raw.length > 0) return false;
    } else if (typeof raw === 'string' && raw.trim() !== '') {
      return false;
    }
  }
  return true;
}

function parseField(
  field: GuidedFieldSpec,
  raw: unknown,
  errorKey: string,
  errors: Record<string, string>,
): { present: boolean; value: unknown } {
  if (field.kind === 'boolean') {
    const checked = raw === true;
    if (!checked && field.omitWhenFalse) return { present: false, value: undefined };
    return { present: true, value: checked };
  }

  if (field.kind === 'choices') {
    const picked = Array.isArray(raw) ? raw : [];
    const ordered = (field.options ?? []).map((option) => option.value).filter((value) => picked.includes(value));
    if (ordered.length === 0) {
      if (field.required) errors[errorKey] = `请至少选一项${field.label}`;
      return { present: false, value: undefined };
    }
    return { present: true, value: ordered };
  }

  if (field.kind === 'rows') {
    const list = Array.isArray(raw) ? (raw as GuidedFormValues[]) : [];
    const rowFields = field.rowFields ?? [];
    const builtRows: unknown[] = [];
    list.forEach((row, index) => {
      if (isRowBlank(row, rowFields)) return;
      const rowPayload: Record<string, unknown> = {};
      for (const sub of rowFields) {
        if (!guidedFieldShown(sub, row)) continue;
        const parsed = parseField(sub, fieldValueOf(sub, row), `${errorKey}[${index}].${sub.path}`, errors);
        if (parsed.present) setNested(rowPayload, sub.path, parsed.value);
      }
      if (field.itemPath === undefined) builtRows.push(rowPayload);
      else if (rowPayload[field.itemPath] !== undefined) builtRows.push(rowPayload[field.itemPath]);
    });
    if (builtRows.length === 0) {
      if (field.required) errors[errorKey] = `请至少填写一行${field.rowLabel ?? field.label}`;
      if (field.emitEmptyArray) return { present: true, value: [] };
      return { present: false, value: undefined };
    }
    return { present: true, value: builtRows };
  }

  const text = typeof raw === 'string' ? raw : raw === undefined || raw === null ? '' : String(raw);
  const trimmed = text.trim();

  if (trimmed === '') {
    if (field.required) errors[errorKey] = `请填写${field.label}`;
    return { present: false, value: undefined };
  }

  switch (field.kind) {
    case 'text':
      return { present: true, value: trimmed };
    case 'select':
      if (!field.asBoolean) return { present: true, value: trimmed };
      if (trimmed !== 'true' && field.omitWhenFalse) return { present: false, value: undefined };
      return { present: true, value: trimmed === 'true' };
    case 'decimal':
      if (!decimalPattern.test(trimmed)) {
        errors[errorKey] = `${field.label}请填十进制数（如 12 或 12.50，整数最多 9 位、小数最多 6 位）`;
        return { present: false, value: undefined };
      }
      return { present: true, value: trimmed };
    case 'integer': {
      if (!intPattern.test(trimmed)) {
        errors[errorKey] = `${field.label}请填非负整数`;
        return { present: false, value: undefined };
      }
      const parsed = Number.parseInt(trimmed, 10);
      if (!Number.isSafeInteger(parsed) || (!field.allowZero && parsed < 1)) {
        errors[errorKey] = field.allowZero ? `${field.label}请填非负整数` : `${field.label}请填正整数`;
        return { present: false, value: undefined };
      }
      if (parsed === 0 && field.omitWhenZero) return { present: false, value: undefined };
      return { present: true, value: parsed };
    }
    case 'signed-integer': {
      if (!signedIntPattern.test(trimmed)) {
        errors[errorKey] = `${field.label}请填整数`;
        return { present: false, value: undefined };
      }
      const parsed = Number.parseInt(trimmed, 10);
      if (!Number.isSafeInteger(parsed) || parsed < -2147483648 || parsed > 2147483647) {
        errors[errorKey] = `${field.label}超出 32 位整数范围`;
        return { present: false, value: undefined };
      }
      return { present: true, value: parsed };
    }
    case 'minute-of-day': {
      const matched = minuteOfDayPattern.exec(trimmed);
      if (!matched) {
        errors[errorKey] = `${field.label}请用 HH:MM 写（如 18:00）`;
        return { present: false, value: undefined };
      }
      return { present: true, value: Number(matched[1]) * 60 + Number(matched[2]) };
    }
    case 'date':
      if (!datePattern.test(trimmed)) {
        errors[errorKey] = `${field.label}请用 YYYY-MM-DD 格式`;
        return { present: false, value: undefined };
      }
      return { present: true, value: trimmed };
    case 'datetime':
      // 服务端按 RFC 3339 解：秒与时区都要有。只查「能解析」会放过 2026-11-24T08:00 这种，到服务端才被整份拒掉。
      if (!rfc3339Pattern.test(trimmed) || Number.isNaN(Date.parse(trimmed))) {
        errors[errorKey] = `${field.label}不是一个完整的时刻，请重新选择日期与时间`;
        return { present: false, value: undefined };
      }
      return { present: true, value: trimmed };
    case 'string-list': {
      const items = (Array.isArray(raw) ? raw.map((item) => String(item)) : trimmed.split(/[\n,，]+/))
        .map((item) => item.trim())
        .filter((item) => item !== '');
      if (items.length === 0) {
        if (field.required) errors[errorKey] = `请至少填写一项${field.label}`;
        return { present: false, value: undefined };
      }
      return { present: true, value: items };
    }
    case 'json':
      try {
        return { present: true, value: JSON.parse(trimmed) };
      } catch {
        errors[errorKey] = `${field.label}不是合法 JSON`;
        return { present: false, value: undefined };
      }
  }
}

/** 按表单定义逐格校验并组装出后端接口要吃的 JSON 对象。 */
export function buildGuidedPayload(
  definition: GuidedFormDefinition,
  values: GuidedFormValues,
): GuidedBuildResult {
  const errors: Record<string, string> = {};
  const payload: Record<string, unknown> = {};

  for (const field of definition.fields) {
    if (!guidedFieldShown(field, values)) continue;
    const parsed = parseField(field, fieldValueOf(field, values), field.path, errors);
    if (parsed.present && !field.local) setNested(payload, field.path, parsed.value);
  }

  const formError = Object.keys(errors).length === 0 && definition.validate ? definition.validate(values, payload) : null;
  if (Object.keys(errors).length > 0 || formError) {
    return { ok: false, errors, ...(formError ? { formError } : {}) };
  }
  return { ok: true, payload };
}

/**
 * buildGuidedPayload 的反向：一份报文摊回表单值。照册上某一版改出新版、核对表单与命令行吃的是同一份形状时用。只认表单里
 * 有的格；控制格（local）与派生格不从报文取，由调用方补。
 */
export function guidedValuesOf(fields: readonly GuidedFieldSpec[], payload: Record<string, unknown>): GuidedFormValues {
  const values: GuidedFormValues = {};
  for (const field of fields) {
    if (field.local || field.derive) continue;
    const raw = nestedValue(payload, field.path);
    if (raw !== undefined && raw !== null) values[field.path] = valueOfRaw(field, raw);
    else if (field.asBoolean && field.omitWhenFalse) values[field.path] = 'false';
  }
  return values;
}

function nestedValue(source: Record<string, unknown>, path: string): unknown {
  let node: unknown = source;
  for (const key of path.split('.')) {
    if (typeof node !== 'object' || node === null || Array.isArray(node)) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

function valueOfRaw(field: GuidedFieldSpec, raw: unknown): unknown {
  switch (field.kind) {
    case 'rows': {
      const list = Array.isArray(raw) ? raw : [];
      const rowFields = field.rowFields ?? [];
      const item = rowFields.find((sub) => sub.path === field.itemPath);
      return list.map((entry) =>
        item !== undefined
          ? { ...emptyRowFor(rowFields), [item.path]: valueOfRaw(item, entry) }
          : { ...emptyRowFor(rowFields), ...guidedValuesOf(rowFields, entry as Record<string, unknown>) },
      );
    }
    case 'boolean':
      return raw === true;
    case 'choices':
      return Array.isArray(raw) ? raw.map(String) : [];
    case 'string-list':
      return Array.isArray(raw) ? raw.map(String).join('\n') : String(raw);
    case 'minute-of-day':
      return typeof raw === 'number' ? minuteOfDayText(raw) : String(raw);
    case 'json':
      return JSON.stringify(raw);
    default:
      return String(raw);
  }
}

/** 一格此刻的建议值；row 是这一格所在的那一行，form 是整份表单的值，顶层格两者相同、不必另给。 */
export function suggestionsOf(field: GuidedFieldSpec, row: GuidedFormValues, form: GuidedFormValues = row): readonly GuidedSelectOption[] {
  if (field.suggestions === undefined) return [];
  return typeof field.suggestions === 'function' ? field.suggestions(row, form) : field.suggestions;
}

/** 格里填着的值在候选里的名字；候选只写了值本身、或值不在候选里就没有。格里显的是标识，人核对的是名字。 */
export function suggestedName(options: readonly GuidedSelectOption[], value: string): string | undefined {
  const picked = options.find((option) => option.value === value);
  return picked && picked.label !== picked.value ? picked.label : undefined;
}

/** 当天第几分钟写回 HH:MM；不是 0–1439 的整数就原样交回。册上示截单时刻、表单回填都用它。 */
export function minuteOfDayText(minute: number | string): string {
  const value = typeof minute === 'number' ? minute : Number(minute);
  if (!Number.isInteger(value) || value < 0 || value > 1439) return String(minute);
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}
