// 「这一批由谁报关」与它的报关费（主责上下文 customs-compliance「报关费」）。
//
// 由谁报关是人说的事实：本公司自己报，或交给哪一份供应商协议的报关行。海关全部放行之后系统照那份协议算出报关费；没说、协议没写、
// 放行时协议没有在用的版本，都算不出来，那一格照实说卡在哪里。纯函数，node:test 直接跑；引别的目录只引零依赖的纯 .ts。

import type { GuidedSelectOption } from '../../components/guided-form/guided-forms';
import { hashWithQueryValue } from '../../templates/address-query';
import { customsChargeReason, quantityFormLabels } from '../party/charge-conditions';
import type { SupplierAgreementRecord } from '../party/api';
import type { CustomsCaseBody, DeclarationUnitBody } from './api';

export const declarationHandlingPath = '/customs-declaration-handlings';

export const OWN = 'OWN';
export const ENTRUSTED = 'ENTRUSTED';

/** 协议算不出报关费时的两条出路；协议的新版本管不到已经放行的那一刻，所以这一批与以后的分开说。 */
const agreementGapNext = '还没放行的批次：给协议签一版写明报关怎么收费。已经放行的：收到账单后照它登一笔报关费。';

/** 表单上那一格的值：`OWN`，或 `ENTRUSTED/<协议>`；空串是没写。协议标识里可以有斜杠，所以只认第一段。 */
export type HandlingChoice = string;

const entrustedPrefix = `${ENTRUSTED}/`;

export function handlingChoiceOf(handling: DeclarationUnitBody['handling']): HandlingChoice {
  if (handling === undefined) return '';
  return handling.handling === ENTRUSTED ? `${entrustedPrefix}${handling.agreement ?? ''}` : OWN;
}

export interface DeclarationHandlingPayload {
  unitId: string;
  handling: string;
  agreement?: string;
  reason?: string;
}

/** 没选就没有载荷。 */
export function handlingPayloadOf(unitId: string, choice: HandlingChoice, reason = ''): DeclarationHandlingPayload | null {
  const why = reason.trim() === '' ? {} : { reason: reason.trim() };
  if (choice === OWN) return { unitId, handling: OWN, ...why };
  if (!choice.startsWith(entrustedPrefix) || choice.length === entrustedPrefix.length) return null;
  return { unitId, handling: ENTRUSTED, agreement: choice.slice(entrustedPrefix.length), ...why };
}

/** 一份协议能不能拿来算报关费，说给选的人听。 */
export interface BrokerAgreementChoice {
  agreement: string;
  supplier: string;
  /** 供应商在往来单位里的编码。 */
  supplierId: string;
  /** 报关怎么收费；协议没写、没有在用的版本都照实说。 */
  customs: string;
  /** 写了报关收费、此刻有在用的版本：排在前面。 */
  ready: boolean;
}

/**
 * 供应商协议册 → 一份协议一项。取此刻在用的那一版说报关怎么收费；同时有几版在用的取后登的。没写报关怎么收费的也列：由谁报关是
 * 事实，不因为协议没写全就选不上，选了之后那一格会说还缺什么。
 */
export function brokerAgreementChoices(
  agreements: readonly SupplierAgreementRecord[],
  supplierName: (id: string) => string,
): BrokerAgreementChoice[] {
  const byObject = new Map<string, SupplierAgreementRecord[]>();
  for (const agreement of agreements) {
    if (agreement.supplier === undefined) continue;
    byObject.set(agreement.objectId, [...(byObject.get(agreement.objectId) ?? []), agreement]);
  }
  const choices = [...byObject].map(([agreement, versions]): BrokerAgreementChoice => {
    const inForce = versions
      .filter((version) => version.status === 'EFFECTIVE')
      .sort((left, right) => Date.parse(right.publishedAt) - Date.parse(left.publishedAt));
    const supplierId = (inForce[0] ?? versions[0]).supplier as string;
    const named = { agreement, supplier: supplierName(supplierId), supplierId };
    if (inForce.length === 0) return { ...named, customs: '没有在用的版本', ready: false };
    const condition = (inForce[0].chargeConditions ?? []).find((candidate) => candidate.reason === customsChargeReason);
    if (condition === undefined) return { ...named, customs: '协议没写报关怎么收费', ready: false };
    return {
      ...named,
      customs: condition.charged ? (quantityFormLabels[condition.quantityForm ?? ''] ?? condition.quantityForm ?? '') : '写明报关不收费',
      ready: true,
    };
  });
  return choices.sort(
    (left, right) =>
      Number(right.ready) - Number(left.ready) ||
      left.supplier.localeCompare(right.supplier, 'zh-Hans-CN') ||
      left.agreement.localeCompare(right.agreement),
  );
}

/** 「由谁报关」那一格的选项：本公司自己报在前，其后一份协议一项。 */
export function handlingOptions(choices: readonly BrokerAgreementChoice[]): GuidedSelectOption[] {
  return [
    { value: OWN, label: '本公司自己报（没有报关费）' },
    ...choices.map((choice) => ({
      value: `${entrustedPrefix}${choice.agreement}`,
      label: `${choice.supplier} · ${choice.agreement} · ${choice.customs}`,
    })),
  ];
}

/**
 * 选中的这一份照实说会怎样：报关怎么收费；协议没写、没有在用版本的，说写了之后仍算不出来与两条出路。没选、选了自己报、读不到册
 * 时不说。
 */
export function chosenAgreementNote(
  choice: HandlingChoice,
  choices: readonly BrokerAgreementChoice[] | null,
): { text: string; tone: 'muted' | 'warning' } | null {
  const chosen = choices?.find((candidate) => choice === `${entrustedPrefix}${candidate.agreement}`);
  if (chosen === undefined) return null;
  if (chosen.ready) return { text: `报关：${chosen.customs}`, tone: 'muted' };
  return { text: `${chosen.customs}，写下之后报关费仍算不出来。${agreementGapNext}`, tone: 'warning' };
}

/** 写过的那一句：谁报、凭哪份协议。读不到协议册时只显协议标识。 */
export function handlingText(handling: DeclarationUnitBody['handling'], choices: readonly BrokerAgreementChoice[] | null): string {
  if (handling === undefined) return '还没写';
  if (handling.handling === OWN) return '本公司自己报';
  const supplier = choices?.find((choice) => choice.agreement === handling.agreement)?.supplier;
  return supplier ? `${supplier}（${handling.agreement}）` : (handling.agreement ?? '');
}

export interface CustomsChargeNote {
  text: string;
  tone: 'good' | 'muted' | 'warning';
  /** 下一步怎么办；没有要办的缺席。 */
  next?: string;
  /** 改好协议之后可以就地重算。 */
  recompute?: true;
  /** 这一批的报关费可以照账单人工登一笔。 */
  manual?: true;
}

/** 系统没算出报关费的那一批，有人照账单登过的那一笔，写成一格：「已人工登记 800.00 CNY」。 */
export function manualCustomsFeeNote(amount: string): CustomsChargeNote {
  return { text: `已人工登记 ${amount}`, tone: 'good' };
}

/** 报关费此刻的说法：有没有、没有是因为哪一格、下一步去哪里。 */
export function customsChargeNote(unit: Pick<DeclarationUnitBody, 'handling' | 'charge'>): CustomsChargeNote {
  const charge = unit.charge;
  if (charge === undefined) return { text: unit.handling === undefined ? '先写由谁报关' : '等海关全部放行', tone: 'muted' };
  switch (charge.standing) {
    case 'HANDLER_NOT_STATED':
      return charge.released
        ? { text: '已放行，没写由谁报关，报关费算不出来', tone: 'warning' }
        : { text: '先写由谁报关', tone: 'muted' };
    case 'OWN_HANDLED':
      return { text: '没有报关费', tone: 'muted' };
    case 'AWAITING_RELEASE':
      return { text: '等海关全部放行', tone: 'muted' };
    case 'NOT_CHARGED':
      return { text: '协议写明报关不收费', tone: 'muted' };
    case 'CHARGE_FORMED':
      return { text: '已照协议计报关费', tone: 'good' };
    case 'CHARGE_NOT_DECLARED':
      return { text: '协议没写报关怎么收费', tone: 'warning', next: agreementGapNext, recompute: true, manual: true };
    case 'AGREEMENT_NOT_IN_FORCE':
      return { text: '放行时这份协议没有在用的版本', tone: 'warning', next: agreementGapNext, recompute: true, manual: true };
    case 'AGREEMENT_CONFLICTING':
      return {
        text: '放行时这份协议有几版同时在用，定不了按哪一版算',
        tone: 'warning',
        next: '先停掉多余的一版再重新算；或收到账单后照它登一笔报关费。',
        recompute: true,
        manual: true,
      };
    default:
      return { text: charge.standing, tone: 'warning' };
  }
}

/** 同一辖区、方向、监管程序的批次多半由同一家报，拿这三样认。 */
interface CustomsRoute {
  jurisdiction: string;
  direction: string;
  procedure: string;
}

function sameRoute(left: CustomsRoute, right: CustomsRoute): boolean {
  return left.jurisdiction === right.jurisdiction && left.direction === right.direction && left.procedure === right.procedure;
}

function routeOf(record: CustomsCaseBody, unit?: DeclarationUnitBody): CustomsRoute {
  return { jurisdiction: record.jurisdiction, direction: record.direction, procedure: unit?.procedure ?? record.procedure };
}

/** 同一条线上最近一次写的是谁报；手上这几张清关单里没写过就不猜。 */
export function lastHandlingChoice(cases: readonly CustomsCaseBody[], record: CustomsCaseBody, unit?: DeclarationUnitBody): HandlingChoice {
  const route = routeOf(record, unit);
  let latest: NonNullable<DeclarationUnitBody['handling']> | undefined;
  for (const other of cases) {
    for (const candidate of other.units) {
      if (candidate.handling === undefined || !sameRoute(routeOf(other, candidate), route)) continue;
      if (latest === undefined || Date.parse(candidate.handling.statedAt) > Date.parse(latest.statedAt)) latest = candidate.handling;
    }
  }
  return handlingChoiceOf(latest);
}

/** 同一条线上、还没写由谁报关的另外几批：写一批时可以一起写。 */
export function unstatedUnitsAlike(cases: readonly CustomsCaseBody[], record: CustomsCaseBody, unit: DeclarationUnitBody): string[] {
  const route = routeOf(record, unit);
  return cases.flatMap((other) =>
    other.units
      .filter((candidate) => candidate.unit !== unit.unit && candidate.handling === undefined && sameRoute(routeOf(other, candidate), route))
      .map((candidate) => candidate.unit),
  );
}

export interface DeclarationHandlingResponseBody {
  outcome: string;
  charge?: { standing: string; agreement?: string; judgedAt: string };
  cause?: string;
  field?: string;
}

/** 写下了，或本来就是这样。 */
export function handlingLanded(body: DeclarationHandlingResponseBody): boolean {
  return body.outcome === 'HANDLING_STATED' || body.outcome === 'HANDLING_UNCHANGED';
}

/** 没写成时说的那一句。 */
export function handlingRefusalText(body: DeclarationHandlingResponseBody): string {
  if (body.outcome === 'HANDLING_UNDECIDED') return '此刻读写不了报关批次，没有记下，请稍后再试。';
  return body.cause ?? '没有记下，请核对后再试。';
}

/** 「照账单登一笔报关费」的去处：供应商账单与应付的人工登记签，带着这一批打开表单。 */
export function manualCustomsFeeHash(unit: string): string {
  return hashWithQueryValue(hashWithQueryValue('#/supplier-bills', 'tab', 'manual-costs'), 'declaration', unit);
}
