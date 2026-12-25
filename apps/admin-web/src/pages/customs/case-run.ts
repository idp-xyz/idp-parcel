// 清关单页那几张表单送出去的是什么、答回来怎么说（纯逻辑，node:test 直接跑）。
//
// 一张单是一串步骤，逐个交、前一个成了才交下一个：每一步仍是那个决定口，认它自己那一种授予、各自留痕。停在半路的再按一次，从
// 停下的那一步接着，成了的不再交。

import { labelFor } from '../../vocabulary/status';
import { postMasterData, type ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { customsDeclarationSubmissionDecision, customsSubmissionAuthorizationDecision, releaseGateVerificationDecision } from '../operator-grants';
import { parcelNoOf } from '../shipment-request/ref-no';
import { good, unread, type Reading, type ShipmentJob } from '../shipment-request/shipment-draft';
import type { EstablishDraft } from './case-establish';
import type { CloseItem, CloseRow, DeclareRow, ReceiptRow } from './case-plan';
import { receiptText, type ReceiptEntry, type ReceiptLayer, type ReceiptShared } from './case-receipts';
import { declarationHandlingPath, handlingLanded, handlingPayloadOf, handlingRefusalText, type DeclarationHandlingResponseBody, type HandlingChoice } from './declaration-handling';
import { customsDecisionEndpoints, customsDecisionTitles, decisionWords, type CustomsDecisionKind } from './decisions';

export type Post = <Body>(path: string, body: unknown) => Promise<ApiResult<Body>>;
export interface Step {
  path: string;
  label: string;
  body: object;
  /** 交的那一刻才定的几格：判定时间、截点。 */
  timed?: (at: string) => object;
  /** 空串是成了（含先前已经办过）；否则说为什么停下。 */
  refusal: (body: unknown) => string;
  /**
   * 册上先有了一份、又没照这次填的核过的，说是哪一份。只有这一步先前送过、没等到答复时，那一份才认得出是自己这次的；头一次送就
   * 撞上的是别人办的，不能说成照这次填的办好了。
   */
  others?: (body: unknown) => string;
  /** 记是记下了、却要人看的：再送一次只会答已经有了，照旧说这一句，不接着办后面的。 */
  kept?: (body: unknown) => boolean;
}
type Answer = { outcome: string; documentNumber?: string; sentAt?: string; cause?: string; undecidedReason?: string; conclusion?: string; basis?: string; unacceptedParcels?: string[]; blockingItems?: { obligation: string; state: string }[] };
/** 答复里点了名的，跟在那句话后面：哪几件、哪几项、凭哪条规则。 */
function named({ basis = '', unacceptedParcels = [], blockingItems = [] }: Answer): string {
  const said = unacceptedParcels.length ? unacceptedParcels.map(parcelNoOf).join('、') : blockingItems.map(({ obligation, state }) => `${obligation}（${labelFor(state)}）`).join('、') || basis;
  return said ? `：${said}` : '';
}
export function decisionStep(kind: CustomsDecisionKind, landed: readonly string[], body: object, more: { timed?: Step['timed']; check?: (answer: Answer) => string; others?: Readonly<Record<string, (answer: Answer) => string>>; kept?: readonly string[] } = {}): Step {
  return {
    others: (raw) => more.others?.[(raw as Answer).outcome]?.(raw as Answer) ?? '',
    kept: (raw) => !!more.kept?.includes((raw as Answer).outcome),
    path: customsDecisionEndpoints[kind],
    label: customsDecisionTitles[kind],
    body,
    timed: more.timed,
    refusal: (raw) => {
      const answer = raw as Answer;
      if (landed.includes(answer.outcome)) return more.check?.(answer) ?? '';
      const { outcomes, undecided } = decisionWords[kind];
      if (answer.undecidedReason) return undecided?.[answer.undecidedReason] ?? `系统这次定不下来，缘故这一页不认得（${answer.undecidedReason}）`;
      return answer.cause ?? `${outcomes[answer.outcome] ?? `系统答了一个这一页不认得的结果（${answer.outcome}）`}${named(answer)}`;
    },
  };
}
/** 一串步骤办到哪了：哪几步成了、哪几步送出去没等到答复、哪几步记下了却要人看。 */
interface Progress {
  landed: Set<string>;
  lost: Set<string>;
  kept: Map<string, string>;
}
export type Progresses = Map<string, Progress>;
/** 一张单的一串步骤。`memory` 由表单留着：停在半路再按一次，从停下的那一步接着。 */
export function stepsJob(key: string, name: string, steps: readonly Step[], done: string, memory: Progresses, post: Post = postMasterData): ShipmentJob {
  return {
    key,
    name,
    content: steps.map(({ path, body }) => [path, body]),
    run: async (at): Promise<Reading> => {
      const { landed, lost, kept } = memory.get(key) ?? { landed: new Set<string>(), lost: new Set<string>(), kept: new Map<string, string>() };
      memory.set(key, { landed, lost, kept });
      const at_ = (step: Step, text: string) => (steps.length > 1 ? `停在「${step.label}」：${text}` : text);
      for (const step of steps) {
        const id = JSON.stringify([step.path, step.body]);
        if (landed.has(id)) continue;
        const answer = await post<unknown>(step.path, { ...step.body, ...step.timed?.(at) });
        if (answer.kind !== 'outcome') {
          const reading = unread(answer);
          if (answer.kind !== 'callerProblem') lost.add(id);
          return { ...reading, text: at_(step, reading.text) };
        }
        const why = step.refusal(answer.body) || (kept.get(id) ?? '');
        if (why && step.kept?.(answer.body)) kept.set(id, why);
        if (why) return { done: false, over: kept.has(id), text: at_(step, why) };
        const other = lost.has(id) ? '' : (step.others?.(answer.body) ?? '');
        if (other) return { done: false, over: true, text: at_(step, other) };
        landed.add(id);
      }
      return good(done);
    },
  };
}
type May = (decision: string) => boolean;
/** 只走到自己有授予的那一步，后面的留给有授予的人；`rest` 是停在谁那里。 */
function upTo(steps: readonly { need: string; step: Step }[], may: May): { steps: Step[]; rest: string } {
  const cut = steps.findIndex(({ need }) => !may(need));
  return cut < 0 ? { steps: steps.map(({ step }) => step), rest: '' } : { steps: steps.slice(0, cut).map(({ step }) => step), rest: `「${steps[cut].step.label}」要由有「${labelFor(steps[cut].need)}」授予的同事接着办` };
}

// ── 建单 ──

export const establishStep = ({ jurisdiction, direction, procedure, obligation, parcels, roles }: EstablishDraft): Step =>
  decisionStep(
    'case-establishment',
    ['ESTABLISHED', 'EXISTING'],
    {
      jurisdiction: jurisdiction.trim(),
      direction,
      procedure: procedure.trim(),
      obligation: obligation.trim(),
      parcels,
      roles: roles.map(({ role, party, authority }) => ({ role: role.trim(), party: party.trim(), authority: authority.trim() })),
    },
    // 只核了是哪几件货，参与方没有核。
    { others: { EXISTING: ({ documentNumber }) => `这几件货在这条线上已经有清关单${documentNumber ? ` ${documentNumber} ` : ''}了，没有另建，参与方以那一张上的为准` } },
  );

// ── 申报 ──

export interface DeclareInput {
  /** 资料核对单，几张一起报的共用一份。 */
  basis: string;
  /** 空着就照各单自己带出来的。 */
  target: string;
  handling: HandlingChoice;
}
export function declareSteps(row: DeclareRow, { basis, target, handling }: DeclareInput, may: May): { steps: Step[]; rest: string } {
  const { unit: unitId, record } = row;
  const steps: { need: string; step: Step }[] = [];
  if (!row.ready) steps.push({ need: customsDeclarationSubmissionDecision, step: decisionStep('readiness-registration', ['REGISTERED', 'EXISTING'], { unitId, basisRef: basis.trim() }, { timed: (judgedAt) => ({ judgedAt }) }) });
  if (!row.authorized) steps.push({ need: customsSubmissionAuthorizationDecision, step: decisionStep('submission-authorization', ['AUTHORIZATION_CONFIRMED', 'AUTHORIZATION_EXISTING'], { unitId }) });
  steps.push({
    need: customsDeclarationSubmissionDecision,
    step: decisionStep('declaration-submission', ['DECLARATION_SUBMITTED', 'EXISTING_VERSION'], {
      unitId,
      caseId: record.case,
      procedure: record.procedure,
      members: row.members,
      dossier: row.dossier.trim(),
      roles: row.roles.trim(),
      target: (target || row.target).trim(),
      ...(row.replaces ? { replacesUnit: row.replaces } : {}),
    }),
  });
  const payload = handlingPayloadOf(unitId, handling || row.handling);
  if (payload) steps.push({ need: customsDeclarationSubmissionDecision, step: handlingStep(payload) });
  return upTo(steps, may);
}
export const handlingStep = (payload: NonNullable<ReturnType<typeof handlingPayloadOf>>): Step => ({
  path: declarationHandlingPath,
  label: '写明由谁报关',
  body: payload,
  refusal: (raw) => (handlingLanded(raw as DeclarationHandlingResponseBody) ? '' : handlingRefusalText(raw as DeclarationHandlingResponseBody)),
});
export const revokeStep = (unitId: string, cause: string): Step => decisionStep('readiness-revocation', ['REVOKED', 'ALREADY_REVOKED'], { unitId, cause: cause.trim() }, { timed: (at) => ({ at }) });

// ── 递交与海关答复 ──

/** 与册上同一层的另一条说得不一样时，这一条照样记下了。 */
export const resultEntry = (body: object): Step => decisionStep('external-result-entry', ['RESULT_RECORDED', 'EXISTING_RESULT'], body, { kept: ['LAYER_CONFLICT'] });
/** 填了哪几格就登哪几步；这次不记的几格先由 receiptNow 去掉。 */
export function receiptSteps(row: ReceiptRow, entry: ReceiptEntry, shared: ReceiptShared): Step[] {
  const role = (shared.role || row.role).trim();
  const original = shared.original.trim();
  const steps: Step[] = [];
  if (entry.lodgedAt !== '')
    steps.push(
      decisionStep(
        'manual-lodgement',
        ['LODGEMENT_RECORDED', 'DECLARATION_ALREADY_SENT'],
        { version: row.version, original, lodgedAt: entry.lodgedAt, ...(entry.number ? { reference: entry.number } : {}) },
        { others: { DECLARATION_ALREADY_SENT: ({ sentAt }) => `这一批已经记过递交了${sentAt ? `（${formatInstant(sentAt)}）` : ''}，以那一笔为准，这次填的没有用上。关掉重新打开，接着录后面的` } },
      ),
    );
  const said = (layer: ReceiptLayer, occurredAt: string, extra: object = {}) =>
    resultEntry({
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
    });
  if (entry.acceptedAt !== '') steps.push(said('BUSINESS_ACCEPTANCE', entry.acceptedAt));
  if (entry.releasedAt !== '') steps.push(said('RELEASE_RESULT', entry.releasedAt, { release: { kind: 'FULL', authority: role } }));
  return steps;
}

// ── 关单 ──

const gateStep = ({ unit, action, procedure }: CloseRow['checks'][number]): Step =>
  decisionStep(
    'release-gate-verification',
    ['RECORDED', 'EXISTING_RESULT'],
    { scope: unit, action, boundary: procedure },
    // 记下了检查不等于过了：没过的停在这里，不接着去关单。
    { check: ({ conclusion = '' }) => (conclusion === 'MET' || conclusion === 'NOT_APPLICABLE' ? '' : `${labelFor(action)}这一步没过：${labelFor(conclusion)}`) },
  );
export const gateSteps = (checks: CloseRow['checks']): Step[] => checks.map(gateStep);
/** 有没了结的就只登核对，不关单。放行检查没有授予的不做：它拦的是货，货走到那一步时还会再查。 */
export function closeSteps(row: CloseRow, items: readonly CloseItem[], close: boolean, may: May): Step[] {
  const caseRef = row.record.case;
  return [
    ...(close && may(releaseGateVerificationDecision) ? gateSteps(row.checks) : []),
    ...(row.listed ? [] : [decisionStep('obligation-catalog', ['REGISTERED', 'EXISTING'], { caseRef }, { timed: (registeredAt) => ({ registeredAt }) })]),
    ...items.map(({ obligation, state, basis, handedTo, conflictsWith, appliesFrom }) =>
      decisionStep('obligation-item', ['REGISTERED', 'EXISTING'], {
        caseRef,
        obligation: obligation.trim(),
        scope: row.scope,
        state,
        basis: basis.trim(),
        appliesFrom,
        ...(state === 'HANDED_OVER' && handedTo ? { handedTo: handedTo.trim() } : {}),
        ...(state === 'CONFLICT' && conflictsWith ? { conflictsWith } : {}),
      }),
    ),
    ...(close ? [decisionStep('case-closure', ['CLOSED', 'ALREADY_CLOSED'], { caseId: caseRef }, { timed: (cutoffAt) => ({ cutoffAt }) })] : []),
  ];
}
