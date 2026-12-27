// 供应商账单按金额范围审核的判读（ADR-0357 决定二至五）：一行上还有哪几段没审、争议还剩哪几段没解、还能通过多少、标识怎么定、
// 答复那一句。纯函数，node:test 直接跑；人给的结果怎么拆成一段一段在 pages/supplier-bills 的 supplier-bills-audit.ts。
//
// 范围按最小币单位的整数、左闭右开记位置（服务端的 [rangeFrom, rangeTo)）。金额全程用 bigint，不经浮点；服务端照样判范围、已匹配
// 金额与上限。

import { withNotAcceptedTail } from '../../components/registration/answer-rows';
import { documentNumberAbsenceNote, documentNumberTooLongNote, numberingCollisionNote } from '../../vocabulary/document-numbering';
import { labelFor } from '../../vocabulary/status';
import { operatorSubjectOf } from '../operator-access/operator-names';

/** 审核结果的三种字面（领域 AuditVerdict）。 */
export type AuditVerdict = 'PASSED' | 'DISPUTED' | 'REJECTED';

/** 审核结果的界面词所在的那本用语词典分册（vocabulary/status.ts 的 scopedStatusVocabulary）。 */
export const auditVerdictScope = 'supplier-bill-audit';

/** 审核结果的界面词，取用语词典那一本分册，不在页内另写一份。 */
export function verdictLabel(verdict: AuditVerdict): string {
  return labelFor(verdict, auditVerdictScope);
}

/** 一行上的一份审核决定，读口逐字给（GET /settlement-supplier-bill-lines 各行的 decisions）。 */
export interface LineAuditDecision {
  decision: string;
  verdict: AuditVerdict;
  rangeFrom: string;
  rangeTo: string;
  resolvesDispute?: string;
}

export interface MinorRange {
  from: bigint;
  to: bigint;
}

const spanOf = (decision: Pick<LineAuditDecision, 'rangeFrom' | 'rangeTo'>): MinorRange => ({
  from: BigInt(decision.rangeFrom),
  to: BigInt(decision.rangeTo),
});

/** outer 里扣掉 taken 之后还空着的各段，按位置排。 */
export function freeRanges(outer: MinorRange, taken: readonly MinorRange[]): MinorRange[] {
  const sorted = [...taken].sort((left, right) => (left.from < right.from ? -1 : left.from > right.from ? 1 : 0));
  const free: MinorRange[] = [];
  let cursor = outer.from;
  for (const range of sorted) {
    const from = range.from > outer.from ? range.from : outer.from;
    const to = range.to < outer.to ? range.to : outer.to;
    if (to <= from) continue;
    if (from > cursor) free.push({ from: cursor, to: from });
    if (to > cursor) cursor = to;
  }
  if (cursor < outer.to) free.push({ from: cursor, to: outer.to });
  return free;
}

export const totalOf = (ranges: readonly MinorRange[]): bigint => ranges.reduce((sum, range) => sum + (range.to - range.from), 0n);

/** 一行上还没有任何结果的各段：主张金额里扣掉直接给的各段（再审落在争议里，不另占）。 */
export function undecidedRanges(claimedAmount: string, decisions: readonly LineAuditDecision[]): MinorRange[] {
  return freeRanges(
    { from: 0n, to: BigInt(claimedAmount) },
    decisions.filter((decision) => !decision.resolvesDispute).map(spanOf),
  );
}

export interface OpenDispute {
  dispute: LineAuditDecision;
  /** 这段争议里还没被再审覆盖的各段。 */
  open: MinorRange[];
}

/** 还没解完的争议：直接给的争议里扣掉点名它的各份再审，剩下的不空就还在争议中。 */
export function openDisputes(decisions: readonly LineAuditDecision[]): OpenDispute[] {
  return decisions
    .filter((decision) => decision.verdict === 'DISPUTED' && !decision.resolvesDispute)
    .map((dispute) => ({
      dispute,
      open: freeRanges(
        spanOf(dispute),
        decisions.filter((decision) => decision.resolvesDispute === dispute.decision).map(spanOf),
      ),
    }))
    .filter((entry) => entry.open.length > 0);
}

/** 这一行还能通过多少：已匹配金额减去已通过的（不小于零）。 */
export function passHeadroom(matchedAmount: string, decisions: readonly LineAuditDecision[]): bigint {
  const passed = decisions
    .filter((decision) => decision.verdict === 'PASSED')
    .reduce((sum, decision) => sum + (BigInt(decision.rangeTo) - BigInt(decision.rangeFrom)), 0n);
  const headroom = BigInt(matchedAmount) - passed;
  return headroom > 0n ? headroom : 0n;
}

// —— 载荷 ——

/** 审核口新形载荷的一份（ADR-0357 决定五）。 */
export interface RangedAuditPayload {
  claim: string;
  version: string;
  line: string;
  decision: string;
  verdict: AuditVerdict;
  rangeFrom: string;
  rangeTo: string;
  basis?: string;
  resolvesDispute?: string;
}

// —— 标识 ——

function stampOf(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
}

const tail = (random: string) => random.replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase();

/**
 * 审核决定标识，页面在这一段第一次提交前定下：网络重发落回同一份决定。通过时它就是所形成审核应付的标识（ADR-0357 决定三），前缀
 * 不与应付单号默认的 `AP-` 相同，技术详情里两串好分。
 */
export function newAuditDecisionId(now: Date, random: string): string {
  return `AUDIT-${stampOf(now)}-${tail(random)}`;
}

/**
 * 主张标识，页面在第一次提交前定下：内部标识与幂等键，不再编进供应商账单号（ADR-0357 决定一）。同一家供应商的同一张账单录两次
 * 由服务端按账单号查重，答「账单号冲突」并带出已登记的那份。
 */
export function newClaimId(now: Date, random: string): string {
  return `BILL-${stampOf(now)}-${tail(random)}`;
}

// —— 答复那一句 ——

/** 审核口答复里本页要说的几格（POST /settlement-supplier-bill-audits，ADR-0357 决定五）。 */
export interface RangedAuditAnswer {
  outcome: string;
  decision?: string;
  verdict?: string;
  rangeFrom?: string;
  rangeTo?: string;
  resolvesDispute?: string;
  payable?: string;
  documentNumber?: string;
  documentNumberAbsence?: string;
  documentType?: string;
  amount?: string;
  currency?: string;
  matchedAmount?: string;
  passedAmount?: string;
  expectedAmount?: string;
  expectedPassedAmount?: string;
  undecidedReason?: string;
  /** 只在 ACTOR_NOT_AUDITOR 时有：审核授权上登的那位操作者「发行方#sub」。 */
  registeredAuditor?: string;
  /** 只在 AUDIT_MUST_ESCALATE 时有：超过升级金额的行由谁再批；还没登时缺席。 */
  escalationApprover?: string;
  /** 只在 SOURCE_NOT_ACCEPTED 时有：后端说的哪一格不成立、为什么，原样示出。 */
  cause?: string;
  field?: string;
}

/** 审核答复里这几格说明库上刚落了一份决定或本来就有：重读这张账单（与应付册）。 */
export const rangedAuditSettled = new Set(['PAYABLE_FORMED', 'EXISTING_PAYABLE', 'DISPUTE_RECORDED', 'REJECTION_RECORDED', 'EXISTING_DECISION']);

const undecidedWords: Record<string, string> = {
  AUDIT_AUTHORITY_UNCONFIGURED: '这家的账单由谁审还没登',
  PAYABLE_ACCOUNT_UNCONFIGURED: '付给这家的应付账户还没登',
  AUDIT_ESCALATION_UNCONFIGURED: '这家的升级金额还没定',
  // 早先登成角色名或工号的那一行：后端比不了点下提交的是不是他。重登一条会换掉旧行。
  AUDIT_AUTHORITY_NOT_OPERATOR: '审核人登的不是系统里的操作者，要照操作者重登',
};

/** 未受理点名的那一格在审核表上的名字。 */
const auditFieldLabels: Record<string, string> = { line: '账单行', decision: '审核标识', resolvesDispute: '所解的争议' };

/** 审核口答复的那一句。money 是页面的金额写法，operatorName 把操作者标识说成人名，都由调用方交进来，本文件不引 tsx。 */
export function rangedAuditAnswerText(
  body: RangedAuditAnswer,
  currency: string,
  money: (amount: string, currency: string) => string = (amount, unit) => `${amount} ${unit}`,
  operatorName: (operator: string) => string = operatorSubjectOf,
): string {
  const payable = () => {
    const label = body.documentNumber ?? body.payable ?? '';
    const note = !body.documentNumber && body.documentNumberAbsence ? documentNumberAbsenceNote(body.documentNumberAbsence) : undefined;
    return note ? `${label}（${note}）` : label;
  };
  switch (body.outcome) {
    case 'PAYABLE_FORMED':
      return `形成应付 ${payable()}${body.amount ? `，${money(body.amount, body.currency ?? currency)}` : ''}`;
    case 'EXISTING_PAYABLE':
      return `刚才那次已经通过了，应付 ${payable()}`;
    case 'DISPUTE_RECORDED':
      return '记成争议了，先不付；和供应商核实以后再审';
    case 'REJECTION_RECORDED':
      return '拒绝了，不付；供应商还要收，得另开追加账单';
    case 'EXISTING_DECISION':
      return '刚才那次已经定好了';
    case 'PAYABLE_CONFLICT':
    case 'DECISION_CONFLICT':
      return '没有定上：同一次提交的内容变过了。关掉再打开这张账单审';
    case 'RANGE_ALREADY_DECIDED':
      return '没有定上：这一段刚有人定过了。关掉再打开，看现在定成了什么';
    case 'LINE_NOT_AUDITABLE':
      return `没有通过：${body.matchedAmount !== undefined ? `这一行最多付 ${money(body.matchedAmount, currency)}${body.passedAmount && body.passedAmount !== '0' ? `，已经通过 ${money(body.passedAmount, currency)}` : ''}` : '这一行能付的已经用完'}。多出来的只能争议或拒绝；真要多付，先把成本改对，再登更正版来审`;
    case 'EXPECTED_COST_EXCEEDED': {
      const bound = body.expectedAmount !== undefined && body.expectedPassedAmount !== undefined ? `这笔成本一共 ${money(body.expectedAmount, currency)}，各张账单上已经通过 ${money(body.expectedPassedAmount, currency)}` : '别的账单上已经凭这笔成本通过了';
      return `没有通过：${bound}，再付就超了。多半是同一笔钱开了两次账单，记争议或拒绝；真是另一笔钱，先登一笔成本，再登更正版来审`;
    }
    case 'ACTOR_NOT_AUDITOR':
      return `没有定上：付还是不付，只由登记的审核人${body.registeredAuditor ? `（${operatorName(body.registeredAuditor)}）` : ''}定，超过升级金额的由再批的人定；挂争议不限`;
    case 'AUDIT_MUST_ESCALATE':
      return `没有形成应付：这一行超过了升级金额，要付得由${body.escalationApprover ? ` ${operatorName(body.escalationApprover)} 再批` : '再批的人定，还没定是谁。到「结算参数 › 供应商」里定'}`;
    case 'SOURCE_NOT_ACCEPTED':
      return withNotAcceptedTail('没有定上：没有找到这一行，或者这一段不在这一行里。关掉再打开这张账单审。', body, auditFieldLabels);
    case 'AUDIT_UNDECIDED': {
      const reason = body.undecidedReason ? undecidedWords[body.undecidedReason] : undefined;
      return reason ? `没有定上：${reason}。到「结算参数」里登好再审` : '没有定上：系统这一次没有答出结果，过一会儿再按一次';
    }
    case 'NUMBERING_RULE_COLLISION':
      return numberingCollisionNote(body.documentType);
    case 'DOCUMENT_NUMBER_TOO_LONG':
      return documentNumberTooLongNote(body.documentType);
    default:
      return `系统答复 ${body.outcome}。`;
  }
}
