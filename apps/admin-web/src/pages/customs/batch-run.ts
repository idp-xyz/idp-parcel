// 清关批量办理的走法：一张单一串决定，逐个交、前一个成了才交下一个；一张停下不影响别的单。
//
// 不另立一个「批量」口：每一步仍是那个运营决定口、认它自己那一种授予、各自留痕。没有授予的那一步，后面各单走到那里也停下，不再
// 一张一张去碰——前面几步照办，换有授予的人从停下的地方接着办。

import { feedbackFor } from '../../components/action-feedback';
import type { RegistrationResponseBody } from '../../components/registration';
import { labelFor } from '../../vocabulary/status';
import { postMasterData, type ApiResult } from '../catalogue-api';
import type { CloseRow, DeclareRow, EstablishRow, ReceiptRow } from './batch-plan';
import { receiptText, type ReceiptEntry, type ReceiptLayer, type ReceiptShared } from './batch-receipts';
import {
  declarationHandlingPath,
  handlingLanded,
  handlingPayloadOf,
  handlingRefusalText,
  type DeclarationHandlingResponseBody,
} from './declaration-handling';
import { customsDecisionEndpoints, customsDecisionTarget, customsDecisionTitles, type CustomsDecisionKind } from './decisions';

export interface BatchStep {
  path: string;
  label: string;
  /** 交的那一刻才装：判定时间、截点取的是那时的钟。 */
  payload: () => unknown;
  /** 空串是成了（含先前已经办过）；否则说为什么停下。 */
  refusal: (body: unknown) => string;
}

export interface BatchJob {
  key: string;
  steps: BatchStep[];
}

export interface BatchResult {
  done: boolean;
  /** 停下时说停在哪一步、为什么。 */
  text: string;
}

export type BatchPost = <Body>(path: string, body: unknown) => Promise<ApiResult<Body>>;

type Answer = RegistrationResponseBody & { conclusion?: string };

function decision(kind: CustomsDecisionKind, landed: readonly string[], payload: () => unknown, check: (body: Answer) => string = () => ''): BatchStep {
  return {
    path: customsDecisionEndpoints[kind],
    label: customsDecisionTitles[kind],
    payload,
    refusal: (raw) => {
      const body = raw as Answer;
      if (landed.includes(body.outcome)) return check(body);
      const { outcomeLabels, undecidedReasonLabels } = customsDecisionTarget(kind);
      if (body.undecidedReason) return undecidedReasonLabels?.[body.undecidedReason] ?? body.undecidedReason;
      return body.cause ?? outcomeLabels[body.outcome] ?? body.outcome;
    },
  };
}

export function establishSteps(row: EstablishRow): BatchStep[] {
  const { jurisdiction, direction, procedure, obligation, parcels, roles } = row;
  return [decision('case-establishment', ['ESTABLISHED', 'EXISTING'], () => ({ jurisdiction, direction, procedure, obligation, parcels, roles }))];
}

export interface DeclareInput {
  /** 资料核对单，这一批共用一份。 */
  basis: string;
  /** 空着就照各单自己带出来的。 */
  target: string;
  handling: string;
}

export function declareGaps(row: DeclareRow, input: DeclareInput): string[] {
  const gaps = [...row.gaps];
  if (!row.ready && input.basis === '') gaps.push('填资料核对单号');
  if ((input.target || row.target) === '') gaps.push('填申报通道');
  return gaps;
}

export function declareSteps(row: DeclareRow, input: DeclareInput, now: () => string): BatchStep[] {
  const unitId = row.unit;
  const steps: BatchStep[] = [];
  if (!row.ready) {
    steps.push(decision('readiness-registration', ['REGISTERED', 'EXISTING'], () => ({ unitId, basisRef: input.basis, judgedAt: now() })));
  }
  if (!row.authorized) {
    steps.push(decision('submission-authorization', ['AUTHORIZATION_CONFIRMED', 'AUTHORIZATION_EXISTING'], () => ({ unitId })));
  }
  steps.push(
    decision('declaration-submission', ['DECLARATION_SUBMITTED', 'EXISTING_VERSION'], () => ({
      unitId,
      caseId: row.record.case,
      procedure: row.record.procedure,
      members: row.record.parcels.map(({ parcel }) => parcel),
      dossier: row.dossier,
      roles: row.roles,
      target: input.target || row.target,
    })),
  );
  const handling = handlingPayloadOf(unitId, input.handling || row.handling);
  if (handling !== null) {
    steps.push({
      path: declarationHandlingPath,
      label: '写明由谁报关',
      payload: () => handling,
      refusal: (raw) => {
        const body = raw as DeclarationHandlingResponseBody;
        return handlingLanded(body) ? '' : `${handlingRefusalText(body)}申报已经提交，到「报关批次」签补写`;
      },
    });
  }
  return steps;
}

/** 填了哪几格就登哪几步；已经递交过、受理过的不再登。 */
export function receiptSteps(row: ReceiptRow, entry: ReceiptEntry, shared: ReceiptShared): BatchStep[] {
  const role = shared.role || row.role;
  const { original } = shared;
  const steps: BatchStep[] = [];
  if (!row.sent && entry.lodgedAt !== '') {
    steps.push(
      decision('manual-lodgement', ['LODGEMENT_RECORDED', 'DECLARATION_ALREADY_SENT'], () => ({
        version: row.version,
        original,
        lodgedAt: entry.lodgedAt,
        ...(entry.number === '' ? {} : { reference: entry.number }),
      })),
    );
  }
  const result = (layer: ReceiptLayer, occurredAt: string, extra: object = {}) =>
    decision('external-result-entry', ['RESULT_RECORDED', 'EXISTING_RESULT'], () => ({
      // 标识由批次、层与受理号定：同一份回执再交一次认得出是同一条。
      sourceId: `${row.unit}/${layer}/${entry.number}`,
      layer,
      role,
      rawSemantics: receiptText(entry, layer),
      claimedVersion: row.version,
      attempt: row.attempt,
      scope: row.unit,
      occurredAt,
      original,
      ...extra,
    }));
  if (!row.accepted && entry.acceptedAt !== '') steps.push(result('BUSINESS_ACCEPTANCE', entry.acceptedAt));
  if (entry.releasedAt !== '') steps.push(result('RELEASE_RESULT', entry.releasedAt, { release: { kind: 'FULL', authority: role } }));
  return steps;
}

export function closeSteps(row: CloseRow, now: () => string): BatchStep[] {
  const caseRef = row.record.case;
  return [
    ...row.actions.map((action) =>
      decision(
        'release-gate-verification',
        ['RECORDED', 'EXISTING_RESULT'],
        () => ({ scope: row.unit, action, boundary: row.record.procedure }),
        // 记下了检查不等于过了：没过的停在这里，不接着去关单。
        ({ conclusion = '' }) => (conclusion === 'MET' || conclusion === 'NOT_APPLICABLE' ? '' : `${labelFor(action)}这一步的结论是${labelFor(conclusion)}`),
      ),
    ),
    ...(row.catalogued ? [] : [decision('obligation-catalog', ['REGISTERED', 'EXISTING'], () => ({ caseRef, registeredAt: now() }))]),
    ...row.items.map(({ obligation, state, basis, handedTo, appliesFrom }) =>
      decision('obligation-item', ['REGISTERED', 'EXISTING'], () => ({
        caseRef,
        obligation,
        scope: row.unit,
        state,
        basis,
        appliesFrom,
        ...(handedTo ? { handedTo } : {}),
      })),
    ),
    decision('case-closure', ['CLOSED', 'ALREADY_CLOSED'], () => ({ caseId: caseRef, cutoffAt: now() })),
  ];
}

/** 逐张办。每办完一张就报一次，页面上那一行随即有结果。 */
export async function runBatch(
  jobs: readonly BatchJob[],
  onResult: (key: string, result: BatchResult) => void,
  post: BatchPost = postMasterData,
): Promise<{ done: number; stopped: number }> {
  const refused = new Map<string, string>();
  let done = 0;
  for (const job of jobs) {
    const result = await runJob(job, refused, post);
    if (result.done) done += 1;
    onResult(job.key, result);
  }
  return { done, stopped: jobs.length - done };
}

async function runJob(job: BatchJob, refused: Map<string, string>, post: BatchPost): Promise<BatchResult> {
  for (const step of job.steps) {
    const stop = (why: string): BatchResult => ({ done: false, text: `停在「${step.label}」：${why}` });
    const known = refused.get(step.path);
    if (known !== undefined) return stop(known);
    const answer = await post<unknown>(step.path, step.payload());
    if (answer.kind === 'notGranted') {
      const why = '你没有这一步的授予，请有授予的人从这里接着办';
      refused.set(step.path, why);
      return stop(why);
    }
    if (answer.kind !== 'outcome') return stop(feedbackFor(answer, step.label).text);
    const refusal = step.refusal(answer.body);
    if (refusal !== '') return stop(refusal);
  }
  return { done: true, text: '' };
}
