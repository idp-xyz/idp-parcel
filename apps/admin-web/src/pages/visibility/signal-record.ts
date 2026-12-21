import { labelFor } from '../../vocabulary/status';
import { operatorLabel, type OperatorNames } from '../operator-access/operator-names';
import type { TriageRuleCatalogueRecord } from './catalogue-api';
import type { ExceptionSignalRecordDraft, ExceptionSignalRecordResponseBody, SignalFactBasisRecord } from './case-api';

// 手工登记异常的纯逻辑：可选的（类型、可信度）从哪来、载荷怎么拼、答复怎么说。node:test 直接钉。
//
// 派送失败、海关扣货、客户投诉破损这类事，今天没有来源自动形成信号，操作员照一份原件登进来，与自动形成的信号走同一个分诊。
// 能选的只有租户在「追踪规则」里登过分诊规则的那几对：选项旁边写着它会怎么分诊，登的人事先就知道会不会立案。规则里没有的
// 类型不在这里凭空造——先去登分诊规则。

export interface SignalRecordChoice {
  id: string;
  signalKind: string;
  confidence: string;
  outcome: string;
  label: string;
}

/** 此刻生效的那一版（起点不晚于此刻、终点晚于此刻或没有终点）里的各对；几版同时生效时取起点最晚的那一版。 */
export function signalRecordChoicesOf(catalogues: readonly TriageRuleCatalogueRecord[], now: Date): SignalRecordChoice[] {
  const at = now.getTime();
  const inForce = catalogues
    .filter((catalogue) => Date.parse(catalogue.effectiveFrom) <= at && (!catalogue.effectiveTo || Date.parse(catalogue.effectiveTo) > at))
    .sort((left, right) => Date.parse(right.effectiveFrom) - Date.parse(left.effectiveFrom))[0];
  if (!inForce) return [];
  return inForce.entries.map((entry) => ({
    id: `${entry.signalKind}|${entry.confidence}`,
    signalKind: entry.signalKind,
    confidence: entry.confidence,
    outcome: entry.outcome,
    label: `${labelFor(entry.signalKind, 'exception-signal')} · ${labelFor(entry.confidence, 'signal-confidence')}（按规则：${labelFor(entry.outcome)}）`,
  }));
}

export interface SignalRecordForm {
  parcel: string;
  choice?: SignalRecordChoice;
  original: string;
  account: string;
}

/** 缺哪一格就说哪一格；都齐了答 undefined。 */
export function signalRecordBlockedReason(form: SignalRecordForm): string | undefined {
  if (form.parcel.trim() === '') return '先填包裹号。';
  if (!form.choice) return '先选异常类型。';
  if (form.original.trim() === '') return '先填所凭原件的编号（承运商通知、客户工单、海关通知）。';
  if (form.account.trim() === '') return '先写明经过。';
  return undefined;
}

export function signalRecordDraftOf(parcelId: string, form: SignalRecordForm & { choice: SignalRecordChoice }): ExceptionSignalRecordDraft {
  return {
    parcel: parcelId,
    signalKind: form.choice.signalKind,
    confidence: form.choice.confidence,
    original: form.original.trim(),
    account: form.account.trim(),
  };
}

/** 业务答复的中文：立了案说案件号，进人工复核说去哪看，同一份原件再登说只记了一次。 */
export function signalRecordOutcomeText(body: ExceptionSignalRecordResponseBody): string {
  switch (body.outcome) {
    case 'SIGNAL_RECORDED': {
      const triage = body.triage ? labelFor(body.triage) : '';
      if (body.caseId) {
        return `已登记，并按规则${triage}${body.caseNumber ? `：案件号 ${body.caseNumber}` : ''}。到「异常案件」接单处理。`;
      }
      return `已登记，分诊结论：${triage || '还没有'}。信号在下面的列表里。`;
    }
    case 'HIT_RECORDED':
      return `这件包裹凭同一份原件登过的这类异常还开着，这次只记一次发生${body.hits ? `（共 ${body.hits} 次）` : ''}，没有另立。`;
    case 'PARCEL_NOT_TRACKED':
      return '系统里没有这件包裹的追踪记录，认不出它；请核对包裹号。什么也没有记。';
    case 'NOT_ACCEPTED':
      return '没有受理：经过没写，或原件编号为空。';
    case 'CASE_NUMBERING_RULE_COLLISION':
      return '要立案，但案件单据号撞号了，这次没立；请到「设置 · 编号规则 · 单据编号」换号码格式，系统会自动补立。';
    default:
      return '登记异常已处理，结果见技术详情。';
  }
}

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
