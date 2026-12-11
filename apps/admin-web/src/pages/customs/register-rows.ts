// 凭证 / 税费付款事项 / 税费付款核对 / 两条门禁规则各册读签的行判读。抽成纯函数是为了让「哪一格不得被译顺」能在 run-tests 里钉住：
// 页面组件只管取数与呈现，判读全在这里。状态码的中文经 vocabulary/status.ts 的 labelFor 取。

import type {
  ClosureObligationItemRecord,
  CredentialRecord,
  DutyCollaborationRecord,
  DutyPaymentGateRuleRecord,
  DutyVerificationRecord,
  GateRuleKeyRecord,
  WeightDiscrepancyGateRuleRecord,
} from './api';
import { formatInstant, formatRange } from '../catalogue-view';
import { labelFor } from '../../vocabulary/status';

export interface RegisterRow {
  key: string;
  values: Readonly<Record<string, string>>;
}

/**
 * 次数额度一格的说法。缺席是「来源未提供」；0 在领域就约定为未提供，传输层从不送它——一次不合契约把 0 送过来，这里同样
 * 答未提供，不显成「0 次」：那是页面凭空造出的「额度已用尽」，而余额根本不是本册登记内容。
 */
export function credentialUsesLabel(uses?: number): string {
  if (uses === undefined || uses === 0) return '来源未提供';
  return `${uses} 次`;
}

/**
 * 登记人一格。缺席是那一路不记登记人（接口或受控 CLI 送入，ADR-0236 决定三），照实说「未记」并点出缘由，不显成空白
 * ——空白读起来像渲染丢了东西，也不显成「无」——那会被读成没有人登记过。
 */
export function credentialRegistrantLabel(evidence?: string): string {
  return evidence ? evidence : '未记(非手工登记)';
}

// 有效期两端合成一段区间、登记时间另列：三个时刻是三件事，混进一列读者就分不出「何时登进来」与「何时有效」。
export function credentialRows(records: CredentialRecord[]): RegisterRow[] {
  return records.map((record) => ({
    // 行键循库主键 (tenant, credential_id)：一身份一版。
    key: `credential:${record.credential}`,
    values: {
      credential: record.credential,
      issuer: record.issuer,
      holder: record.holder,
      procedure: record.procedure,
      validity: formatRange(record.validFrom, record.validTo),
      uses: credentialUsesLabel(record.uses),
      registeredAt: formatInstant(record.registeredAt),
      registeredBy: credentialRegistrantLabel(record.operationEvidence),
    },
  }));
}

// 义务依据一列按格取字段：核定税费格显税费引用，明确无需付款格显无需付款依据。**不借字段**——本格缺了就显缺席，
// 不拿另一格的顶上：两格同在或同缺都立不起领域对象，真到了这里就是一行不合契约的响应，让它露出来。
function collaborationBasis(record: DutyCollaborationRecord): string {
  if (record.kind === 'ASSESSED_DUTY') return record.duty ?? '—';
  if (record.kind === 'EXPLICITLY_NOT_REQUIRED') return record.noPayBasis ?? '—';
  return record.duty ?? record.noPayBasis ?? '—';
}

export function collaborationRows(records: DutyCollaborationRecord[]): RegisterRow[] {
  return records.map((record) => ({
    // 行键循库主键 (tenant, scope_ref, duty_ref)：无需付款格的税费引用在键上是空串。
    key: `collaboration:${record.scope}:${record.duty ?? ''}`,
    values: {
      scope: record.scope,
      kindCode: record.kind,
      kind: labelFor(record.kind),
      basis: collaborationBasis(record),
      obligor: record.obligor,
      requirement: record.requirement,
      target: record.target,
      formedAt: formatInstant(record.formedAt),
    },
  }));
}

// 三轴三列各译各的词，行上没有任何合成列（ADR-0137 决定三）：在这里折一次，页面就成了第二处判断权威，而放行检查那一道
// 怎么读三态是按监管程序登记进来的规则。labelFor 对集外取值原样回显，坏数据露出来而不是被译顺。
export function verificationRows(records: DutyVerificationRecord[]): RegisterRow[] {
  return records.map((record) => ({
    // 行键循库主键 (tenant, duty_ref, funds_ref, scope_ref, version_digest)：同三维键的多版本各自成行，不折「当前版」。
    key: `verification:${record.duty}:${record.funds}:${record.scope}:${record.version}`,
    values: {
      duty: record.duty,
      funds: record.funds,
      fundsVersion: record.fundsVersion,
      scope: record.scope,
      procedure: record.procedure,
      version: record.version,
      coverageCode: record.coverage,
      deltaCode: record.delta,
      validityCode: record.validity,
      coverage: labelFor(record.coverage, 'duty-coverage'),
      delta: labelFor(record.delta),
      validity: labelFor(record.validity),
      basis: record.basis,
      verifiedAt: formatInstant(record.verifiedAt),
    },
  }));
}

/**
 * 关闭核对的一项义务按适用起点分版本，后登的一版从它的起点起顶替前一版。列表上逐版都列，起点不是该项最晚的那几版标为
 * 已被顶替；数「未解决」只数各项最晚的那一版，否则一项已了结的义务会因为它的旧版还被算成没解决。
 */
export function supersededObligationVersions(items: readonly ClosureObligationItemRecord[]): Set<ClosureObligationItemRecord> {
  const latest = new Map<string, ClosureObligationItemRecord>();
  for (const item of items) {
    const seen = latest.get(item.obligation);
    if (!seen || Date.parse(item.appliesFrom) > Date.parse(seen.appliesFrom)) latest.set(item.obligation, item);
  }
  return new Set(items.filter((item) => latest.get(item.obligation) !== item));
}

// —— 两条门禁规则：每把键（申报范围、检查哪一步、监管程序）一条，登过不改，所以没有版本列。登记人由页面按操作者姓名表示成人名，
// 这里只留原引用；没记的行留空串，页面写「未记录」。

function gateRuleKeyValues(record: GateRuleKeyRecord): Record<string, string> {
  return {
    scope: record.scope === '*' ? '全部报关批次' : record.scope,
    action: labelFor(record.action),
    actionCode: record.action,
    boundary: record.boundary,
    registeredAt: formatInstant(record.registeredAt),
    registeredBy: record.registeredBy ?? '',
  };
}

/** 一个接受集合的说法：各取值的中文词，覆盖那一轴的 PARTIAL 取 duty-coverage 那一册的「部分覆盖」。 */
function acceptedWords(values: readonly string[], scope?: string): string {
  return values.map((value) => labelFor(value, scope)).join('、');
}

export function dutyPaymentGateRuleRows(records: DutyPaymentGateRuleRecord[]): RegisterRow[] {
  return records.map((record) => ({
    // 行键循库主键 (tenant, scope_ref, action, boundary_ref)。
    key: `duty-rule:${record.scope}:${record.action}:${record.boundary}`,
    values: {
      ...gateRuleKeyValues(record),
      rule: record.notAPrecondition ? '税费付款不是这一步的前提' : '要看税费付款核对的结果',
      coverage: record.notAPrecondition ? '—' : acceptedWords(record.acceptCoverage, 'duty-coverage'),
      delta: record.notAPrecondition ? '—' : acceptedWords(record.acceptDelta),
      validity: record.notAPrecondition ? '—' : acceptedWords(record.acceptValidity),
    },
  }));
}

export function weightDiscrepancyGateRuleRows(records: WeightDiscrepancyGateRuleRecord[]): RegisterRow[] {
  return records.map((record) => ({
    key: `weight-rule:${record.scope}:${record.action}:${record.boundary}`,
    values: {
      ...gateRuleKeyValues(record),
      // 容差缺了就显缺席，不补零：零容差是租户要明说的取值，不是缺省。
      rule: record.notAPrecondition ? '不比毛重' : `实测与申报毛重之差不超过 ${record.maxDelta ?? '—'} ${record.unit ?? ''}`.trimEnd(),
    },
  }));
}
