// 办理一项索赔的判读与措辞：走到哪一步、下一步该谁做什么、五件事各核出什么、各口的答复怎么说、办理记录怎么念。
// 码一律取后端封闭词（domain.ClaimStage、ClaimRuling、ClaimCheck 的 Finding 与 application 的各结果词），查不到的码原样露出来，
// 不猜成任何一种已知的说法。纯函数，node:test 直接跑；取数与摆放在 ClaimsWorkbench.tsx 与 ClaimDetail.tsx。

import { labelFor } from '../../vocabulary/status';
import { formatInstant } from '../moment';
import type {
  ClaimCheckRecord,
  ClaimDecisionResponseBody,
  ClaimHandlingRecord,
  ClaimProposalRecord,
  ClaimReceiptRecord,
  ClaimReference,
} from './claim-api';
import type { ClaimItemRecord } from './case-api';
import { claimStageScope } from './claim-stages';

export const claimCheckScope = 'claim-check';

/** 把码与引用换成人认的名字；认不出的原样交回。 */
export interface ClaimWords {
  kind: (code: string) => string;
  material: (reference: string) => string;
  startEvent: (reference: string) => string;
  operator: (identity: string) => string;
  claim: (reference: ClaimReference) => string;
}

export function claimKey(claim: ClaimReference): string {
  return JSON.stringify([claim.batch, claim.item]);
}

export function claimReferenceOf(row: Pick<ClaimItemRecord, 'batch' | 'itemId'>): ClaimReference {
  return { batch: row.batch, item: row.itemId };
}

/** 客服代登记的索赔共用这一个批次引用（application.onBehalfBatch），它不是客户给的号，不摆给人看。 */
const onBehalfBatch = 'ON-BEHALF';

export function recordedOnBehalf(row: Pick<ClaimItemRecord, 'batch'>): boolean {
  return row.batch === onBehalfBatch;
}

/** 列表「下一步」那一格：轮到谁、做什么、到什么时候。 */
export function claimNextStep(row: Pick<ClaimItemRecord, 'stage' | 'supplementDeadline' | 'reviewBy'>, now: Date): string {
  switch (row.stage) {
    case 'AWAITING_SCREEN':
      // 还带着补充期限的是客户补齐了材料、等我方回来重核的那一种。
      return row.supplementDeadline ? '材料收齐，重核资格' : '核资格';
    case 'AWAITING_SUPPLEMENT':
      return row.supplementDeadline ? `等客户补材料，${formatInstant(row.supplementDeadline)} 前` : '等客户补材料';
    case 'SUPPLEMENT_OVERDUE':
      return '补充期限已过，定延期、继续还是不予受理';
    case 'AWAITING_CONCLUSION':
      return '认定责任';
    case 'AWAITING_COMPENSATION':
      return '核定赔多少';
    case 'CONCLUDED':
      if (!row.reviewBy) return '—';
      return Date.parse(row.reviewBy) > now.getTime() ? `客户可申请复核，${formatInstant(row.reviewBy)} 前` : '复核期已过';
    default:
      return '—';
  }
}

// ---- 五件事 ----

/** 给人看的先后：先认人，再认合同，再看时间、重复与材料。 */
const checkOrder = ['APPLICANT_AUTHORIZATION', 'CONTRACT_SCOPE', 'FILING_DEADLINE', 'DUPLICATE_RELATION', 'MINIMUM_MATERIALS'];

export const claimCheckLabels: Readonly<Record<string, string>> = {
  APPLICANT_AUTHORIZATION: '谁提的',
  CONTRACT_SCOPE: '合同保不保',
  FILING_DEADLINE: '是否按期提出',
  DUPLICATE_RELATION: '有没有重复',
  MINIMUM_MATERIALS: '材料齐不齐',
};

export function inCheckOrder(checks: readonly ClaimCheckRecord[]): ClaimCheckRecord[] {
  const rank = (dimension: string) => {
    const at = checkOrder.indexOf(dimension);
    return at === -1 ? checkOrder.length : at;
  };
  return [...checks].sort((left, right) => rank(left.dimension) - rank(right.dimension));
}

/** 裁定词在按钮上与记录里的说法。 */
export const claimRulingLabels: Readonly<Record<string, string>> = {
  WITHIN_DEADLINE: '按期提出',
  AFTER_DEADLINE: '超过期限',
  NOT_DUPLICATE: '不是重复索赔',
  DUPLICATE: '是重复索赔',
  MATERIALS_SUFFICIENT: '按现有材料继续',
  MATERIALS_NOT_SUPPLIED: '材料没有补齐',
  APPLICANT_VERIFIED: '已核实有权代提',
};

/** 裁成这几种，索赔当场定为不予受理，之后不能再改；页面要先确认一遍。 */
const rulingsDenying: readonly string[] = ['AFTER_DEADLINE', 'DUPLICATE', 'MATERIALS_NOT_SUPPLIED'];

export function rulingDenies(ruling: string): boolean {
  return rulingsDenying.includes(ruling);
}

function listed(names: readonly string[]): string {
  return names.join('、');
}

function deadlineWords(check: ClaimCheckRecord, words: ClaimWords): string {
  const event = check.startEvent ? words.startEvent(check.startEvent) : '起算的那件事';
  const started = check.startedAt ? `${event}时间 ${formatInstant(check.startedAt)}` : '';
  const deadline = check.deadline ? `最晚 ${formatInstant(check.deadline)} 前提出` : '';
  return [started, deadline].filter(Boolean).join('，');
}

/** 这一件核出什么、为什么、要怎么办。由人裁定过的先说是谁裁的，来由（看到了哪几项、从哪天起算）照旧留着。 */
export function claimCheckText(check: ClaimCheckRecord, claim: Pick<ClaimItemRecord, 'kind' | 'applicant' | 'submittedAt'>, words: ClaimWords): string {
  const others = (check.others ?? []).map(words.claim);
  const missing = (check.missing ?? []).map(words.material);
  if (check.ruledBy) {
    const context = others.length > 0 ? `看过 ${listed(others)}。` : missing.length > 0 ? `当时还缺${listed(missing)}。` : '';
    return `${context}${words.operator(check.ruledBy)} 裁定：${claimRulingLabels[check.finding] ?? check.finding}。`;
  }
  const kind = words.kind(claim.kind);
  const required = (check.required ?? []).map(words.material);
  switch (check.finding) {
    case 'CONTRACT_SCOPE_COVERS_KIND':
      return `客户合同里写明可以索赔「${kind}」。`;
    case 'CLAIM_KIND_NOT_IN_CONTRACT_SCOPE':
      return `客户合同没有把「${kind}」列为可以索赔的类型。`;
    case 'FILING_DEADLINE_MET':
      return `${deadlineWords(check, words)}；客户 ${formatInstant(claim.submittedAt)} 提出，没有超期。`;
    case 'FILING_DEADLINE_EXCEEDED':
      return `${deadlineWords(check, words)}；客户 ${formatInstant(claim.submittedAt)} 才提出，已经超期。`;
    case 'FILING_DEADLINE_RULE_NOT_REGISTERED':
      return '适用的客户服务规则没有写索赔期限，系统算不出。请按合同判断，或先去把规则补上。';
    case 'FILING_DEADLINE_UNDERIVABLE':
      return '客户服务规则里的起算事件或日历是系统算不了的写法。请按合同判断，或先发布一版系统算得了的规则。';
    case 'FILING_START_NOT_RECORDED':
      return `期限从「${check.startEvent ? words.startEvent(check.startEvent) : '起算的那件事'}」算起，这件包裹还没有这一笔记录。请按合同判断。`;
    case 'FILING_START_UNAVAILABLE':
      return '暂时取不到期限的起算时间，稍后重新打开再看。';
    case 'DUPLICATE_NONE':
      return '这件包裹没有别的同类索赔。';
    case 'DUPLICATE_FOUND':
      return `这件包裹还有 ${others.length} 项同类索赔：${listed(others)}。请看过之后判断是不是同一件事。`;
    case 'DUPLICATE_LOOKUP_UNAVAILABLE':
      return '暂时查不到这件包裹的其他索赔，稍后重新打开再看。';
    case 'MATERIALS_COMPLETE':
      return required.length > 0 ? `要的材料都收到了：${listed(required)}。` : '客户服务规则没有要求材料。';
    case 'MATERIALS_SHORT':
      return `还缺${listed(missing)}。`;
    case 'MATERIALS_RULE_NOT_REGISTERED':
      return `适用的客户服务规则没有写「${kind}」索赔要哪些材料。请判断现有材料够不够，或先去把规则补上。`;
    case 'MATERIALS_RECEIPT_UNKNOWN':
      return '暂时取不到材料的收讫记录，稍后重新打开再看。';
    case 'APPLICANT_AUTHORIZED':
      return `${claim.applicant ?? '申请人'}在这个客户的代提名单上。`;
    case 'APPLICANT_NOT_AUTHORIZED':
      return `${claim.applicant ?? '申请人'}不在这个客户的代提名单上，不能受理。确认这个人有权代提的，先去更新名单。`;
    case 'AUTHORIZATION_CATALOGUE_NOT_REGISTERED':
      return `这个客户还没有登记代提名单。请核实${claim.applicant ?? '申请人'}是不是有权代客户提索赔。`;
    case 'AUTHORIZATION_APPLICANT_NOT_CARRIED':
      return '这项索赔没有写是谁提的。请先向客户核实。';
    default:
      return check.finding;
  }
}

// ---- 各口的答复 ----

const undecidedText: Readonly<Record<string, string>> = {
  CLAIM_STORE_UNAVAILABLE: '暂时读不到或存不下这项索赔，稍后再试。',
  ELIGIBILITY_RULES_UNAVAILABLE: '暂时读不到审核规则，稍后再试。',
  ELIGIBILITY_CATALOGUE_NOT_CONFIGURED: '这份客户合同还没有登记可以索赔哪些类型，先到「索赔范围与申请人」登记。',
  ELIGIBILITY_FILING_DEADLINE_NOT_REGISTERED: '还没有判断是否按期提出：客户服务规则没有写索赔期限。',
  ELIGIBILITY_FILING_DEADLINE_UNDERIVABLE: '还没有判断是否按期提出：客户服务规则里的写法系统算不出截止日。',
  ELIGIBILITY_FILING_START_NOT_RECORDED: '还没有判断是否按期提出：起算的那件事没有记录。',
  ELIGIBILITY_FILING_START_UNAVAILABLE: '暂时取不到期限的起算时间，稍后再试。',
  ELIGIBILITY_AUTHORIZATION_NOT_REGISTERED: '还没有核实是谁提的：这个客户没有登记代提名单。',
  ELIGIBILITY_APPLICANT_NOT_CARRIED: '还没有核实是谁提的：这项索赔没有写申请人。',
  ELIGIBILITY_DUPLICATE_UNRESOLVED: '还没有判断是不是重复索赔。',
  ELIGIBILITY_MATERIALS_NOT_REGISTERED: '还没有判断材料够不够：客户服务规则没有写要哪些材料。',
  ELIGIBILITY_EVIDENCE_UNAVAILABLE: '暂时取不到材料的收讫记录，稍后再试。',
  ELIGIBILITY_SUPPLEMENT_INCOMPLETE: '补充材料的通知写不全，联系系统管理员。',
  ELIGIBILITY_SUPPLEMENT_WINDOW_CLOSED: '补充期限已过、材料仍然不齐。延长期限、按现有材料继续，或者不予受理，三选一。',
  ELIGIBILITY_SUPPLEMENT_DEADLINE_NOT_REGISTERED: '材料不齐，客户服务规则没有写补充期限，请给一个截止时间。',
  ELIGIBILITY_SUPPLEMENT_DEADLINE_UNDERIVABLE: '材料不齐，客户服务规则里的补充期限系统算不出，请给一个截止时间。',
  CONCLUSION_REVIEW_DEADLINE_NOT_REGISTERED: '客户服务规则没有写复核期限，请给客户一个申请复核的截止时间。',
  CONCLUSION_REVIEW_DEADLINE_UNDERIVABLE: '客户服务规则里的复核期限系统算不出，请给客户一个申请复核的截止时间。',
};

const notAcceptedText: Readonly<Record<string, string>> = {
  CLAIM_CONTENT_DIFFERS_FROM_ACCEPTED: '同一次登记已经受理过，内容与这次不同。关掉窗口重新登记一项。',
  CLAIM_NOT_FOUND: '没有找到这项索赔，或者你看不到这个客户。',
  BASIS_MISSING: '依据没有写全。',
  APPLICANT_NOT_AUTHORIZED: '提索赔的人不在客户的代提名单上，不能受理。确认这个人有权代提的，先去更新名单。',
  CLAIM_NOT_AT_THIS_STEP: '这项索赔现在不在这一步，刷新后再看。',
  CLAIM_WITHDRAWN: '这项索赔已经撤回，不再往下办。',
  NOT_AWAITING_SUPPLEMENT: '这项索赔没有在等补充材料，没有期限可延。',
  DEADLINE_NOT_LATER: '新的截止时间要晚于原来的截止时间，也要晚于现在。',
  SUBMITTED_IN_FUTURE: '客户提出的时间晚于现在，请核对。',
  PARCEL_NOT_ATTRIBUTED: '认不出这件包裹属于哪个客户，或者你看不到这个客户。核对包裹号，或确认运单已经受理。',
  CONTRACT_NOT_OF_CUSTOMER: '这份合同不是这个客户的。',
};

export function undecidedReasonText(reason: string | undefined): string {
  return reason ? (undecidedText[reason] ?? `现在还定不下来（${reason}）。`) : '现在还定不下来。';
}

/** 材料不齐、规则又算不出补充期限：这时要办的人自己给一个截止时间。 */
export function needsSupplementDeadline(proposal: ClaimProposalRecord | undefined): boolean {
  return (
    proposal?.outcome === 'UNDECIDED' &&
    (proposal.reason === 'ELIGIBILITY_SUPPLEMENT_DEADLINE_NOT_REGISTERED' || proposal.reason === 'ELIGIBILITY_SUPPLEMENT_DEADLINE_UNDERIVABLE')
  );
}

function screenText(outcome: string, screen: string | undefined, reason: string | undefined): string {
  if (outcome === 'CLAIM_AWAITING_SUPPLEMENT') return '资格审核：材料不齐，等客户补充。';
  if (outcome === 'CLAIM_SCREENED') return `资格审核：${screen ? labelFor(screen, claimStageScope) : '已有结果'}。`;
  if (outcome === 'NOT_ACCEPTED') return reason ? (notAcceptedText[reason] ?? reason) : '没有受理。';
  if (outcome === 'UNDECIDED') return undecidedReasonText(reason);
  return claimDecisionText({ outcome, ...(reason ? { reason } : {}), ...(screen ? { screen } : {}) });
}

/** 一次办理的答复说成话。裁定之后系统当场重核一遍，两句接着说：记下了什么，索赔因此走到哪。 */
export function claimDecisionText(body: ClaimDecisionResponseBody): string {
  switch (body.outcome) {
    case 'CLAIM_RECEIVED':
      return `索赔已登记${body.documentNumber ? `，索赔号 ${body.documentNumber}` : ''}。`;
    case 'CLAIM_EXISTING_RESULT':
      return `这一次登记先前已经存下${body.documentNumber ? `，索赔号 ${body.documentNumber}` : ''}，没有多出一项。`;
    case 'CLAIM_SCREENED':
    case 'CLAIM_AWAITING_SUPPLEMENT':
    case 'UNDECIDED':
      return screenText(body.outcome, body.screen, body.reason);
    case 'SCREEN_ALREADY_RECORDED':
      return '这项索赔的资格已经审过，没有改动。';
    case 'CLAIM_CONCLUDED':
      return `责任结论已记下。${body.handoffPending ? '还没有转给账务，再提交一次同样的结论会重新转。' : ''}`;
    case 'CONCLUSION_ALREADY_RECORDED':
      return `这项索赔已经有责任结论，没有改动。${body.handoffPending ? '还没有转给账务，再提交一次会重新转。' : ''}`;
    case 'CLAIM_REVIEWED':
      return `复核后的结论已记下，原来的结论留在记录里。${body.handoffPending ? '还没有转给账务，再提交一次会重新转。' : ''}`;
    case 'CONCLUSION_UPHELD':
      return '复核维持原来的结论，已记下。';
    case 'REVIEW_WINDOW_CLOSED':
      return '复核期已过，结论不能再改。';
    case 'CLAIM_CONCURRENTLY_CHANGED':
      return '刚才有别人办过这项索赔，这次没有记下。已经换成最新的内容，看过之后再办。';
    case 'NUMBERING_RULE_COLLISION':
      return '索赔号没有生成：编号规则算出的号已经用过。请系统管理员到「单据编号」检查后再登记。';
    case 'RULING_RECORDED':
      return `判断已记下。${body.screening ? screenText(body.screening.outcome, body.screening.screen, body.screening.reason) : ''}`;
    case 'RULING_NOT_APPLICABLE':
      return '这一件现在不用人判断了，没有记下。已经换成最新的内容。';
    case 'SUPPLEMENT_EXTENDED':
      return '补充期限已延长，原来的期限留在记录里。';
    case 'CLAIM_WITHDRAWN':
      return '索赔已撤回。';
    case 'CLAIM_ALREADY_WITHDRAWN':
      return '这项索赔先前已经撤回，没有改动。';
    case 'NOT_ACCEPTED':
      return `没有记下。${body.reason ? (notAcceptedText[body.reason] ?? body.reason) : '内容没有写全，请核对。'}`;
    default:
      return `系统答复 ${body.outcome}。`;
  }
}

/** 真的往前走了一步：填的内容可以清掉。其余答复把内容留着，人要照着改。 */
const outcomesThatMoved: readonly string[] = [
  'CLAIM_RECEIVED',
  'CLAIM_SCREENED',
  'CLAIM_AWAITING_SUPPLEMENT',
  'CLAIM_CONCLUDED',
  'CLAIM_REVIEWED',
  'CONCLUSION_UPHELD',
  'RULING_RECORDED',
  'SUPPLEMENT_EXTENDED',
  'CLAIM_WITHDRAWN',
];

export function claimMoved(outcome: string): boolean {
  return outcomesThatMoved.includes(outcome);
}

/** 此刻「核资格」会得到什么，以及能不能按下去。 */
export function screenProposal(proposal: ClaimProposalRecord | undefined, awaiting: boolean): { text: string; action?: string } {
  if (!proposal) return { text: '' };
  if (proposal.outcome === 'CLAIM_SCREENED' && proposal.screen === 'ELIGIBLE') {
    return { text: '五件事都通过，这项索赔可以受理，接着认定责任。', action: '确认受理' };
  }
  if (proposal.outcome === 'CLAIM_SCREENED') {
    return { text: '有一件不通过，这项索赔要定为不予受理，定了不能再改。', action: '定为不予受理' };
  }
  if (proposal.outcome === 'CLAIM_AWAITING_SUPPLEMENT') {
    const until = proposal.supplementBy ? ` ${formatInstant(proposal.supplementBy)} 前` : '';
    return awaiting
      ? { text: `等客户在${until}补齐材料；收到后在下面登记，再回来核资格。` }
      : { text: `材料不齐。确认后记为等客户补充，客户要在${until}补齐。`, action: '要客户补材料' };
  }
  if (proposal.outcome === 'UNDECIDED') {
    return needsSupplementDeadline(proposal)
      ? { text: undecidedReasonText(proposal.reason), action: '要客户补材料' }
      : { text: undecidedReasonText(proposal.reason) };
  }
  return { text: screenText(proposal.outcome, proposal.screen, proposal.reason) };
}

// ---- 材料 ----

export interface ClaimMaterialLine {
  material: string;
  /** 规则要求的；规则没要、客户自己多寄的为假。 */
  required: boolean;
  /** 还算在手的最近一笔收讫。 */
  inHand?: ClaimReceiptRecord;
  /** 撤销过的几笔，只给人看经过。 */
  revoked: ClaimReceiptRecord[];
}

/** 把规则要的材料与收讫记录并成一张单：规则要的在前，多寄的接在后面。 */
export function claimMaterialLines(checks: readonly ClaimCheckRecord[], receipts: readonly ClaimReceiptRecord[]): ClaimMaterialLine[] {
  const required = checks.find((check) => check.dimension === 'MINIMUM_MATERIALS')?.required ?? [];
  const materials = [...new Set([...required, ...receipts.map((receipt) => receipt.material)])];
  return materials.map((material) => {
    const own = receipts.filter((receipt) => receipt.material === material);
    const standing = own.filter((receipt) => !receipt.revokedAt).sort((left, right) => Date.parse(right.receivedAt) - Date.parse(left.receivedAt));
    return {
      material,
      required: required.includes(material),
      ...(standing[0] ? { inHand: standing[0] } : {}),
      revoked: own.filter((receipt) => receipt.revokedAt),
    };
  });
}

const receiptOutcomeText: Readonly<Record<string, string>> = {
  REGISTERED: '已登记收到。',
  ALREADY_REGISTERED: '这一笔先前已经登过，没有多出一笔。',
  REVOKED: '已撤销这一笔；原来的记录留着，只是不再算收到。',
  ALREADY_REVOKED: '这一笔先前已经撤销过，没有改动。',
};

const receiptRefusalText: Readonly<Record<string, string>> = {
  MATERIAL_MISSING: '没有选材料。',
  TIME_MISSING: '没有填时间。',
  REVOCATION_BEFORE_RECEIPT: '收到的时间晚于现在，撤不了这一笔。',
  RECEIPT_NOT_FOUND: '没有找到这一笔收讫，刷新后再看。',
};

export function claimReceiptText(body: { outcome: string; refusalReason?: string }): string {
  if (body.outcome === 'REFUSED') return `没有保存。${body.refusalReason ? (receiptRefusalText[body.refusalReason] ?? body.refusalReason) : ''}`;
  return receiptOutcomeText[body.outcome] ?? `系统答复 ${body.outcome}。`;
}

// ---- 办理记录 ----

export interface ClaimTimelineEntry {
  at: string;
  title: string;
  /** 依据、理由或凭证。 */
  note?: string;
  by: string;
}

function timelineTitle(record: ClaimHandlingRecord, words: ClaimWords): string {
  switch (record.action) {
    case 'RECORDED_ON_BEHALF':
      return '替客户登记索赔';
    case 'ELIGIBILITY_SCREENED':
      return record.screen === 'AWAITING_SUPPLEMENT' ? '资格审核：材料不齐，等客户补充' : `资格审核：${record.screen ? labelFor(record.screen, claimStageScope) : '已有结果'}`;
    case 'DIMENSION_RULED': {
      const against = (record.against ?? []).map(words.claim);
      return `判断：${claimRulingLabels[record.ruling ?? ''] ?? record.ruling ?? ''}${against.length > 0 ? `（对照 ${listed(against)}）` : ''}`;
    }
    case 'SUPPLEMENT_EXTENDED':
      return `补充期限延到 ${record.deadline ? formatInstant(record.deadline) : '—'}`;
    case 'LIABILITY_CONCLUDED':
      return `责任结论：${record.conclusion ? labelFor(record.conclusion) : '—'}${record.deadline ? `，客户可在 ${formatInstant(record.deadline)} 前申请复核` : ''}`;
    case 'LIABILITY_REVIEWED':
      return `复核：${record.conclusion ? labelFor(record.conclusion) : '—'}`;
    case 'WITHDRAWN_ON_BEHALF':
      return '凭客户的要求撤回';
    default:
      return record.action;
  }
}

const noteLabels: Readonly<Record<string, string>> = {
  RECORDED_ON_BEHALF: '客户原件',
  DIMENSION_RULED: '理由',
  SUPPLEMENT_EXTENDED: '理由',
  LIABILITY_CONCLUDED: '依据',
  LIABILITY_REVIEWED: '依据',
  WITHDRAWN_ON_BEHALF: '客户原件',
};

/**
 * 一路怎么走到这里，新的在前。客户自己经接口提交与撤回不进办理记录，由索赔行上的两个时刻补上；材料收讫与撤销在材料那一段里，
 * 不在这里重复。
 */
export function claimTimeline(
  claim: Pick<ClaimItemRecord, 'batch' | 'submittedAt' | 'withdrawnAt'>,
  records: readonly ClaimHandlingRecord[],
  words: ClaimWords,
): ClaimTimelineEntry[] {
  const entries: ClaimTimelineEntry[] = records.map((record) => ({
    at: record.recordedAt,
    title: timelineTitle(record, words),
    ...(record.note ? { note: `${noteLabels[record.action] ?? '说明'}：${record.note}` } : {}),
    by: words.operator(record.recordedBy),
  }));
  entries.push({ at: claim.submittedAt, title: '客户提出索赔', by: '客户' });
  if (claim.withdrawnAt && !records.some((record) => record.action === 'WITHDRAWN_ON_BEHALF')) {
    entries.push({ at: claim.withdrawnAt, title: '客户撤回索赔', by: '客户' });
  }
  // 登记的时刻总晚于客户提出的时刻；同一时刻的几笔保持登记的先后。
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) => Date.parse(right.entry.at) - Date.parse(left.entry.at) || right.index - left.index)
    .map(({ entry }) => entry);
}

// ---- 登记索赔 ----

export interface ClaimEntryForm {
  contract: string;
  kind: string;
  applicant: string;
  submittedAt: string;
  original: string;
}

export const emptyClaimEntryForm: ClaimEntryForm = { contract: '', kind: '', applicant: '', submittedAt: '', original: '' };

/** 还差什么才能登记；都齐了答 null。逐格对不对由服务端判，这里只拦没填的。 */
export function claimEntryBlockedReason(form: ClaimEntryForm, now: Date): string | null {
  if (form.contract === '') return '请选客户合同。';
  if (form.kind === '') return '请选索赔类型。';
  if (form.applicant.trim() === '') return '请填是谁代客户提的。';
  if (form.submittedAt === '') return '请填客户提出的时间。';
  if (Date.parse(form.submittedAt) > now.getTime()) return '客户提出的时间晚于现在，请核对。';
  if (form.original.trim() === '') return '请填客户原件的编号。';
  return null;
}
