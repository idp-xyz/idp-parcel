// 关务记录四口的行判读（清关单 / 报关批次 / 申报资料 / 申报记录 / 海关结果 / 放行记录）。抽成纯函数，让「哪一格不得被译顺」能
// 在 node:test 里钉住：技术回执、海关接收、海关受理、放行是分层保存的外部结果，申报记录逐层各占一列，不由别的层推出来。
//
// 清关单列表上的「最新进展」是例外：它取这张清关单下已有事实里最靠后的那一层（有放行就说已放行，只有发送就说已发送），
// 是给运营一眼看到「走到哪了」的进度词，不是把各层合并成一个状态机——各层事实仍在申报记录与海关结果两签逐层可查。

import type {
  AdmissionJudgementBody,
  CustomsCaseBody,
  ExternalManifestReferenceBody,
  ExternalResultBody,
  SubmissionAttemptBody,
  MemberMeasurementNowBody,
  MemberMeasuredWeightBody,
  SubmissionVersionBody,
} from './api';
import { formatInstant } from '../catalogue-view';
import { noOperatorNames, type OperatorNames } from '../operator-access/operator-names';
import { closureLine } from './admission-closure';
import { labelFor } from '../../vocabulary/status';
import { documentNumberAbsenceNote, documentTypeWords } from '../../vocabulary/document-numbering';
import { handlingChoiceOf, lastHandlingChoice } from './declaration-handling';
import type { RegisterRow } from './register-rows';
import { shortenEmbeddedPrincipalRefs } from '../../components/principal-ref';
import { entrySourceLine, entrySourceWord, manualTrace } from '../../vocabulary/provenance';

const dash = '—';

/** 几个包裹号一格：一票一行，多票时逐个列出。 */
function parcelList(parcels: string[]): string {
  return parcels.join('\n') || dash;
}

/** 一张清关单下的申报记录与海关结果：按报关批次归属，结果再按归属的申报版本或范围归属。 */
function caseFacts(record: CustomsCaseBody, submissions: SubmissionVersionBody[], results: ExternalResultBody[]) {
  const units = new Set(record.units.map((unit) => unit.unit));
  const mine = submissions.filter((version) => units.has(version.unit));
  const versions = new Set(mine.map((version) => version.version));
  const myResults = results.filter(
    (result) => (result.submissionVersion && versions.has(result.submissionVersion)) || (result.scope && units.has(result.scope)),
  );
  return { mine, myResults };
}

/**
 * 清关单的最新进展码（词与色调在 vocabulary/status.ts）：已关案 > 放行结果 > 海关处置 > 海关受理 > 海关接收 > 发送失败 >
 * 已发送 > 待发送 > 待申报。取的是已有事实里最靠后的一层。
 */
export function caseProgress(record: CustomsCaseBody, submissions: SubmissionVersionBody[], results: ExternalResultBody[]): string {
  if (record.closure) return 'CUSTOMS_CASE_CLOSED';
  const { mine, myResults } = caseFacts(record, submissions, results);
  const release = myResults.find((result) => result.release);
  if (release?.release) return release.release.kind === 'FULL' ? 'CUSTOMS_RELEASED' : release.release.kind;
  for (const layer of ['DISPOSITION_DECISION', 'BUSINESS_ACCEPTANCE', 'REGULATORY_RECEIPT']) {
    if (myResults.some((result) => result.layer === layer)) return layer;
  }
  const attempts = mine.flatMap((version) => version.attempts);
  if (attempts.some((attempt) => attempt.sendFact?.outcome === 'FAILED' || attempt.result === 'FAILED')) return 'DECLARATION_SEND_FAILED';
  if (attempts.some((attempt) => attempt.sendFact)) return 'DECLARATION_SENT';
  if (attempts.length > 0 || mine.length > 0) return 'DECLARATION_PENDING_SEND';
  return 'CUSTOMS_PENDING_DECLARATION';
}

/** 清关单上最后一次有事实落下的时刻：建案、批次形成、申报固定、发送、海关结果、关案里最晚的那个。 */
export function caseUpdatedAt(record: CustomsCaseBody, submissions: SubmissionVersionBody[], results: ExternalResultBody[]): string {
  const { mine, myResults } = caseFacts(record, submissions, results);
  const instants = [
    record.establishedAt,
    ...record.units.map((unit) => unit.formedAt),
    ...mine.map((version) => version.fixedAt),
    ...mine.flatMap((version) => version.attempts.map((attempt) => attempt.sendFact?.sentAt ?? attempt.sentAt ?? '')),
    ...myResults.map((result) => result.recordedAt),
    record.closure?.closedAt ?? '',
  ].filter(Boolean);
  const sorted = instants.sort();
  return sorted[sorted.length - 1] ?? record.establishedAt;
}

/**
 * 清关单在页面上的号（ADR-0355 决定十一）：有单据号显单据号；没有就照旧显案件标识——上线前开立的、开立时单据编号时区
 * 未配置的清关单都没有号，事后也不补，案件标识是它唯一能被找到的号。
 */
export function caseNumberOf(record: Pick<CustomsCaseBody, 'case' | 'documentNumber'>): string {
  return record.documentNumber ?? record.case;
}

/**
 * 没有单据号时技术详情里那一句，按清关单上记下的情形说，不一律写成「上线前开立」；有号时为空串（技术详情不列这一行）。
 * 读口两格都没带只会是升级之前的服务端，那时的清关单都是上线前开立的。
 */
export function caseNumberNote(record: Pick<CustomsCaseBody, 'documentNumber' | 'documentNumberAbsence'>): string {
  if (record.documentNumber) return '';
  return documentNumberAbsenceNote(record.documentNumberAbsence ?? 'ISSUED_BEFORE_NUMBERING');
}

/** 引到清关单处的一格：显的号，与技术详情里关于这个号的那一句（没有可说的为空串）。 */
export interface CaseNumberCell {
  number: string;
  note: string;
}

/**
 * 别的读口（如关闭核对目录）只带案件标识时，按读回来的那几张清关单把它换成清关单号。cases 为 null 是清关单读口没答：
 * 只让号这一格降级——显案件标识并注明读不到，不拖垮引用它的那一签。没读回来的案件照旧显标识，不另作说明。
 */
export function caseNumberReader(cases: CustomsCaseBody[] | null): (caseRef: string) => CaseNumberCell {
  if (cases === null) {
    const unreadable = `${documentTypeWords.CUSTOMS_CASE.numberName}读不到（清关单列表没有答复），暂显内部标识`;
    return (caseRef) => ({ number: caseRef, note: unreadable });
  }
  const byCase = new Map(cases.map((record) => [record.case, record]));
  return (caseRef) => {
    const record = byCase.get(caseRef);
    return record ? { number: caseNumberOf(record), note: caseNumberNote(record) } : { number: caseRef, note: '' };
  };
}

export function caseRows(cases: CustomsCaseBody[], submissions: SubmissionVersionBody[] = [], results: ExternalResultBody[] = []): RegisterRow[] {
  return cases.map((record) => ({
    key: `case:${record.case}`,
    values: {
      number: caseNumberOf(record),
      numberNote: caseNumberNote(record),
      id: record.case,
      parcels: parcelList(record.parcels.map((parcel) => parcel.parcel)),
      customers: record.parcels.map((parcel) => parcel.customer).join('\n') || dash,
      jurisdiction: record.jurisdiction,
      direction: labelFor(record.direction),
      procedure: record.procedure,
      obligation: record.obligation,
      units: record.units.map((unit) => unit.unit).join('\n') || '尚无报关批次',
      progress: caseProgress(record, submissions, results),
      updatedAt: formatInstant(caseUpdatedAt(record, submissions, results)),
      // 缺席就是未关案，如实说；不写「状态未知」。
      closure: record.closure
        ? `已关案：${shortenEmbeddedPrincipalRefs(record.closure.decidedBy)}（${formatInstant(record.closure.closedAt)}），核对 ${record.closure.itemCount} 项` +
          (record.closure.reopenCount > 0 ? `，重开 ${record.closure.reopenCount} 次` : '')
        : '未关案',
      establishedAt: formatInstant(record.establishedAt),
      handlingChoice: lastHandlingChoice(cases, record),
    },
  }));
}

export function unitRows(cases: CustomsCaseBody[]): RegisterRow[] {
  return cases.flatMap((record) =>
    record.units.map((unit) => ({
      key: `unit:${unit.unit}`,
      values: {
        id: unit.unit,
        caseRef: caseNumberOf(record),
        caseId: record.case,
        caseNumberNote: caseNumberNote(record),
        jurisdiction: record.jurisdiction,
        direction: labelFor(record.direction),
        procedure: unit.procedure,
        members: parcelList(unit.members),
        formedAt: formatInstant(unit.formedAt),
        replaces: unit.replacesUnit ?? dash,
        // 写过的带它自己的，没写过的带同一条线上最近写的那一家；申报提交表单照它预填。
        handlingChoice: handlingChoiceOf(unit.handling) || lastHandlingChoice(cases, record, unit),
        handlingReason: unit.handling?.reason ?? '',
        handlingStated: unit.handling ? `${shortenEmbeddedPrincipalRefs(unit.handling.statedBy)} · ${formatInstant(unit.handling.statedAt)}` : '',
        chargeAgreement: unit.charge?.agreement ?? '',
        chargeJudged: unit.charge ? formatInstant(unit.charge.judgedAt) : '',
      },
    })),
  );
}

/** 申报资料一行即一个申报版本固定的那份资料：资料引用、角色快照引用与内容摘要进技术详情。 */
export function snapshotRows(submissions: SubmissionVersionBody[]): RegisterRow[] {
  return submissions.map((version) => ({
    key: `snapshot:${version.version}`,
    values: {
      version: version.version,
      unit: version.unit,
      procedure: version.procedure,
      dossier: version.dossier,
      roles: version.roles,
      digest: version.contentDigest,
      members: parcelList(version.members),
      measured: measuredWeightText(version.memberWeights),
      current: version.isCurrent ? '当前版' : '已被更正取代',
      fixedAt: formatInstant(version.fixedAt),
    },
  }));
}

/** 申报时记下的实测毛重。空数组要说成「没有称到」，不能留白让人以为这一版没带这一格。 */
export function measuredWeightText(weights: MemberMeasuredWeightBody[] | undefined): string {
  if (!weights || weights.length === 0) return '申报时没有实测毛重';
  return weights
    .map((weight) => `${weight.parcel} 实测毛重 ${weight.grossWeight} ${weight.grossWeightUnit}（称重量方 ${weight.measurementSource}）`)
    .join('\n');
}

/** 当前版此刻的对照。非当前版没有这一组，不显示。 */
export function measurementNowText(version: SubmissionVersionBody): string {
  if (!version.isCurrent || !version.measurementsNow || version.measurementsNow.length === 0) return '';
  const fixed = new Set((version.memberWeights ?? []).map((weight) => weight.parcel));
  // 整版都没称过时，上一行已经写了「申报时没有实测毛重」，这一行再起「申报时没有实测」就是同一句。
  const noneFixed = fixed.size === 0;
  return version.measurementsNow.map((row) => measurementNowLine(row, fixed.has(row.parcel), noneFixed)).join('\n');
}

function measurementNowLine(row: MemberMeasurementNowBody, fixedOnVersion: boolean, noneFixed: boolean): string {
  const parcel = row.parcel;
  switch (row.state) {
    case 'SAME':
      return `${parcel} 实测毛重 ${row.grossWeight} ${row.grossWeightUnit}（称重量方 ${row.measurementSource}），与申报时相同`;
    case 'CHANGED': {
      // 成版时这件已经有一条、此刻换了来源，才是复测。成版时没称过、此刻才称出来，说成复测会让人以为申报时那一条被换掉了。
      const reading = `${row.grossWeight} ${row.grossWeightUnit}（称重量方 ${row.measurementSource}）`;
      if (!fixedOnVersion) {
        if (noneFixed) return `${parcel} 现已称出 ${reading}`;
        return `${parcel} 申报时没有实测，现已称出 ${reading}`;
      }
      return `${parcel} 现已复测为 ${reading}，与申报时不同`;
    }
    case 'NONE_NOW':
      return `${parcel} 申报时的实测已作废`;
    case 'UNDETERMINED':
      return `${parcel} 现有多条实测，定不下用哪一条`;
    case 'UNAVAILABLE':
      return `${parcel} 此刻的实测读不到`;
    default:
      return `${parcel} ${labelFor(row.state, 'member-measurement')}`;
  }
}

/** 发送事实一格：缺席是还没有越过发送边界（待发送），不写成「失败」。 */
export function attemptLabel(attempt: SubmissionAttemptBody): string {
  const result = labelFor(attempt.result);
  const sent = attempt.sendFact
    ? `，发送事实 ${labelFor(attempt.sendFact.outcome)}（${formatInstant(attempt.sendFact.sentAt)}）`
    : '，尚无发送事实';
  return `#${attempt.sequence} → ${attempt.target}：${result}${sent}${lodgementNote(attempt)}`;
}

/** 人工递交的发送事实带出谁递交的、凭哪份原件、对方给的受理号；发送口发出去的不加这半句。 */
function lodgementNote(attempt: SubmissionAttemptBody): string {
  const lodgement = attempt.sendFact?.manualLodgement;
  if (!lodgement) return '';
  const reference = lodgement.reference ? `，受理号 ${lodgement.reference}` : '';
  return `，人工递交（${manualTrace(lodgement.lodgedBy, lodgement.original, '登记')}${reference}）`;
}

export function receiptLabel(attempt: SubmissionAttemptBody): string {
  if (attempt.receipts.length === 0) return '尚无技术回执';
  return attempt.receipts
    .map((receipt) => `${labelFor(receipt.outcome, 'customs-receipt')}（${formatInstant(receipt.receivedAt)}）`)
    .join('；');
}

function layerLabel(results: ExternalResultBody[], layer: string): string {
  const matched = results.filter((result) => result.layer === layer);
  if (matched.length === 0) return '尚无结果';
  return matched.map((result) => `${result.rawSemantics || result.source}${result.layerConflict ? '（同层冲突）' : ''}`).join('；');
}

/** 最近一次发送的一句话：给申报记录列表上的「发送」一格。 */
export function latestSendLabel(version: SubmissionVersionBody): string {
  const latest = version.attempts[version.attempts.length - 1];
  if (!latest) return '尚未发送';
  if (!latest.sendFact) return `第 ${latest.sequence} 次：${labelFor(latest.result)}`;
  return `第 ${latest.sequence} 次：${labelFor(latest.sendFact.outcome)}（${formatInstant(latest.sendFact.sentAt)}）`;
}

/**
 * 申报记录一行：把海关结果按「归属的申报版本」挂回去，海关接收、海关受理各占一列，任一层缺失就写「尚无结果」，
 * 不由别的层推出来。
 */
export function submissionRows(submissions: SubmissionVersionBody[], results: ExternalResultBody[]): RegisterRow[] {
  return submissions.map((version) => {
    const mine = results.filter((result) => result.submissionVersion === version.version);
    return {
      key: `submission:${version.version}`,
      values: {
        version: version.version,
        unit: version.unit,
        procedure: version.procedure,
        members: parcelList(version.members),
        measured: [measuredWeightText(version.memberWeights), measurementNowText(version)].filter(Boolean).join('\n'),
        authority: shortenEmbeddedPrincipalRefs(version.authority),
        readinessBasis: version.readinessBasis,
        current: version.isCurrent ? '当前版' : '已被更正取代',
        correctedFrom: version.correctedFrom ?? '',
        latestSend: latestSendLabel(version),
        attempts: version.attempts.map(attemptLabel).join('\n') || '尚无提交尝试',
        receipts: version.attempts.map(receiptLabel).join('\n') || dash,
        channelMessages: version.attempts.map((attempt) => attempt.sendFact?.channelMessage ?? '').filter(Boolean).join('；'),
        received: layerLabel(mine, 'REGULATORY_RECEIPT'),
        accepted: layerLabel(mine, 'BUSINESS_ACCEPTANCE'),
        fixedAt: formatInstant(version.fixedAt),
      },
    };
  });
}

/** 放行结果与其它海关结果：逐份上列；归属不上的响应只留原始语义，不猜版本。 */
export function externalResultRows(results: ExternalResultBody[]): RegisterRow[] {
  return results.map((result) => ({
    key: `result:${result.source}`,
    values: {
      source: result.source,
      layer: result.layer ? labelFor(result.layer) : '未能归属',
      layerCode: result.layer ?? '',
      version: result.unattributable
        ? `未能归属${result.claimedVersion ? `（来源声称 ${result.claimedVersion}）` : ''}`
        : (result.submissionVersion ?? dash),
      scope: result.scope ?? dash,
      semantics: result.rawSemantics || dash,
      rule: result.rule ?? '',
      releaseKind: result.release?.kind ?? '',
      release: result.release
        ? `${labelFor(result.release.kind)}｜${shortenEmbeddedPrincipalRefs(result.release.authority)}｜范围 ${result.release.scope}` +
          (result.release.condition ? `｜条件 ${result.release.condition}` : '')
        : dash,
      flags:
        [
          result.layerConflict ? '同层冲突' : '',
          result.correctsSource ? `更正 ${result.correctsSource}${result.correctionInForce ? '（已生效）' : ''}` : '',
        ]
          .filter(Boolean)
          .join('；') || dash,
      occurredAt: result.occurredAt ? formatInstant(result.occurredAt) : dash,
      entry: entrySourceLine(result.manualEntry),
      recordedAt: formatInstant(result.recordedAt),
    },
  }));
}

/**
 * label 把网点编码换成屏上写法（页面传按此刻生效那一版查名的那一问）；缺省原样显编码。原编码另在 routeCodes 一格。names 只用来写
 * 了结过的那一行是谁了结的。
 */
export function judgementRows(
  judgements: AdmissionJudgementBody[],
  label: (node: string) => string = (node) => node,
  names: OperatorNames = noOperatorNames,
): RegisterRow[] {
  return judgements.map((judgement) => ({
    key: `judgement:${judgement.judgement}`,
    values: {
      id: judgement.judgement,
      object: judgement.object,
      intent: labelFor(judgement.intent),
      route: judgement.onwardNode ? `${label(judgement.node)} → ${label(judgement.onwardNode)}` : label(judgement.node),
      routeCodes: judgement.onwardNode ? `${judgement.node} → ${judgement.onwardNode}` : judgement.node,
      crossZone: labelFor(judgement.crossZone),
      answerCode: judgement.answer,
      answer: labelFor(judgement.answer),
      // 逐动作答复与依据列出，整次答复已在左一列；依据种类经词典 admission-cause 一册译中文（查不到才露码），依据来源是引用、原样列。
      findings: judgement.findings
        .map(
          (finding) =>
            `${labelFor(finding.action)}：${labelFor(finding.answer)}` +
            (finding.bases.length > 0
              ? `（依据 ${finding.bases.map((basis) => `${labelFor(basis.cause, 'admission-cause')}${basis.sources.length ? ` ${basis.sources.join('、')}` : ''}`).join('；')}）`
              : ''),
        )
        .concat(judgement.closure ? [closureLine(judgement.closure, names)] : [])
        .join('\n'),
      actionAt: formatInstant(judgement.actionAt),
      judgedAt: formatInstant(judgement.judgedAt),
    },
  }));
}

/** 被承运方系统取代的那份人工录入：当时录的是什么、谁凭哪份原件录的、何时被取代。 */
function supersededManifestText(past: ExternalManifestReferenceBody['supersededManualEntry']): string {
  if (!past) return '';
  return `${formatInstant(past.supersededAt)} 被承运方系统的声明取代；当时录的是版本 ${past.version}、${labelFor(past.direction)}、范围 ${past.scope}、监管程序 ${past.procedure}（${manualTrace(past.enteredBy, past.original)}）`;
}

/**
 * 舱单引用一行：一份舱单在册的那一版。来源一格只凭读面的留痕在不在场——在册这一版是人录的才说人工录入，
 * 人录过之后被承运方系统推到别的版本的不算。
 */
export function manifestReferenceRows(manifests: ExternalManifestReferenceBody[]): RegisterRow[] {
  return manifests.map((manifest) => ({
    key: `manifest:${manifest.carrier}:${manifest.manifest}`,
    values: {
      manifest: manifest.manifest,
      carrier: manifest.carrier,
      version: manifest.version,
      direction: labelFor(manifest.direction),
      scope: manifest.scope,
      association: manifest.associationUnit ?? '尚未关联',
      entryWord: entrySourceWord(manifest.manualEntry),
      entry: entrySourceLine(manifest.manualEntry),
      superseded: supersededManifestText(manifest.supersededManualEntry),
      procedure: manifest.procedure,
      sourceFact: manifest.sourceFact,
      priorVersion: manifest.priorVersion ?? '',
      acceptedAt: formatInstant(manifest.acceptedAt),
    },
  }));
}
