import { test } from 'node:test';
import { deepEqual, equal, ok, throws } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { PriceCardTemplateSpec, PriceCardWorkbook } from '../api';
import { parsePriceCardContent } from '../price-card-content';
import { feeConditionText } from './describe';
import { workbookServiceProducts, workbookToDocument } from './document';
import { closedValuesWhen } from './spec';
import { field, stepOfField } from './fields';
import {
  alwaysCondition,
  basicsWithAggregation,
  basicsWithDirection,
  emptyState,
  newCondition,
  newFee,
  newRateRow,
  newSegment,
  type CardFormState,
} from './model';
import { conditionCategoryChoices, currencyChoices, enabledCurrencyChoices } from './options';
import { mapProblems, problemCountsByStep, problemWords, unlocatedWords } from './problems';
import { sampleState } from './sample';
import { validateAll, validateStep } from './validate';
import { emptyChargeCodeCatalogue, setCurrentChargeCodeCatalogue } from '../../../vocabulary/charge-code-catalogue';
import { planVersionCaution, planVersionIssues, planVersionNote } from './version-numbering';
import { formToWorkbook, specTakesServiceProducts, specTakesShipmentWeightAggregation } from './workbook';
import { NotRepresentable, workbookAsNewVersion, workbookToForm } from './workbook-to-form';

// 价卡编辑器的纯函数验收。参照物有两个，各自独立：
//   1. 后端测试数据里的 FULL-03 结构化工作簿（internal/parcelpricing/adapters/pricecardtemplate/testdata）——
//      逐表逐行逐列相等；
//   2. 种子里登记的规范化文档（scripts/demo-seeds/data/pricing，服务端登记的原件）——把表单生成的工作簿译成文档，
//      与原件逐字段相等。
// 路径相对 apps/admin-web，run-tests.mjs 固定以它为 cwd 起 node --test。规格取自后端规格口的一次取数
// （card-form/testdata，取证于 GET /pricing-price-card-template/spec），测试里的表与列因此是服务端真给的那一份。

const spec = JSON.parse(readFileSync('src/pages/pricing/card-form/testdata/price-card-template-spec-PPT-2.json', 'utf8')) as PriceCardTemplateSpec;
const full03Workbook = () =>
  JSON.parse(
    readFileSync('../../internal/parcelpricing/adapters/pricecardtemplate/testdata/price-card-cn-sg-full-03-workbook-PPT-2.json', 'utf8'),
  ) as PriceCardWorkbook;
const seedPlan = (name: string): Record<string, any> =>
  JSON.parse(readFileSync(`../../scripts/demo-seeds/data/pricing/${name}`, 'utf8')).plan;

type Rows = Record<string, string | number | null>[];

// 领域在构造时把价表行、各类规则、依赖、绑定与目录链接排好序，这些表的行序不进摘要，比较时按内容排；
// 条件树、计算树与进位段的先后有语义（兄弟节点按行序进树），逐行保持原序比较。
const orderInsensitive = new Set([
  'tables',
  'rates_weight_zone',
  'rates_first_continue',
  'rates_unit_price',
  'fixed_charges',
  'surcharges',
  'charge_dependencies',
  'reference_series',
  'reference_catalogues',
]);
const keyed = (row: unknown) => JSON.stringify(Object.entries(row as object).sort(([a], [b]) => a.localeCompare(b)));

function normalizedSheets(workbook: PriceCardWorkbook): Record<string, Rows> {
  const out: Record<string, Rows> = {};
  for (const [name, rows] of Object.entries(workbook.sheets)) {
    if (rows.length === 0) continue;
    out[name] = orderInsensitive.has(name) ? [...rows].sort((a, b) => keyed(a).localeCompare(keyed(b))) : rows;
  }
  return out;
}

function assertSameWorkbook(actual: PriceCardWorkbook, expected: PriceCardWorkbook) {
  equal(actual.templateVersion, expected.templateVersion);
  const left = normalizedSheets(actual);
  const right = normalizedSheets(expected);
  deepEqual(Object.keys(left).sort(), Object.keys(right).sort(), '出现的表不同');
  for (const name of Object.keys(right)) deepEqual(left[name], right[name], `表 ${name} 不相等`);
}

// ---- FULL-03 回环 ----

test('FULL-03 读回后改出新版：方案标识留下，版本号清空给操作者填', () => {
  const state = workbookAsNewVersion(full03Workbook());
  equal(state.basics.planId, 'SYN-PLAN-CN-SG-FULL-03');
  equal(state.basics.planVersion, '');
  ok(state.base.rows.length > 0);
});

test('FULL-03 样例工作簿还原成表单状态，再生成回来，逐表逐行逐列相等', () => {
  const original = full03Workbook();
  const { workbook } = formToWorkbook(workbookToForm(original), spec);
  assertSameWorkbook(workbook, original);
});

test('FULL-03：card 表字段列全，没填的写 null，与样例逐行相等（字段次序也相同）', () => {
  const original = full03Workbook();
  const { workbook } = formToWorkbook(workbookToForm(original), spec);
  deepEqual(workbook.sheets.card, original.sheets.card);
});

test('FULL-03：条件树 / 计算树 / 进位段保持样例的行序', () => {
  const original = full03Workbook();
  const { workbook } = formToWorkbook(workbookToForm(original), spec);
  for (const name of ['conditions', 'calculations', 'weight_rounding']) {
    deepEqual(workbook.sheets[name], original.sheets[name], `${name} 的行序不同`);
  }
});

// 表单生成的工作簿译成文档，与服务端登记的原件逐字段相等。manifest、内容摘要和规范化版本是服务端算的，不比。
const volatileKeys = ['manifest', 'contentDigest', 'canonicalization'];
const sortedKeys = new Set(['entries', 'firstContinue', 'unitPrice', 'rules', 'surchargeRules', 'chargeDependencies', 'referenceSeries', 'referenceCatalogues']);
function comparable(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) {
    const mapped = value.map((item) => comparable(item));
    return sortedKeys.has(key) ? mapped.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : mapped;
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, comparable(v, k)]));
  }
  return value;
}
function withoutVolatile(doc: Record<string, unknown>) {
  const copy = { ...doc };
  for (const key of volatileKeys) delete copy[key];
  return copy;
}

test('FULL-03：表单生成的工作簿译成的文档，与种子里服务端登记的规范化文档一致', () => {
  const { workbook } = formToWorkbook(workbookToForm(full03Workbook()), spec);
  deepEqual(comparable(withoutVolatile(workbookToDocument(workbook))), comparable(withoutVolatile(seedPlan('price-card-cn-sg-full-03.json'))));
});

function remoteFee(state: CardFormState) {
  const fee = state.fees.find((item) => item.kind === 'TABLE_REMOTE');
  ok(fee);
  return fee;
}

test('偏远条件读入全部再生成，组合仍是全部；任一仍是任一', () => {
  const anyOf = full03Workbook();
  const anyState = workbookToForm(anyOf);
  equal(remoteFee(anyState).combine, 'ANY_OF');
  equal(feeConditionText(remoteFee(anyState)), '偏远档位属于 T1、T2');
  equal(formToWorkbook(anyState, spec).workbook.sheets.conditions.find((row) => row.nodeId === 'C-REMOTE')?.kind, 'ANY_OF');

  const allOf = full03Workbook();
  const root = allOf.sheets.conditions.find((row) => row.nodeId === 'C-REMOTE');
  ok(root);
  root.kind = 'ALL_OF';
  const allState = workbookToForm(allOf);
  equal(remoteFee(allState).combine, 'ALL_OF');
  equal(feeConditionText(remoteFee(allState)), '偏远档位等于 T1，且偏远档位等于 T2');
  assertSameWorkbook(formToWorkbook(allState, spec).workbook, allOf);
});

test('偏远档位只有一个判定时不套组合', () => {
  const workbook = full03Workbook();
  workbook.sheets.conditions = workbook.sheets.conditions.filter((row) => row.nodeId !== 'C-REMOTE-T2');
  workbook.sheets.rates_weight_zone = workbook.sheets.rates_weight_zone.filter((row) => row.zone !== 'T2');
  const generated = formToWorkbook(workbookToForm(workbook), spec).workbook;
  deepEqual(
    generated.sheets.conditions.filter((row) => row.nodeId === 'C-REMOTE' || row.parentId === 'C-REMOTE'),
    [{ nodeId: 'C-REMOTE', kind: 'PREDICATE', source: 'ADDRESS_TYPE', operator: 'EQ', category: 'T1' }],
  );
});

function rejectsSeries(workbook: PriceCardWorkbook) {
  throws(
    () => workbookToForm(workbook),
    (error: unknown) => {
      ok(error instanceof NotRepresentable);
      equal((error as NotRepresentable).message, '参考费率（不是一条燃油费率的）');
      return true;
    },
  );
}

test('汇率序列收进参考数据那一步，生成时照原样写回 reference_series', () => {
  const workbook = full03Workbook();
  workbook.sheets.reference_series.push({ kind: 'EXCHANGE_RATE', seriesId: 'SYN-SERIES-FX-01' });
  const state = workbookToForm(workbook);
  equal(state.refs.exchangeRateSeries, 'SYN-SERIES-FX-01');
  assertSameWorkbook(formToWorkbook(state, spec).workbook, workbook);

  state.refs.exchangeRateSeries = '';
  deepEqual(
    formToWorkbook(state, spec).workbook.sheets.reference_series.map((row) => row.kind),
    ['FUEL_RATE'],
  );
});

test('两条汇率序列表单不表达，不替人挑一条', () => {
  const workbook = full03Workbook();
  workbook.sheets.reference_series.push(
    { kind: 'EXCHANGE_RATE', seriesId: 'SYN-SERIES-FX-01' },
    { kind: 'EXCHANGE_RATE', seriesId: 'SYN-SERIES-FX-02' },
  );
  throws(
    () => workbookToForm(workbook),
    (error: unknown) => error instanceof NotRepresentable && error.message === '汇率（绑了不止一条）',
  );
});

test('多一条燃油序列、或没有百分比费用在读：表单不表达，不交少了绑定的卡', () => {
  const anotherFuel = full03Workbook();
  anotherFuel.sheets.reference_series.push({ kind: 'FUEL_RATE', seriesId: 'SYN-SERIES-FUEL-FULL-02' });
  rejectsSeries(anotherFuel);

  const exchangeOnly = full03Workbook();
  exchangeOnly.sheets.reference_series = [{ kind: 'EXCHANGE_RATE', seriesId: 'SYN-SERIES-FX-01' }];
  rejectsSeries(exchangeOnly);

  const unread = full03Workbook();
  const fuel = unread.sheets.calculations.find((row) => row.nodeId === 'K-FUEL');
  ok(fuel);
  delete fuel.seriesKind;
  delete fuel.seriesFactor;
  fuel.percentage = '12.5';
  rejectsSeries(unread);

  const twoReaders = full03Workbook();
  twoReaders.sheets.calculations.push({
    basisDependencyId: 'SYN-DEP-FULL3-FUEL',
    method: 'PERCENT_OF_BASIS',
    nodeId: 'K-FUEL-2',
    seriesFactor: '1',
    seriesKind: 'FUEL_RATE',
  });
  twoReaders.sheets.conditions.push({
    kind: 'PREDICATE',
    nodeId: 'C-FUEL-2',
    operator: 'GT',
    source: 'ACTUAL_WEIGHT',
    threshold: '0',
    unit: 'KG',
  });
  twoReaders.sheets.surcharges.push({
    calculationId: 'K-FUEL-2',
    chargeCode: 'FUEL_SURCHARGE_2',
    conditionId: 'C-FUEL-2',
    description: '第二条燃油',
    effect: 'ADD',
    exclusivity: 'STANDALONE',
    ruleId: 'SYN-RULE-FULL3-FUEL-2',
  });
  rejectsSeries(twoReaders);
});

// ---- 只有基础运费的小卡：种子 SYN-PLAN-CN-SG-COST-01 ----

function costCardState(): CardFormState {
  const state = emptyState();
  Object.assign(state.basics, {
    planId: 'SYN-PLAN-CN-SG-COST-01',
    planVersion: 'v1',
    scope: 'SYN-SCOPE-01',
    direction: 'BUY',
    purpose: 'SUPPLIER_COST',
    aggregation: 'PER_PACKAGE',
    currency: 'CNY',
    weightUnit: 'KG',
    periodStartsAt: '2026-01-01',
    authId: 'SYN-AUTH-COST-DIR-01',
    authVersion: 'v1',
  });
  const rows = [
    ['SYN-COST-Z1-A', '0', '1', '30'],
    ['SYN-COST-Z1-B', '1', '5', '85'],
    ['SYN-COST-Z1-C', '5', '30', '260'],
  ].map(([id, minimum, maximum, amount]) => {
    const row = newRateRow({ zone: 'Z1', minimum, maximum, amount });
    state.idHints[`rate:${row.uid}`] = id;
    return row;
  });
  state.base = { family: 'WEIGHT_ZONE', rows };
  state.weight = { method: 'ACTUAL_ONLY', divisor: '', lengthUnit: '', chargeable: [newSegment({ mode: 'CEILING', increment: '0.5' })], volumetric: [newSegment()] };
  state.amountRounding = { mode: 'HALF_UP', increment: '0.01', points: ['TOTAL'] };
  state.refs.zoneCatalogue = 'SYN-CAT-ZONE-CN-SG';
  Object.assign(state.idHints, {
    table: 'SYN-TABLE-CN-SG-COST-01',
    tableVersion: 'v1',
    weight: 'SYN-WEIGHT-CN-SG-COST-01',
    weightVersion: 'v1',
  });
  return state;
}

test('只有基础运费的小卡：译成的文档与种子 COST-01 一致', () => {
  const { workbook } = formToWorkbook(costCardState(), spec);
  deepEqual(comparable(withoutVolatile(workbookToDocument(workbook))), comparable(withoutVolatile(seedPlan('price-card-cn-sg-cost.json'))));
});

test('只有基础运费的小卡：工作簿只有 card、tables、价表行、进位段与目录，没有多余的表', () => {
  const { workbook } = formToWorkbook(costCardState(), spec);
  deepEqual(Object.keys(workbook.sheets).sort(), ['card', 'reference_catalogues', 'rates_weight_zone', 'tables', 'weight_rounding'].sort());
  deepEqual(workbook.sheets.weight_rounding, [{ policy: 'CHARGEABLE', mode: 'CEILING', increment: '0.5', unit: 'KG' }]);
  const card = Object.fromEntries(workbook.sheets.card.map((row) => [row.field as string, row.value]));
  equal(card.volumetricDivisor, null);
  equal(card.periodStartsAt, '2026-01-01T00:00:00Z');
  equal(card.periodEndsAt, null);
});

// ---- 基础运费 + 一条条件附加费：不指定标识，核标识自动生成且互相引用得上 ----

function surchargeCardState(): CardFormState {
  const state = costCardState();
  state.idHints = {};
  state.basics.planId = 'SYN-PLAN-FORM-SMALL-01';
  state.refs.zoneCatalogue = '';
  const fee = newFee('CONDITIONAL', 'KG');
  Object.assign(fee, {
    name: '超尺寸费（合成演示值）',
    code: 'OVERSIZE_SURCHARGE',
    amount: '35',
    conditions: [newCondition({ source: 'LONGEST_SIDE', operator: 'GT', value: '100', unit: 'CM' })],
  });
  state.fees = [fee];
  return state;
}

test('基础运费 + 一条条件附加费：标识按方案标识与序号生成，互相引用得上', () => {
  const { workbook } = formToWorkbook(surchargeCardState(), spec);
  const P = 'SYN-PLAN-FORM-SMALL-01';
  deepEqual(workbook.sheets.conditions, [
    { nodeId: `${P}-COND-1`, kind: 'PREDICATE', source: 'LONGEST_SIDE', operator: 'GT', threshold: '100', unit: 'CM' },
  ]);
  deepEqual(workbook.sheets.calculations, [{ nodeId: `${P}-CALC-1`, method: 'FIXED_AMOUNT', amount: '35' }]);
  deepEqual(workbook.sheets.surcharges, [
    {
      ruleId: `${P}-RULE-1`,
      chargeCode: 'OVERSIZE_SURCHARGE',
      description: '超尺寸费（合成演示值）',
      effect: 'ADD',
      conditionId: `${P}-COND-1`,
      calculationId: `${P}-CALC-1`,
      exclusivity: 'STANDALONE',
    },
  ]);
  deepEqual(
    workbook.sheets.tables.map((row) => row.tableId),
    [`${P}-TABLE`],
  );
});

test('条件附加费译成的文档念出「最长边大于 100 厘米」，且没有暂不支持的项', () => {
  const { workbook } = formToWorkbook(surchargeCardState(), spec);
  const view = parsePriceCardContent(workbookToDocument(workbook));
  equal(view.unsupportedCount, 0);
  const item = view.feeItems.find((candidate) => candidate.name === '超尺寸费（合成演示值）');
  ok(item);
  deepEqual(item.when, ['最长边大于 100 厘米']);
  deepEqual(item.how, ['每件固定 35 元']);
});

// ---- 示例 ----

test('示例：本地校验全过，译成的文档念得出每一项，没有暂不支持的项', () => {
  const state = sampleState();
  deepEqual(validateAll(state, spec), []);
  const { workbook } = formToWorkbook(state, spec);
  const view = parsePriceCardContent(workbookToDocument(workbook));
  equal(view.unsupportedCount, 0);
  deepEqual(
    view.feeItems.map((item) => item.name),
    ['基础运费', '燃油附加费（合成演示值）', '超尺寸费（合成演示值）', '超重费（合成演示值）', '偏远地区费（合成演示值）', '最低收费'],
  );
  const oversize = view.feeItems.find((item) => item.name.startsWith('超尺寸'));
  deepEqual(oversize?.when, ['最长边大于 100 厘米，或长加周长大于 300 厘米']);
  const remote = view.feeItems.find((item) => item.name.startsWith('偏远'));
  deepEqual(remote?.when, ['偏远档位属于 T1、T2']);
  ok(remote?.how[0].includes('T1 档 12 元') || remote?.how[0].includes('T1 档 12.00 元'), remote?.how.join('|'));
});

test('示例：与 FULL-03 同构——换上 FULL-03 的标识，生成的工作簿与样例相等', () => {
  // 示例的方案标识是演示用的新标识；这里只核「同一份内容、标识取自样例」时两边一致，证明差别只在标识上。
  const fromSample = formToWorkbook(sampleState(), spec).workbook;
  const full03 = full03Workbook();
  const shape = (workbook: PriceCardWorkbook) => ({
    conditions: workbook.sheets.conditions.map((row) => ({ ...row, nodeId: undefined, parentId: undefined })),
    surcharges: workbook.sheets.surcharges.map((row) => ({
      chargeCode: row.chargeCode,
      exclusivity: row.exclusivity,
      exclusivityGroup: row.exclusivityGroup === undefined ? null : 'g',
      priority: row.priority,
    })),
    bounds: workbook.sheets.total_bounds,
    rounding: workbook.sheets.weight_rounding,
  });
  deepEqual(shape(fromSample), shape(full03));
});

// ---- 费用代码只从目录里选 ----

test('费用代码：目录读回之后，卡上目录里没有的码点名到选费用那一格；目录没读回不拦，服务端照样判', () => {
  const state = sampleState();
  const fuel = state.fees.find((fee) => fee.code === 'FUEL_SURCHARGE');
  ok(fuel);
  try {
    setCurrentChargeCodeCatalogue({
      loaded: true,
      entries: ['BASE_FREIGHT', 'OVERSIZE_SURCHARGE', 'OVERWEIGHT_SURCHARGE', 'REMOTE_AREA_SURCHARGE', 'MINIMUM_CHARGE'].map((chargeCode) => ({
        chargeCode,
        builtIn: chargeCode === 'MINIMUM_CHARGE',
      })),
    });
    const issues = validateAll(state, spec);
    deepEqual(
      issues.map((issue) => [issue.field, issue.text]),
      [[field.fee(fuel.uid, 'code'), '费用代码 FUEL_SURCHARGE 不在「费用代码」目录里，先到「账务 › 费用代码」登记它，或换一个已登记的']],
    );
    state.basics.baseChargeCode = 'MINIMUM_CHARGE';
    ok(validateAll(state, spec).some((issue) => issue.field === field.basics('baseChargeCode')), '内置码不能当基础运费的码');
  } finally {
    setCurrentChargeCodeCatalogue(emptyChargeCodeCatalogue);
  }
  deepEqual(validateAll(sampleState(), spec), []);
});

test('费用代码：规则说明写目录上的名称，目录没有名称时用卡上的说明', () => {
  const state = sampleState();
  try {
    setCurrentChargeCodeCatalogue({ loaded: true, entries: [{ chargeCode: 'FUEL_SURCHARGE', name: '燃油费' }, { chargeCode: 'OVERSIZE_SURCHARGE' }] });
    const { workbook } = formToWorkbook(state, spec);
    const descriptions = workbook.sheets.surcharges.map((row) => [row.chargeCode, row.description]);
    ok(descriptions.some(([code, description]) => code === 'FUEL_SURCHARGE' && description === '燃油费'), JSON.stringify(descriptions));
    ok(descriptions.some(([code, description]) => code === 'OVERSIZE_SURCHARGE' && description === '超尺寸费（合成演示值）'), JSON.stringify(descriptions));
  } finally {
    setCurrentChargeCodeCatalogue(emptyChargeCodeCatalogue);
  }
});

// ---- 问题定位 ----

test('问题按（表、行、列）查回表单控件，路径是运营看得懂的话', () => {
  const state = sampleState();
  const { workbook, origins } = formToWorkbook(state, spec);
  const oversize = state.fees[1];
  const rowOf = (sheet: string, predicate: (row: Record<string, unknown>) => boolean) =>
    workbook.sheets[sheet].findIndex(predicate) + 2;
  const problems = [
    { sheet: 'conditions', row: rowOf('conditions', (row) => row.source === 'LENGTH_AND_GIRTH'), column: 'threshold', code: 'CELL_INVALID', message: '不是十进制数' },
    { sheet: 'tables', row: 2, column: 'weightUnit', code: 'CELL_INVALID', message: '不是可取值' },
    { sheet: 'rates_first_continue', row: 3, column: 'firstAmount', code: 'CELL_INVALID', message: '金额不对' },
    { sheet: 'surcharges', row: 3, column: 'priority', code: 'CELL_REQUIRED', message: '必填格为空' },
    { sheet: 'card', row: 7, column: 'scope', code: 'CELL_REQUIRED', message: '必填格为空' },
    { sheet: 'total_bounds', row: 2, column: 'minimum', code: 'CONSTRUCTION_REJECTED', message: '最低收费要为正' },
    { sheet: '', row: 0, column: '', code: 'FILE_NOT_WORKBOOK', message: '不是工作簿' },
  ];
  const { located, unlocated } = mapProblems(problems, origins);
  equal(unlocated.length, 1);
  equal(unlocated[0].code, 'FILE_NOT_WORKBOOK');
  const [condition, weightUnit, rate, priority, scope, bounds] = located;
  equal(condition.where, '费用项 2「超尺寸费（合成演示值）」 · 条件 2 · 比较值');
  equal(condition.field, `fee.${oversize.uid}.cond.${oversize.conditions[1].uid}.value`);
  equal(condition.step, 'fees');
  equal(weightUnit.where, '基本信息 · 重量单位');
  equal(weightUnit.field, 'basics.weightUnit');
  equal(rate.where, '基础运费 · 第 2 行 · 首重金额');
  equal(rate.field, `base.row.${state.base.rows[1].uid}.firstAmount`);
  equal(priority.where, '费用项 2「超尺寸费（合成演示值）」 · 优先级');
  equal(scope.field, 'basics.scope');
  equal(bounds.step, 'bounds');
  deepEqual(problemCountsByStep(located), { fees: 2, basics: 2, base: 1, bounds: 1 });
});

test('表层面的问题（行号 0）落到该表的默认控件；找不到行的落默认控件而不是丢掉', () => {
  const { origins } = formToWorkbook(sampleState(), spec);
  const { located, unlocated } = mapProblems(
    [
      { sheet: 'weight_rounding', row: 0, column: '', code: 'CELL_REQUIRED', message: '缺' },
      { sheet: 'surcharges', row: 99, column: 'ruleId', code: 'ID_DUPLICATED', message: '重复' },
      { sheet: 'nonexistent', row: 3, column: 'x', code: 'SHEET_UNKNOWN', message: '多出的表' },
    ],
    origins,
  );
  equal(located.length, 2);
  equal(located[0].field, 'weight.method');
  equal(located[1].step, 'fees');
  equal(unlocated.length, 1);
});

test('偏远档位价表的「还没有目录」问题落在偏远档位目录那一格', () => {
  const state = sampleState();
  state.refs.remoteTierCatalogue = '';
  const { workbook, origins } = formToWorkbook(state, spec);
  const row = workbook.sheets.calculations.findIndex((candidate) => candidate.method === 'TABLE_LOOKUP_BY_REMOTE_TIER') + 2;
  const { located } = mapProblems([{ sheet: 'calculations', row, column: 'method', code: 'REFERENCE_UNRESOLVED', message: '没有目录' }], origins);
  equal(located[0].field, 'refs.remoteTierCatalogue');
  equal(stepOfField(located[0].field), 'refs');
  equal(located[0].where, '费用项 4「偏远地区费（合成演示值）」 · 偏远档位目录');
});

// ---- 本地校验 ----

test('空表单：基本信息一堆必填，每一条都带控件定位', () => {
  const issues = validateStep('basics', emptyState(), spec);
  ok(issues.length >= 8);
  ok(issues.every((issue) => issue.field.startsWith('basics.')));
  ok(issues.some((issue) => issue.field === 'basics.currency' && issue.text === '请选择币种'));
});

test('数字格式：金额写了单位或逗号会被拦下并说人话', () => {
  const state = sampleState();
  state.fees[1].amount = '35元';
  state.base.rows[0].cells.firstAmount = '1,200';
  const fee = validateStep('fees', state, spec);
  deepEqual(fee.map((issue) => issue.text), ['金额要填数字，如 12 或 0.5（不用逗号、不写单位）']);
  const base = validateStep('base', state, spec);
  equal(base.length, 1);
  equal(base[0].where, '基础运费 · 第 1 行');
});

test('币种单位一致：体积重阈值的单位与价表重量单位不同会被拦下', () => {
  const state = sampleState();
  state.fees[2].conditions = [newCondition({ source: 'VOLUMETRIC_WEIGHT', operator: 'GT', value: '20', unit: 'LB' })];
  const issues = validateStep('fees', state, spec);
  equal(issues.length, 1);
  ok(issues[0].text.includes('与价表的重量单位一致'));
});

test('重量规则：取较大者才要体积重除数；非末段必须有上界', () => {
  const state = sampleState();
  state.weight.method = 'ACTUAL_ONLY';
  state.weight.divisor = '';
  deepEqual(validateStep('weight', state, spec), []);
  state.weight.method = 'MAX';
  equal(validateStep('weight', state, spec).length, 1);
  state.weight.divisor = '5000';
  state.weight.chargeable = [newSegment({ mode: 'CEILING', increment: '0.5' }), newSegment({ mode: 'CEILING', increment: '1' })];
  const issues = validateStep('weight', state, spec);
  equal(issues.length, 1);
  ok(issues[0].field.endsWith('.maximum'));
});

test('偏远档位价表要有偏远档位目录；最低收费不能高于最高收费', () => {
  const state = sampleState();
  state.refs.remoteTierCatalogue = '';
  equal(validateStep('refs', state, spec).length, 1);
  state.bounds = { minimum: '300', maximum: '200' };
  equal(validateStep('bounds', state, spec).length, 1);
});

test('固定金额没有条件构造器，也不进互斥组', () => {
  const state = emptyState();
  Object.assign(state.basics, sampleState().basics);
  state.base = sampleState().base;
  state.weight = sampleState().weight;
  const fee = newFee('FIXED', 'KG');
  Object.assign(fee, { name: '操作费', code: 'HANDLING_FEE', amount: '3', groupName: '不该出现' });
  state.fees = [fee];
  const { workbook } = formToWorkbook(state, spec);
  deepEqual(workbook.sheets.fixed_charges, [
    { ruleId: `${state.basics.planId}-RULE-1`, chargeCode: 'HANDLING_FEE', description: '操作费', effect: 'ADD', amount: '3', order: '1' },
  ]);
  equal(workbook.sheets.surcharges, undefined);
  equal(workbook.sheets.conditions, undefined);
});

test('「每件都收」的起手条件是实重大于 0（FULL-03 里燃油费也是这么表达的）', () => {
  const row = alwaysCondition('KG');
  equal(`${row.source} ${row.operator} ${row.value} ${row.unit}`, 'ACTUAL_WEIGHT GT 0 KG');
});

test('构造门拒收的行层面问题（列是标识列）只说到行，焦点落这一行的第一个控件', () => {
  const state = sampleState();
  const { origins } = formToWorkbook(state, spec);
  const { located } = mapProblems(
    [{ sheet: 'rates_first_continue', row: 2, column: 'entryId', code: 'CONSTRUCTION_REJECTED', message: '首续重价表行立不住：parcel pricing: invalid rate entry' }],
    origins,
  );
  equal(located[0].where, '基础运费 · 第 1 行');
  equal(located[0].field, `base.row.${state.base.rows[0].uid}.zone`);
  equal(located[0].text, '首续重价表行立不住（原因见「原话」）');
  equal(located[0].original, 'parcel pricing: invalid rate entry');
});

test('服务端的话：中文留作话，夹带的英文领域错误收作原文', () => {
  deepEqual(problemWords('「LBS」不是可取值；可取：G、KG、OZ、LB'), { text: '「LBS」不是可取值；可取：G、KG、OZ、LB' });
  deepEqual(problemWords('最低收费立不住：parcel pricing: invalid total charge bounds'), {
    text: '最低收费立不住（原因见「原话」）',
    original: 'parcel pricing: invalid total charge bounds',
  });
  deepEqual(problemWords('invalid thing'), { text: '没有通过检查', original: 'invalid thing' });
});

test('按重量单价的基础价表：生成单价行，译成的文档带 unitPrice', () => {
  const state = costCardState();
  state.idHints = {};
  state.base = { family: 'UNIT_PRICE', rows: [newRateRow({ zone: 'Z1', amountPerUnit: '12.5' })] };
  const { workbook } = formToWorkbook(state, spec);
  deepEqual(workbook.sheets.rates_unit_price, [{ tableId: `${state.basics.planId}-TABLE`, entryId: `${state.basics.planId}-RATE-1`, zone: 'Z1', amountPerUnit: '12.5' }]);
  const view = parsePriceCardContent(workbookToDocument(workbook));
  ok(view.feeItems[0].how.some((line) => line.includes('每千克 12.50 元')), view.feeItems[0].how.join('|'));
});

test('按固定百分比、基数取其他全部费用：不绑参考序列，依赖写 ALL_CHARGES', () => {
  const state = costCardState();
  state.idHints = {};
  const fee = newFee('PERCENT', 'KG');
  Object.assign(fee, { name: '服务费', code: 'SERVICE_FEE', percentMode: 'FIXED', percentage: '12.5', basis: 'ALL' });
  state.fees = [fee];
  const { workbook } = formToWorkbook(state, spec);
  equal(workbook.sheets.reference_series, undefined);
  deepEqual(workbook.sheets.charge_dependencies, [{ dependencyId: `${state.basics.planId}-DEP-1`, chargeCode: 'SERVICE_FEE', composition: 'ALL_CHARGES' }]);
  deepEqual(workbook.sheets.calculations, [{ nodeId: `${state.basics.planId}-CALC-1`, method: 'PERCENT_OF_BASIS', basisDependencyId: `${state.basics.planId}-DEP-1`, percentage: '12.5' }]);
  const view = parsePriceCardContent(workbookToDocument(workbook));
  const item = view.feeItems.find((candidate) => candidate.name === '服务费');
  deepEqual(item?.how, ['按其他已计收费用之和的 12.5% 收取']);
});

test('两项同属一个互斥组：都写 GROUPED 与组名，优先级逐项带出；不互斥的写 STANDALONE', () => {
  const state = sampleState();
  const rows = formToWorkbook(state, spec).workbook.sheets.surcharges;
  deepEqual(
    rows.map((row) => [row.chargeCode, row.exclusivity, row.exclusivityGroup ?? null, row.priority ?? null]),
    [
      ['FUEL_SURCHARGE', 'STANDALONE', null, null],
      ['OVERSIZE_SURCHARGE', 'GROUPED', 'SYN-GROUP-OVERSIZE-OVERWEIGHT', '1'],
      ['OVERWEIGHT_SURCHARGE', 'GROUPED', 'SYN-GROUP-OVERSIZE-OVERWEIGHT', '1'],
      ['REMOTE_AREA_SURCHARGE', 'STANDALONE', null, null],
    ],
  );
});

test('同一格被几张价表共用时服务端各报一遍，页面只留一条', () => {
  const { origins } = formToWorkbook(sampleState(), spec);
  const same = { code: 'CELL_INVALID', column: 'currency', message: '币种码 "XXX" 不在产品内置的目录里' };
  const { located } = mapProblems(
    [
      { ...same, sheet: 'tables', row: 2 },
      { ...same, sheet: 'tables', row: 3 },
    ],
    origins,
  );
  equal(located.length, 1);
  equal(located[0].where, '基本信息 · 币种');
});

test('服务端话里带的生成标识换回表单里的名字：价表、费用项', () => {
  const state = sampleState();
  const { origins } = formToWorkbook(state, spec);
  const P = state.basics.planId;
  const { located } = mapProblems(
    [
      { sheet: 'tables', row: 2, column: 'tableId', code: 'CONSTRUCTION_REJECTED', message: `价表 ${P}-TABLE立不住：parcel pricing: rate interval overlap: zone Z1` },
      { sheet: 'tables', row: 3, column: 'tableId', code: 'CONSTRUCTION_REJECTED', message: `价表 ${P}-TABLE-4立不住：parcel pricing: rate table conflict` },
    ],
    origins,
  );
  equal(located[0].text, '价表 基础运费价表立不住（原因见「原话」）');
  equal(located[1].text, '价表 费用项 4「偏远地区费（合成演示值）」 · 价表立不住（原因见「原话」）');
  ok(located[0].original?.includes('rate interval overlap'));
});

test('本地校验：互斥组优先级要大于 0，体积重除数要大于 0', () => {
  const state = sampleState();
  state.fees[1].priority = '0';
  state.weight.divisor = '0';
  equal(validateStep('fees', state, spec).length, 1);
  const weight = validateStep('weight', state, spec);
  equal(weight.length, 1);
  equal(weight[0].text, '体积重除数要大于 0');
});

// ---- 规格口的 allowedValuesWhen ----

test('allowedValuesWhen：同一行来源是地址性质时类别才封闭，其余来源仍是开放词汇', () => {
  deepEqual(closedValuesWhen(spec, 'conditions', 'category', { source: 'ADDRESS_NATURE' }), ['COMMERCIAL', 'RESIDENTIAL']);
  equal(closedValuesWhen(spec, 'conditions', 'category', { source: 'ZONE' }), null);
  equal(closedValuesWhen(spec, 'conditions', 'category', { source: 'ADDRESS_TYPE' }), null);
  equal(closedValuesWhen(spec, 'conditions', 'category', {}), null);
  // 没有 allowedValuesWhen 的列永远答 null。
  equal(closedValuesWhen(spec, 'conditions', 'threshold', { source: 'ADDRESS_NATURE' }), null);
});

test('类别下拉：封闭时按规格口的取值出选项并译成商业 / 住宅，开放时答 null 按文本画', () => {
  deepEqual(conditionCategoryChoices(spec, 'ADDRESS_NATURE'), [
    { value: 'COMMERCIAL', label: '商业' },
    { value: 'RESIDENTIAL', label: '住宅' },
  ]);
  equal(conditionCategoryChoices(spec, 'ZONE'), null);
  equal(conditionCategoryChoices(spec, 'SERVICE_OPTION'), null);
  equal(conditionCategoryChoices(spec, ''), null);
});

test('类别下拉的取值取自规格口、不在前端写死：规格口多给一个取值，选项就多一个，词典没有的以码原样显示', () => {
  const changed = JSON.parse(JSON.stringify(spec)) as PriceCardTemplateSpec;
  const column = changed.sheets.find((sheet) => sheet.name === 'conditions')?.columns.find((candidate) => candidate.key === 'category');
  ok(column?.allowedValuesWhen);
  column.allowedValuesWhen[0].allowedValues = ['COMMERCIAL', 'RESIDENTIAL', 'INDUSTRIAL'];
  deepEqual(
    conditionCategoryChoices(changed, 'ADDRESS_NATURE')?.map((choice) => choice.label),
    ['商业', '住宅', 'INDUSTRIAL'],
  );
});

test('地址性质的类别要在规格口给的取值里；分区、偏远档位、服务选项照文本填', () => {
  const state = sampleState();
  state.fees[2].conditions = [newCondition({ source: 'ADDRESS_NATURE', operator: 'EQ', value: 'FACTORY' })];
  const bad = validateStep('fees', state, spec);
  equal(bad.length, 1);
  equal(bad[0].text, '类别不在可选范围内，请重新选择');
  state.fees[2].conditions = [newCondition({ source: 'ADDRESS_NATURE', operator: 'EQ', value: 'RESIDENTIAL' })];
  deepEqual(validateStep('fees', state, spec), []);
  state.fees[2].conditions = [newCondition({ source: 'ZONE', operator: 'EQ', value: '随便什么分区名' })];
  deepEqual(validateStep('fees', state, spec), []);
  state.fees[2].conditions = [newCondition({ source: 'ZONE', operator: 'EQ', value: '' })];
  equal(validateStep('fees', state, spec).length, 1);
});

test('地址性质条件生成的工作簿带 category，译成的文档念成「地址性质等于住宅」', () => {
  const state = sampleState();
  state.fees[2].conditions = [newCondition({ source: 'ADDRESS_NATURE', operator: 'EQ', value: 'RESIDENTIAL' })];
  const { workbook } = formToWorkbook(state, spec);
  const row = workbook.sheets.conditions.find((candidate) => candidate.source === 'ADDRESS_NATURE');
  deepEqual(row && { source: row.source, operator: row.operator, category: row.category, threshold: row.threshold ?? null }, {
    source: 'ADDRESS_NATURE',
    operator: 'EQ',
    category: 'RESIDENTIAL',
    threshold: null,
  });
  const view = parsePriceCardContent(workbookToDocument(workbook));
  deepEqual(view.feeItems.find((item) => item.name.startsWith('超重'))?.when, ['地址性质等于住宅']);
});

// ---- 币种：规格口与币种目录 ----

const specCurrencies = (): string[] => spec.sheets.find((sheet) => sheet.name === 'tables')?.columns.find((column) => column.key === 'currency')?.allowedValues ?? [];

test('规格口给了币种取值：下拉以规格口为准，名字取目录；两处一致时没有差异', () => {
  const codes = specCurrencies();
  ok(codes.includes('CNY'));
  const catalogue = codes.map((code) => ({ code, label: `名字（${code}）` }));
  const choices = currencyChoices(spec, catalogue);
  deepEqual(choices.options?.[0], { value: codes[0], label: `名字（${codes[0]}）` });
  equal(choices.options?.length, codes.length);
  deepEqual([choices.onlyInSpec, choices.onlyInCatalogue], [[], []]);
});

test('币种目录与规格口不一致：以规格口为准，差异分开报出', () => {
  const codes = specCurrencies();
  const catalogue = [...codes.filter((code) => code !== 'JPY'), 'ZZZ'].map((code) => ({ code, label: code }));
  const choices = currencyChoices(spec, catalogue);
  ok(choices.options?.some((option) => option.value === 'JPY'));
  ok(!choices.options?.some((option) => option.value === 'ZZZ'));
  deepEqual([choices.onlyInSpec, choices.onlyInCatalogue], [['JPY'], ['ZZZ']]);
});

test('币种：目录读不到就用规格口的码；规格口没给取值（旧后端）就只用目录；两处都没有答 null', () => {
  const codes = specCurrencies();
  deepEqual(currencyChoices(spec, null).options?.slice(0, 2), codes.slice(0, 2).map((code) => ({ value: code, label: code })));
  const old = JSON.parse(JSON.stringify(spec)) as PriceCardTemplateSpec;
  const currency = old.sheets.find((sheet) => sheet.name === 'tables')?.columns.find((column) => column.key === 'currency');
  ok(currency);
  delete currency.allowedValues;
  deepEqual(currencyChoices(old, [{ code: 'CNY', label: '人民币（CNY）' }]).options, [{ value: 'CNY', label: '人民币（CNY）' }]);
  equal(currencyChoices(old, null).options, null);
});

test('币种下拉只列本公司启用着的；启用范围读不到不收窄；当前值没启用时留一项并括注', () => {
  const options = [
    { value: 'CNY', label: '人民币（CNY）' },
    { value: 'SGD', label: '新加坡元（SGD）' },
    { value: 'USD', label: '美元（USD）' },
  ];
  deepEqual(enabledCurrencyChoices(options, null, 'USD'), options);
  deepEqual(
    enabledCurrencyChoices(options, ['CNY', 'SGD'], '').map((option) => option.value),
    ['CNY', 'SGD'],
  );
  deepEqual(enabledCurrencyChoices(options, ['CNY'], 'CNY'), [options[0]]);
  deepEqual(enabledCurrencyChoices(options, ['CNY'], 'USD'), [options[0], { value: 'USD', label: '美元（USD）（本公司没有启用）' }]);
  deepEqual(enabledCurrencyChoices(options, [], 'JPY'), [{ value: 'JPY', label: 'JPY（本公司没有启用）' }]);
});

test('币种不在规格口的取值里会被本地拦下', () => {
  const state = sampleState();
  state.basics.currency = 'ZZZ';
  const issues = validateStep('basics', state, spec);
  equal(issues.length, 1);
  equal(issues[0].field, 'basics.currency');
});

// ---- 问题清单被截断 / 整份太大 ----

test('PROBLEMS_TRUNCATED：说明放总清单顶部，不当问题映射、不计入条数，也不进说不到格子的清单', () => {
  const { origins } = formToWorkbook(sampleState(), spec);
  const mapped = mapProblems(
    [
      { sheet: '', row: 0, column: '', code: 'PROBLEMS_TRUNCATED', message: '问题太多，已显示先发现的 1000 条；先改这些再重新校验，其余的会在下一次校验里出现' },
      { sheet: 'tables', row: 2, column: 'weightUnit', code: 'CELL_INVALID', message: '不是可取值' },
    ],
    origins,
  );
  equal(mapped.truncated, '问题太多，已显示先发现的 1000 条；先改这些再重新校验，其余的会在下一次校验里出现');
  equal(mapped.located.length, 1);
  equal(mapped.unlocated.length, 0);
  equal(mapProblems([], origins).truncated, null);
});

test('FILE_TOO_LARGE：说「太大，请拆分」，服务端点名的上限收作原文', () => {
  const words = unlocatedWords({ sheet: '', row: 0, column: '', code: 'FILE_TOO_LARGE', message: '读不出这份工作簿：表超过 64 张的技术上限' });
  equal(words.text, '这份价卡太大，请拆分成几张再提交。');
  equal(words.original, '读不出这份工作簿：表超过 64 张的技术上限');
  const { origins } = formToWorkbook(sampleState(), spec);
  const mapped = mapProblems([{ sheet: '', row: 0, column: '', code: 'FILE_TOO_LARGE', message: '超限' }], origins);
  equal(mapped.located.length, 0);
  equal(mapped.unlocated.length, 1);
  // 别的整份层面的问题照旧：中文留作话。
  equal(unlocatedWords({ sheet: '', row: 0, column: '', code: 'FILE_NOT_WORKBOOK', message: '不是可读的工作簿' }).text, '不是可读的工作簿');
});

// ---- 金额与阈值一律按字符串发 ----

test('生成的工作簿里每一格都是字符串或 null，没有数字：金额、阈值、顺序号、优先级、百分比都是写出来的文本', () => {
  const sets: Record<string, CardFormState> = { sample: sampleState(), cost: costCardState(), surcharge: surchargeCardState(), full03: workbookToForm(full03Workbook()) };
  const fixed = sampleState();
  const fee = newFee('FIXED', 'KG');
  Object.assign(fee, { name: '操作费', code: 'HANDLING_FEE', amount: '3' });
  fixed.fees = [fee];
  sets.fixed = fixed;
  for (const [name, state] of Object.entries(sets)) {
    const { workbook } = formToWorkbook(state, spec);
    for (const [sheet, rows] of Object.entries(workbook.sheets)) {
      for (const row of rows) {
        for (const [column, cell] of Object.entries(row)) {
          ok(cell === null || typeof cell === 'string', `${name}：${sheet}.${column} 是 ${typeof cell}`);
        }
      }
    }
    equal(typeof JSON.stringify(workbook), 'string');
  }
  // 抽几格点名核：阈值、金额、顺序号、优先级。
  const sample = formToWorkbook(sampleState(), spec).workbook;
  equal(sample.sheets.conditions.find((row) => row.source === 'LONGEST_SIDE')?.threshold, '100');
  equal(sample.sheets.calculations.find((row) => row.method === 'FIXED_AMOUNT')?.amount, '35');
  equal(sample.sheets.surcharges.find((row) => row.exclusivity === 'GROUPED')?.priority, '1');
  equal(sample.sheets.total_bounds[0].minimum, '120.99');
  const handling = formToWorkbook(fixed, spec).workbook;
  equal(handling.sheets.fixed_charges[0].order, '1');
  equal(handling.sheets.fixed_charges[0].amount, '3');
});

// ---- 适用服务产品（ADR-0382 决定一、四）----

const purposeCodes = ['CUSTOMER_CHARGE', 'SUPPLIER_COST', 'INTERNAL_PRICE'];

/**
 * 规格口升到 PPT-3 的样子：card 表多一个字段 serviceProducts（PPT-3 里这一行总在，null 即不声明）。今天的规格取数里还没有它，
 * 这里按钉住的字段名补一份。
 */
function specWithServiceProducts(): PriceCardTemplateSpec {
  const upgraded = JSON.parse(JSON.stringify(spec)) as PriceCardTemplateSpec;
  upgraded.templateVersion = 'PPT-3';
  upgraded.acceptedTemplateVersions = [...upgraded.acceptedTemplateVersions, 'PPT-3'];
  const card = upgraded.sheets.find((sheet) => sheet.name === 'card');
  ok(card);
  const at = card.columns.findIndex((column) => column.key === 'purpose') + 1;
  card.columns.splice(at, 0, { key: 'serviceProducts', title: '适用服务产品', requirement: 'optional', description: '', multiValued: true });
  return upgraded;
}

function sellCardState(products: string[]): CardFormState {
  const state = costCardState();
  state.basics = basicsWithDirection(state.basics, 'SELL', purposeCodes);
  state.basics.serviceProducts = products;
  return state;
}

const cardRowsOf = (workbook: PriceCardWorkbook) => Object.fromEntries(workbook.sheets.card.map((row) => [row.field as string, row.value]));
const cardKeysOf = (target: PriceCardTemplateSpec) => target.sheets.find((sheet) => sheet.name === 'card')?.columns.map((column) => column.key);

// Covers: 方向离开售价时丢掉已选产品，切回售价也不复原；用途跟着方向配对，运营改过的用途不动。
test('换价格方向：离开售价丢掉适用服务产品，用途照旧跟着配对', () => {
  const sell = { ...emptyState().basics, direction: 'SELL', purpose: 'CUSTOMER_CHARGE', serviceProducts: ['SYN-SP-FBA', 'SYN-SP-EXPRESS'] };
  const buy = basicsWithDirection(sell, 'BUY', purposeCodes);
  equal(buy.direction, 'BUY');
  equal(buy.purpose, 'SUPPLIER_COST');
  deepEqual(buy.serviceProducts, []);
  deepEqual(basicsWithDirection(buy, 'SELL', purposeCodes).serviceProducts, []);
  deepEqual(basicsWithDirection(sell, 'INTERNAL', purposeCodes).serviceProducts, []);
  deepEqual(basicsWithDirection(sell, 'SELL', purposeCodes).serviceProducts, ['SYN-SP-FBA', 'SYN-SP-EXPRESS']);
  equal(basicsWithDirection({ ...sell, purpose: 'INTERNAL_PRICE' }, 'BUY', purposeCodes).purpose, 'INTERNAL_PRICE');
  const authorized = { ...sell, authId: 'SYN-AU-1', authVersion: 'v1' };
  equal(basicsWithDirection(authorized, 'BUY', purposeCodes).authId, '');
  equal(basicsWithDirection(authorized, 'SELL', purposeCodes).authId, 'SYN-AU-1');
  equal(basicsWithDirection({ ...emptyState().basics }, 'SELL', purposeCodes).purpose, 'CUSTOMER_CHARGE');
  equal(basicsWithDirection({ ...emptyState().basics }, 'SELL', ['SUPPLIER_COST']).purpose, '');
});

// Covers: 规格口列了 serviceProducts（PPT-3）就照「字段列全」总写这一行，次序随规格口：售价卡选了产品写去重排序的分号串，
// 没选或不是售价卡写 null；模板版本照规格口。
test('工作簿：规格口列了 serviceProducts 就总写这一行，值随方向与选择', () => {
  const upgraded = specWithServiceProducts();
  const named = formToWorkbook(sellCardState(['SYN-SP-FBA', 'SYN-SP-EXPRESS', 'SYN-SP-FBA']), upgraded).workbook;
  deepEqual(named.sheets.card.map((row) => row.field), cardKeysOf(upgraded));
  equal(cardRowsOf(named).serviceProducts, 'SYN-SP-EXPRESS;SYN-SP-FBA');
  equal(named.templateVersion, 'PPT-3');
  equal(cardRowsOf(named).templateVersion, 'PPT-3');
  deepEqual(workbookServiceProducts(named), ['SYN-SP-EXPRESS', 'SYN-SP-FBA']);

  const none = formToWorkbook(sellCardState([]), upgraded).workbook;
  deepEqual(none.sheets.card.map((row) => row.field), cardKeysOf(upgraded));
  equal(cardRowsOf(none).serviceProducts, null);

  const buy = costCardState();
  buy.basics.serviceProducts = ['SYN-SP-FBA'];
  equal(cardRowsOf(formToWorkbook(buy, upgraded).workbook).serviceProducts, null);
});

// Covers: 规格口没列 serviceProducts（PPT-1、PPT-2）就一行都不写，选了产品也不写，模板版本照规格口——不替服务端把版本往上抬。
test('工作簿：规格口没列 serviceProducts 就不写这一行，模板版本照规格口', () => {
  const { workbook } = formToWorkbook(sellCardState(['SYN-SP-FBA']), spec);
  deepEqual(workbook.sheets.card.map((row) => row.field), cardKeysOf(spec));
  ok(!('serviceProducts' in cardRowsOf(workbook)));
  equal(workbook.templateVersion, spec.templateVersion);
  equal(cardRowsOf(workbook).templateVersion, spec.templateVersion);
  equal(specTakesServiceProducts(spec), false);
  equal(specTakesServiceProducts(specWithServiceProducts()), true);
});

// Covers: 文档映射——带产品时方案文档带 serviceProducts 键，不带时键缺席；详情解析认得这个键，不当「未识别的内容」。
test('文档：带产品才有 serviceProducts 键，解析不把它当未识别的内容', () => {
  const upgraded = specWithServiceProducts();
  const named = workbookToDocument(formToWorkbook(sellCardState(['SYN-SP-FBA', 'SYN-SP-EXPRESS']), upgraded).workbook);
  deepEqual(named.serviceProducts, ['SYN-SP-EXPRESS', 'SYN-SP-FBA']);
  equal(parsePriceCardContent(named).unsupportedCount, 0);
  ok(!('serviceProducts' in workbookToDocument(formToWorkbook(sellCardState([]), upgraded).workbook)));
  ok(!('serviceProducts' in workbookToDocument(formToWorkbook(costCardState(), upgraded).workbook)));
});

// Covers: 工作簿还原成表单时带回适用产品（null 即没选），再生成回来一字不差。
test('还原：工作簿里的适用产品回到表单，再生成回来相同', () => {
  const upgraded = specWithServiceProducts();
  const { workbook } = formToWorkbook(sellCardState(['SYN-SP-FBA', 'SYN-SP-EXPRESS']), upgraded);
  const restored = workbookToForm(workbook);
  deepEqual(restored.basics.serviceProducts, ['SYN-SP-EXPRESS', 'SYN-SP-FBA']);
  assertSameWorkbook(formToWorkbook(restored, upgraded).workbook, workbook);
  deepEqual(workbookToForm(formToWorkbook(sellCardState([]), upgraded).workbook).basics.serviceProducts, []);
});

// Covers: 服务端对 card 表 serviceProducts 那一行的问题（字段缺、字段不认、值不对）都标回基本信息里的「适用服务产品」；
// 模板版本不收（TEMPLATE_VERSION_UNSUPPORTED，表名为空）是整份层面的问题，说不到格子。问题码取自后端 ports 的模板问题码。
test('card 表 serviceProducts 的问题落在适用服务产品上，模板版本不收说不到格子', () => {
  const upgraded = specWithServiceProducts();
  const { workbook, origins } = formToWorkbook(sellCardState(['SYN-SP-FBA']), upgraded);
  const row = workbook.sheets.card.findIndex((candidate) => candidate.field === 'serviceProducts') + 2;
  const { located, unlocated } = mapProblems(
    [
      { sheet: 'card', row, column: 'serviceProducts', code: 'FIELD_UNKNOWN', message: '字段 serviceProducts 不在 card 表的字段集合里' },
      { sheet: 'card', row: 0, column: 'serviceProducts', code: 'FIELD_MISSING', message: '缺字段 serviceProducts' },
      { sheet: 'card', row, column: 'serviceProducts', code: 'CELL_INVALID', message: '只有售价卡能声明适用服务产品' },
      { sheet: '', row: 0, column: '', code: 'TEMPLATE_VERSION_UNSUPPORTED', message: '本构建认 PPT-1、PPT-2' },
    ],
    origins,
  );
  equal(located.length, 3);
  for (const entry of located) {
    equal(entry.field, 'basics.serviceProducts');
    equal(entry.step, 'basics');
    equal(entry.where, '基本信息 · 适用服务产品');
  }
  deepEqual(unlocated.map((problem) => problem.code), ['TEMPLATE_VERSION_UNSUPPORTED']);
});

// ---- 票级计价重量的聚合方式（ADR-0364 决定三）----

function specWithShipmentWeight(): PriceCardTemplateSpec {
  const upgraded = specWithServiceProducts();
  upgraded.templateVersion = 'PPT-4';
  upgraded.acceptedTemplateVersions = [...upgraded.acceptedTemplateVersions, 'PPT-4'];
  const card = upgraded.sheets.find((sheet) => sheet.name === 'card');
  ok(card);
  card.columns.push(
    {
      key: 'shipmentWeightAggregation',
      title: '票级计价重量聚合方式',
      requirement: 'conditional',
      description: '',
      allowedValues: ['TOTALS_THEN_DERIVE', 'PER_PIECE_THEN_SUM'],
    },
    {
      key: 'shipmentWeightRoundingPoint',
      title: '逐件求和进位点',
      requirement: 'conditional',
      description: '',
      allowedValues: ['ROUND_EACH_THEN_SUM', 'SUM_THEN_ROUND_ONCE'],
    },
  );
  return upgraded;
}

// Covers: 规格口列了票级两格就写进工作簿；按票必填的值能读回去，逐包裹与主单级不写，旧规格口一行都不写。
test('工作簿：票级聚合方式与进位点随规格口往返，不预选', () => {
  const upgraded = specWithShipmentWeight();
  ok(specTakesShipmentWeightAggregation(upgraded));
  ok(!specTakesShipmentWeightAggregation(spec));
  const state = costCardState();
  state.basics = basicsWithAggregation(state.basics, 'PER_SHIPMENT');
  state.basics.shipmentWeightAggregation = 'PER_PIECE_THEN_SUM';
  state.basics.shipmentWeightRoundingPoint = 'ROUND_EACH_THEN_SUM';
  const rows = cardRowsOf(formToWorkbook(state, upgraded).workbook);
  equal(rows.shipmentWeightAggregation, 'PER_PIECE_THEN_SUM');
  equal(rows.shipmentWeightRoundingPoint, 'ROUND_EACH_THEN_SUM');
  const restored = workbookToForm(formToWorkbook(state, upgraded).workbook);
  equal(restored.basics.shipmentWeightAggregation, 'PER_PIECE_THEN_SUM');
  equal(restored.basics.shipmentWeightRoundingPoint, 'ROUND_EACH_THEN_SUM');

  const totals = costCardState();
  totals.basics = basicsWithAggregation(totals.basics, 'PER_SHIPMENT');
  totals.basics.shipmentWeightAggregation = 'TOTALS_THEN_DERIVE';
  totals.basics.shipmentWeightRoundingPoint = 'SUM_THEN_ROUND_ONCE';
  equal(cardRowsOf(formToWorkbook(totals, upgraded).workbook).shipmentWeightRoundingPoint, null);

  const perPackage = costCardState();
  perPackage.basics.shipmentWeightAggregation = 'TOTALS_THEN_DERIVE';
  equal(cardRowsOf(formToWorkbook(perPackage, upgraded).workbook).shipmentWeightAggregation, null);
  equal(basicsWithAggregation(state.basics, 'PER_PACKAGE').shipmentWeightAggregation, '');

  const issues = validateAll(state, upgraded).filter((issue) => issue.field === 'basics.shipmentWeightAggregation');
  equal(issues.length, 0);
  const blank = costCardState();
  blank.basics = basicsWithAggregation(blank.basics, 'PER_SHIPMENT');
  const missing = validateAll(blank, upgraded).map((issue) => issue.field);
  ok(missing.includes('basics.shipmentWeightAggregation'));
  ok(!('shipmentWeightAggregation' in cardRowsOf(formToWorkbook(state, spec).workbook)));
});

test('金额取整必填：三格空着各报一条，不预填', () => {
  const blank = emptyState();
  deepEqual(blank.amountRounding, { mode: '', increment: '', points: [] });
  const fields = validateStep('bounds', blank, spec).map((issue) => issue.field);
  ok(fields.includes('rounding.mode'), fields.join());
  ok(fields.includes('rounding.increment'), fields.join());
  ok(fields.includes('rounding.points'), fields.join());
  deepEqual(validateStep('bounds', sampleState(), spec), []);
});

test('改出新版时原卡没写金额取整：三格留空，在「总额与取整」那一步报字段错，不默默放过', () => {
  const original = full03Workbook();
  const card = original.sheets.card.map((row) => (String(row.field).startsWith('amountRounding') ? { ...row, value: null } : row));
  const state = workbookAsNewVersion({ ...original, sheets: { ...original.sheets, card } });
  deepEqual(state.amountRounding, { mode: '', increment: '', points: [] });
  const bounds = validateAll(state, spec).filter((issue) => issue.where === '金额取整').map((issue) => issue.field);
  deepEqual(bounds.sort(), ['rounding.increment', 'rounding.mode', 'rounding.points']);
});

test('版本由系统排：没排好拦住检查，排好了不拦；格里的话照价卡编号说', () => {
  const at = field.basics('planVersion');
  deepEqual(planVersionIssues({ status: 'idle' }), []);
  deepEqual(planVersionIssues({ status: 'loading' }), [{ field: at, where: '基本信息', text: '正在排版本号，排好再检查' }]);
  deepEqual(planVersionIssues({ status: 'failed' }), [{ field: at, where: '基本信息', text: '版本号没排出来，点「重试」' }]);
  const ready = { status: 'ready', version: 'v3', replacesPendingDraft: false, takenVersions: ['v1', 'v2'] } as const;
  deepEqual(planVersionIssues(ready), []);
  equal(planVersionNote({ status: 'idle' }), '填了价卡编号，系统接着已有的版本往下排。');
  equal(planVersionNote({ ...ready, takenVersions: [] }), '这个价卡编号的第一版。');
  equal(planVersionNote(ready), '系统排的，接在已有的 2 版之后。');
  equal(planVersionCaution(ready), null);
  equal(planVersionCaution({ ...ready, replacesPendingDraft: true }), '这一版已有一份还没批准的，存下会换掉它。');
});

test('版本不再是人填的格：空着版本的基本信息不报「请填写版本」', () => {
  const state = sampleState();
  state.basics.planVersion = '';
  const issues = validateAll(state, spec).filter((issue) => issue.field === field.basics('planVersion'));
  deepEqual(issues, []);
});
