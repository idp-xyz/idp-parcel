// 工作簿 → 表单状态（「表单 → 工作簿」的反方向）。
//
// 价卡详情的「改出新版」把读口交回的工作簿从这里开场。还原时把现成的标识记进 idHints，生成时原样用回，
// 所以没改过的内容再交回去，内容摘要与原卡相同。新版本号由操作者填，workbookAsNewVersion 把方案版本清空。
// 表单表达不了的结构（取较大者、排除条款、条件最低计价重量、版本清单依赖、嵌套条件组、
// 带不走的参考序列绑定……）抛 NotRepresentable，不静默丢掉；那种卡改用同一读口的电子表格下载。

import type { PriceCardWorkbook } from '../api';
import { featureMeasure } from '../price-card-content';
import {
  emptyState,
  newCondition,
  newRateRow,
  newSegment,
  nextUid,
  type CardFormState,
  type ConditionRow,
  type FeeItemState,
  type FeeKind,
  type RateRow,
  type RoundingSegment,
} from './model';
import { familySheet, sheetNames } from './spec';
import { serviceProductsCardField, serviceProductsOfCell, shipmentWeightAggregationField, shipmentWeightRoundingPointField } from './workbook';

/** 页面表单填不了的那一处；`message` 是它叫什么，页面接在「页面表单填不了它的」后面念。 */
export class NotRepresentable extends Error {}

type Row = Record<string, string | number | null>;

export function workbookAsNewVersion(workbook: PriceCardWorkbook): CardFormState {
  const state = workbookToForm(workbook);
  state.basics.planVersion = '';
  return state;
}

export function workbookToForm(workbook: PriceCardWorkbook): CardFormState {
  const state = emptyState();
  const hints = state.idHints;
  const sheet = (name: string): Row[] => workbook.sheets[name] ?? [];
  const text = (row: Row, key: string): string => {
    const value = row[key];
    return value === null || value === undefined ? '' : String(value);
  };
  const card = (key: string): string => {
    const found = sheet(sheetNames.card).find((row) => row.field === key);
    return found === undefined ? '' : text(found, 'value');
  };
  for (const [name, word] of [['exclusions', '排除条款'], ['manifest_dependencies', '另外依赖的版本清单']]) {
    if (sheet(name).length > 0) throw new NotRepresentable(word);
  }

  const mainTableId = card('rateTableId');
  const tables = sheet(sheetNames.tables);
  const header = tables.find((row) => text(row, 'tableId') === mainTableId);
  if (header === undefined) throw new NotRepresentable('主价表（没有找到）');

  Object.assign(state.basics, {
    planId: card('planId'),
    planVersion: card('planVersion'),
    scope: card('scope'),
    direction: card('direction'),
    purpose: card('purpose'),
    serviceProducts: serviceProductsOfCell(card(serviceProductsCardField)),
    aggregation: card('aggregation'),
    shipmentWeightAggregation: card(shipmentWeightAggregationField),
    shipmentWeightRoundingPoint: card(shipmentWeightRoundingPointField),
    baseChargeCode: card('baseChargeCode'),
    currency: text(header, 'currency'),
    weightUnit: text(header, 'weightUnit'),
    periodStartsAt: card('periodStartsAt'),
    periodEndsAt: card('periodEndsAt'),
    authId: card('directionAuthorizationId'),
    authVersion: card('directionAuthorizationVersion'),
  });
  hints.table = mainTableId;
  hints.tableVersion = text(header, 'tableVersion');
  hints.weight = card('weightPolicyId');
  hints.weightVersion = card('weightPolicyVersion');

  // 基础运费价表。
  const family = text(header, 'family');
  state.base.family = family;
  const baseSheet = familySheet[family];
  state.base.rows = sheet(baseSheet)
    .filter((row) => text(row, 'tableId') === mainTableId)
    .map((row) => rateRowOf(row, hints, (uid) => `rate:${uid}`));

  // 重量规则。
  state.weight.method = card('weightMethod');
  state.weight.divisor = card('volumetricDivisor');
  state.weight.lengthUnit = card('volumetricLengthUnit');
  const segments = (policy: string): RoundingSegment[] => {
    const rows = sheet(sheetNames.weightRounding).filter((row) => text(row, 'policy') === policy);
    return rows.length === 0
      ? [newSegment()]
      : rows.map((row) => newSegment({ mode: text(row, 'mode'), increment: text(row, 'increment'), maximum: text(row, 'maximum') }));
  };
  state.weight.chargeable = segments('CHARGEABLE');
  state.weight.volumetric = segments('VOLUMETRIC');

  // 卡上没写金额取整时三格留空，不补默认：改出新版的人在「总额与取整」那一步被要求填上（validate.ts 的 boundsIssues），按这一版
  // 原样交回去，结算照旧入不了账。
  if (card('amountRoundingMode') !== '') {
    state.amountRounding = {
      mode: card('amountRoundingMode'),
      increment: card('amountRoundingIncrement'),
      points: card('amountRoundingPoints').split(';'),
    };
  }

  const bounds = sheet(sheetNames.totalBounds)[0];
  if (bounds !== undefined) state.bounds = { minimum: text(bounds, 'minimum'), maximum: text(bounds, 'maximum') };

  for (const row of sheet(sheetNames.referenceCatalogues)) {
    if (text(row, 'kind') === 'ZONE') state.refs.zoneCatalogue = text(row, 'catalogueId');
    if (text(row, 'kind') === 'REMOTE_TIER') state.refs.remoteTierCatalogue = text(row, 'catalogueId');
  }

  // 费用项：先固定费用，再附加费，各按表里的先后。
  for (const row of sheet(sheetNames.fixedCharges)) {
    if (text(row, 'effect') !== 'ADD' || text(row, 'unit') !== '') throw new NotRepresentable('固定费用（不是按计价对象加收的）');
    const fee = blankFee('FIXED');
    fee.name = text(row, 'description');
    fee.code = text(row, 'chargeCode');
    fee.codeEdited = true;
    fee.amount = text(row, 'amount');
    hints[`fee:${fee.uid}:rule`] = text(row, 'ruleId');
    state.fees.push(fee);
  }

  const conditions = sheet(sheetNames.conditions);
  const calculations = sheet(sheetNames.calculations);
  const dependencies = sheet(sheetNames.chargeDependencies);
  const seriesBindings = sheet(sheetNames.referenceSeries);
  for (const rule of sheet(sheetNames.surcharges)) {
    if (text(rule, 'effect') !== 'ADD' || text(rule, 'unit') !== '' || text(rule, 'minimumWeightId') !== '') {
      throw new NotRepresentable('附加费（不是按计价对象加收，或另有最低计价重量）');
    }
    const calc = calculations.find((row) => text(row, 'nodeId') === text(rule, 'calculationId'));
    if (calc === undefined || text(calc, 'parentId') !== '') throw new NotRepresentable('附加费算法（几步连着算的）');
    const method = text(calc, 'method');
    const kind: FeeKind | undefined = (
      { FIXED_AMOUNT: 'CONDITIONAL', PERCENT_OF_BASIS: 'PERCENT', TABLE_LOOKUP: 'TABLE_ZONE', TABLE_LOOKUP_BY_REMOTE_TIER: 'TABLE_REMOTE' } as Record<
        string,
        FeeKind
      >
    )[method];
    if (kind === undefined) throw new NotRepresentable(`附加费算法（${method}）`);

    const fee = blankFee(kind);
    fee.name = text(rule, 'description');
    fee.code = text(rule, 'chargeCode');
    fee.codeEdited = true;
    hints[`fee:${fee.uid}:rule`] = text(rule, 'ruleId');
    hints[`fee:${fee.uid}:calc`] = text(calc, 'nodeId');
    if (text(rule, 'exclusivity') === 'GROUPED') {
      fee.groupName = text(rule, 'exclusivityGroup');
      fee.priority = text(rule, 'priority');
    }

    // 触发条件：一个判定，或一层「全部 / 任一」套判定。
    const rootId = text(rule, 'conditionId');
    hints[`fee:${fee.uid}:cond`] = rootId;
    const root = conditions.find((row) => text(row, 'nodeId') === rootId);
    if (root === undefined) throw new NotRepresentable('附加费的收费条件（没有找到）');
    const rows: ConditionRow[] = [];
    const predicateRow = (node: Row, hintSlot: (uid: string) => string): ConditionRow => {
      if (text(node, 'kind') !== 'PREDICATE') throw new NotRepresentable('附加费的收费条件（几层套着的）');
      const measure = featureMeasure(text(node, 'source'));
      const row = newCondition({
        source: text(node, 'source'),
        operator: text(node, 'operator'),
        value: measure === 'category' ? text(node, 'category') : text(node, 'threshold'),
        unit: text(node, 'unit'),
      });
      hints[hintSlot(row.uid)] = text(node, 'nodeId');
      return row;
    };
    if (text(root, 'kind') === 'PREDICATE') {
      rows.push(predicateRow(root, () => `fee:${fee.uid}:cond`));
    } else {
      fee.combine = text(root, 'kind') as 'ALL_OF' | 'ANY_OF';
      conditions
        .filter((row) => text(row, 'parentId') === rootId)
        .forEach((child, index) => {
          rows.push(
            predicateRow(child, (uid) => (kind === 'TABLE_REMOTE' ? `fee:${fee.uid}:cond:tier-${index}` : `fee:${fee.uid}:cond:${uid}`)),
          );
        });
    }
    if (kind !== 'TABLE_REMOTE') fee.conditions = rows;

    switch (kind) {
      case 'CONDITIONAL':
        fee.amount = text(calc, 'amount');
        break;
      case 'PERCENT': {
        const depId = text(calc, 'basisDependencyId');
        hints[`fee:${fee.uid}:dep`] = depId;
        const dependency = dependencies.find((row) => text(row, 'dependencyId') === depId);
        if (dependency === undefined) throw new NotRepresentable('百分比费用的基数（没有找到）');
        if (text(dependency, 'composition') === 'ALL_CHARGES' && text(dependency, 'excludes') === '') fee.basis = 'ALL';
        else if (text(dependency, 'composition') === 'LISTED_CHARGES' && text(dependency, 'includes') === state.basics.baseChargeCode && text(dependency, 'excludes') === '') {
          fee.basis = 'BASE';
        } else throw new NotRepresentable('百分比费用的基数（只填得了「基础运费」或「其他全部费用」）');
        if (text(calc, 'seriesKind') !== '') {
          // 百分比按序列取值时，表单只认得燃油费率。汇率等别的种类没有编辑器，这里不能收成燃油再交回去。
          if (text(calc, 'seriesKind') !== 'FUEL_RATE') throw new NotRepresentable('参考费率（不是一条燃油费率的）');
          fee.percentMode = 'SERIES';
          fee.seriesFactor = text(calc, 'seriesFactor');
        } else {
          fee.percentMode = 'FIXED';
          fee.percentage = text(calc, 'percentage');
        }
        break;
      }
      case 'TABLE_ZONE':
      case 'TABLE_REMOTE': {
        const tableId = text(calc, 'tableId');
        hints[`fee:${fee.uid}:table`] = tableId;
        const itemHeader = tables.find((row) => text(row, 'tableId') === tableId);
        if (itemHeader === undefined || text(itemHeader, 'family') !== 'WEIGHT_ZONE') throw new NotRepresentable('附加费价表（不是按分区或档位加重量段的）');
        hints[`fee:${fee.uid}:tableVersion`] = text(itemHeader, 'tableVersion');
        fee.tableRows = sheet(sheetNames.ratesWeightZone)
          .filter((row) => text(row, 'tableId') === tableId)
          .map((row) => rateRowOf(row, hints, (uid) => `fee:${fee.uid}:rate:${uid}`));
        if (kind === 'TABLE_REMOTE') {
          const tiers = [...new Set(fee.tableRows.map((row) => row.cells.zone))];
          const triggered = rows.map((row) => row.value);
          if (tiers.join('|') !== triggered.join('|') || rows.some((row) => row.source !== 'ADDRESS_TYPE' || row.operator !== 'EQ')) {
            throw new NotRepresentable('偏远附加费（收费条件和价表里的档位不一致）');
          }
        }
        break;
      }
      default:
        break;
    }
    state.fees.push(fee);
  }
  // 绑定若在这里丢掉，交回去的卡少了序列：结算币种与价卡币种不同会改答汇率未解出，缺读数时也不再待判断。
  // 表单带得走的是：至多一条汇率序列（参考数据那一步的「汇率序列」），加上「没有燃油绑定」或「恰好一条燃油费率，且只有一个百分比费用按序列在读它」。
  const exchangeBindings = seriesBindings.filter((row) => text(row, 'kind') === 'EXCHANGE_RATE');
  if (exchangeBindings.length > 1) throw new NotRepresentable('汇率（绑了不止一条）');
  state.refs.exchangeRateSeries = exchangeBindings[0] === undefined ? '' : text(exchangeBindings[0], 'seriesId');
  requireCarryableSeries(
    seriesBindings.filter((row) => text(row, 'kind') !== 'EXCHANGE_RATE'),
    state.fees,
    text,
  );
  return state;
}

function requireCarryableSeries(rows: readonly Row[], fees: readonly FeeItemState[], text: (row: Row, key: string) => string) {
  const seriesFees = fees.filter((fee) => fee.kind === 'PERCENT' && fee.percentMode === 'SERIES');
  if (rows.length === 0) {
    if (seriesFees.length > 0) throw new NotRepresentable('参考费率（不是一条燃油费率的）');
    return;
  }
  const [only] = rows;
  const [seriesFee] = seriesFees;
  if (rows.length !== 1 || only === undefined || text(only, 'kind') !== 'FUEL_RATE' || seriesFees.length !== 1 || seriesFee === undefined) {
    throw new NotRepresentable('参考费率（不是一条燃油费率的）');
  }
  seriesFee.seriesId = text(only, 'seriesId');
}

function blankFee(kind: FeeKind): FeeItemState {
  return {
    uid: nextUid('f'),
    kind,
    name: '',
    code: '',
    codeEdited: false,
    amount: '',
    percentMode: 'SERIES',
    seriesId: '',
    seriesFactor: '1',
    percentage: '',
    basis: 'BASE',
    tableRows: [],
    combine: 'ALL_OF',
    conditions: [],
    groupName: '',
    priority: '',
  };
}

function rateRowOf(row: Row, hints: Record<string, string>, slotOf: (uid: string) => string): RateRow {
  const cells: Record<string, string> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === 'tableId' || key === 'entryId' || value === null || value === '') continue;
    cells[key] = String(value);
  }
  const made = newRateRow(cells);
  hints[slotOf(made.uid)] = String(row.entryId);
  return made;
}
