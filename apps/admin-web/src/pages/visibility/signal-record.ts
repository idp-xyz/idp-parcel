import { labelFor } from '../../vocabulary/status';
import { operatorLabel, type OperatorNames } from '../operator-access/operator-names';
import type { TriageRuleCatalogueRecord, TriageRuleEntryRecord } from './catalogue-api';
import type { SignalFactBasisRecord } from './case-api';

// 手工登记异常时可选的（类型、可信度）从哪来，登过的依据怎么摆。node:test 直接钉。
//
// 派送失败、海关扣货、客户投诉破损这类事，今天没有来源自动形成信号，操作员照一份原件登进来，与自动形成的信号走同一个分诊。
// 能选的只有租户在「追踪规则」里登过分诊规则的那几对：选项旁边写着它会怎么分诊，登的人事先就知道会不会立案。规则里没有的
// 类型不在这里凭空造——先去登分诊规则。

export interface SignalRecordChoice {
  id: string;
  signalKind: string;
  confidence: string;
  outcome: string;
  /** 照规则自动立案的，交给哪个责任组。 */
  team?: string;
  label: string;
}

/** 此刻生效的那一版（起点不晚于此刻、终点晚于此刻或没有终点）里的各条；几版同时生效时取起点最晚的那一版。 */
export function triageEntriesInForce(catalogues: readonly TriageRuleCatalogueRecord[], now: Date): readonly TriageRuleEntryRecord[] {
  const at = now.getTime();
  return (
    catalogues
      .filter((catalogue) => Date.parse(catalogue.effectiveFrom) <= at && (!catalogue.effectiveTo || Date.parse(catalogue.effectiveTo) > at))
      .sort((left, right) => Date.parse(right.effectiveFrom) - Date.parse(left.effectiveFrom))[0]?.entries ?? []
  );
}
export const signalRecordChoicesOf = (catalogues: readonly TriageRuleCatalogueRecord[], now: Date): SignalRecordChoice[] =>
  triageEntriesInForce(catalogues, now).map(({ signalKind, confidence, outcome, team }) => ({
    id: `${signalKind}|${confidence}`,
    signalKind,
    confidence,
    outcome,
    team,
    label: `${labelFor(signalKind, 'exception-signal')} · ${labelFor(confidence, 'signal-confidence')}`,
  }));

/**
 * 人工登记的那条依据摆成右栏的几格：复核的人要看的就是谁登的、凭哪份原件、经过怎样，不该埋在技术详情里。依据里的版本一格
 * 存的是登记人，判断一格存的是经过。别的来源的依据照旧只进技术详情。
 */
export function operatorRecordFactsOf(basis: readonly SignalFactBasisRecord[], names: OperatorNames): { label: string; value: string }[] {
  return basis
    .filter((entry) => entry.source === 'OPERATOR_RECORD')
    .flatMap((entry) => [
      { label: '登记人', value: operatorLabel(entry.version, names) ?? entry.version },
      { label: '所凭原件', value: entry.fact },
      { label: '经过', value: entry.judgement ?? '' },
    ]);
}
