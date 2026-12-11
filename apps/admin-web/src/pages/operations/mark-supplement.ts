// 待识别实物的「补录号码」：能不能补、补录一格怎么写、补录答复怎么读（补录货物上的号码）。
//
// 单独成模块的理由同 identity-recheck：最容易错的是把「这次没补录」的几格（同号已补过、这一版已补过别的号、指名的已被接续）读成
// 失败或读成补上了，以及把「补了仍认不出」读成白补——补录的号已经留在册上，日后这个号对上包裹时系统会自动再认。判读是纯函数，
// 拿 node:test 钉住。

import { shortPrincipalRef } from '../../components/principal-ref';
import type { MarkSupplementResponseBody } from './mark-supplement-api';
import { deliveryScopeCheckCellOf } from './delivery-scope-check';
import { conflictReleasableByRecheck, identityConflictCauseShortOf } from './identity-conflict-cause';
import { labelOf, receptionKindLabels } from './presentation';
import type { UnidentifiedItemRecord } from './records-api';

/** 补录口结果代数（application SupplementOutcome）。 */
export const markSupplementOutcomeLabels: Record<string, string> = {
  INTAKE_FORMED: '按补录的号认出来了——追加一版节点收寄已形成',
  IDENTITY_CONFLICT: '按补录的号是身份冲突——追加冲突版',
  STILL_PENDING_IDENTIFICATION: '补录的号已记下，此刻仍认不出——追加一版待识别 · 已核对',
  EXISTING_RESULT: '这一版已有后续判断——这次没有补录',
  SUPPLEMENT_CONFLICT: '这一版已补录过另一个号——这次没有补录',
  IDENTITY_CONFLICT_RECORDED: '不补录：这一件记着身份冲突',
  SOURCE_NOT_PRESERVED: '不补录：来源未保全',
  NOT_PENDING_IDENTIFICATION: '不补录：指名的那一版不是待识别实物',
};

/** 「补录号码」此刻能不能发起；不能时带一句为什么，页面照列，不让人去填一张必然答「不补录」的表。 */
export type SupplementAvailability =
  | { kind: 'available'; judgmentVersion: string }
  | { kind: 'unavailable'; reason: string };

/**
 * 补录对象与重核对象同一组条件：记身份冲突的只经处置解除（来由只因歧义信号的例外），来源未保全的没有来源文档可随之保全补录，已被
 * 接续的不是当前有效版本——补录要接在当前有效那一版之后。服务端照样逐条判，页面先说清楚。
 */
export function markSupplementAvailabilityOf(record: UnidentifiedItemRecord): SupplementAvailability {
  if (record.identityConflict && !conflictReleasableByRecheck(record)) {
    const cause = identityConflictCauseShortOf(record.identityConflictCause);
    return { kind: 'unavailable', reason: `记身份冲突（${cause}），补录号码解不开，只经下方「处置」解除` };
  }
  if (!record.sourcePreserved) return { kind: 'unavailable', reason: '来源未保全，补录的号无处随来源保全' };
  if (record.succeededBy) return { kind: 'unavailable', reason: `已被 ${record.succeededBy} 接续：对当前有效那一版补录` };
  if (!record.judgmentVersion) return { kind: 'unavailable', reason: '没有判断版本，无从指名' };
  return { kind: 'available', judgmentVersion: record.judgmentVersion };
}

/** 「补录的号」一格：号、补录人与所凭依据；没补录过是空的。 */
export function markSupplementCellOf(record: Pick<UnidentifiedItemRecord, 'markSupplement'>): string {
  const supplement = record.markSupplement;
  if (!supplement) return '';
  return `${supplement.mark}（${shortPrincipalRef(supplement.recordedBy)} 补录，依据 ${supplement.basis}）`;
}

/** 补录答复的呈现，形状同重核答复：`landed` 只在追加了一版时为真，页面据此重读列表。 */
export interface SupplementNote {
  tone: 'answered' | 'refused';
  landed: boolean;
  headline: string;
  details: string[];
}

/** 补录答复怎么读。`submittedMark` 是这次填的号，用来分开「同一个号补过了」与「指名的那一版已被接续」。 */
export function describeMarkSupplementAnswer(body: MarkSupplementResponseBody, submittedMark: string): SupplementNote {
  const headline = labelOf(markSupplementOutcomeLabels, body.outcome);
  const supplemented = `被补录的那一版 ${body.supplementedVersion}`;
  const appended = body.judgmentVersion ?? '—';
  const candidates = (body.candidates ?? []).join('、') || '—';
  const current = `当前有效版本 ${body.currentVersion ?? '—'}（${labelOf(receptionKindLabels, body.recordedOutcome ?? '')}）`;
  switch (body.outcome) {
    case 'INTAKE_FORMED':
      return {
        tone: 'answered',
        landed: true,
        headline,
        details: [
          `新版本 ${appended} 接续${supplemented}，关联包裹 ${body.association ?? '—'}`,
          '业务时间沿用原收寄时刻，控制起点不另起；原待识别记录与原样扫到的号照留',
          `交付范围核对：${deliveryScopeCheckCellOf(body)}`,
          '收寄结果已随新版本送出，这件包裹从此按已收寄跟进',
        ],
      };
    case 'IDENTITY_CONFLICT':
      return {
        tone: 'answered',
        landed: true,
        headline,
        details: [
          `冲突版 ${appended} 接续${supplemented}，候选 ${candidates}（${identityConflictCauseShortOf(body.identityConflictCause)}）`,
          '身份冲突暂停方向性作业；用下方「处置」指定一件或确认都不是。',
        ],
      };
    case 'STILL_PENDING_IDENTIFICATION':
      return {
        tone: 'answered',
        landed: true,
        headline,
        details: [
          `新版本 ${appended} 接续${supplemented}，补录的号 ${body.markSupplement?.mark ?? submittedMark} 已记在册上`,
          (body.candidates ?? []).length === 0
            ? '系统里此刻仍没有用这个号的包裹：再对一遍货上的号；客户日后补报这个号、或面单出来之后，系统会按这个号自动再认一次'
            : `对上候选 ${candidates}，但交付范围核对：${deliveryScopeCheckCellOf(body)}——把这件货归入一张开放的送站交接单、绑定确认后，系统会自动再核对`,
        ],
      };
    case 'EXISTING_RESULT':
      return {
        tone: 'answered',
        landed: false,
        headline,
        details:
          body.markSupplement?.mark === submittedMark.trim()
            ? ['同一个号已经补录过，这次没有再追加', current]
            : [`指名的那一版已被接续，${current}`, '刷新列表，看过当前有效那一版再决定要不要补'],
      };
    case 'SUPPLEMENT_CONFLICT':
      return {
        tone: 'answered',
        landed: false,
        headline,
        details: [
          `这一版已补录过 ${body.markSupplement?.mark ?? '—'}${body.markSupplement ? `（${shortPrincipalRef(body.markSupplement.recordedBy)} 补录）` : ''}`,
          `同一版只接一次补录；要改成别的号，刷新列表后对当前有效那一版（${body.currentVersion ?? '—'} 之后）再补`,
        ],
      };
    case 'IDENTITY_CONFLICT_RECORDED':
      return {
        tone: 'answered',
        landed: false,
        headline,
        details: [`这一件记着身份冲突（${identityConflictCauseShortOf(body.identityConflictCause)}）；只经下方「处置」解除，补录号码解不开`],
      };
    case 'SOURCE_NOT_PRESERVED':
      return { tone: 'answered', landed: false, headline, details: ['这一行落在来源保全之前，没有来源文档可随之保全补录'] };
    case 'NOT_PENDING_IDENTIFICATION':
      return { tone: 'answered', landed: false, headline, details: ['指名的那一版已是节点收寄或别的判断，不是待识别实物'] };
    default:
      // 未收录的 outcome 原样示出，理由同重核答复。
      return { tone: 'refused', landed: false, headline, details: [] };
  }
}

/** problem+json 错误码的中文说明：补录特有的两格先说，其余同重核口。 */
export function markSupplementProblemNote(code: string, fallback: (code: string) => string): string {
  switch (code) {
    case 'MALFORMED_REQUEST':
      return '货上的号或所凭依据没填（只有空格也算没填），这次什么都没有补录。';
    case 'NO_ANSWER_FORMED':
      return '系统暂时没能核对这个号（查不到包裹身份，或保存失败），这次什么都没有补录；请稍后重试。';
    default:
      return fallback(code);
  }
}

/** 提交前的自查：号去两端空格后不能是空的，所凭依据不能只有空格。 */
export function markSupplementDraftProblem(mark: string, basis: string): string | null {
  if (mark.trim() === '') return '填货上的号：客户件号、跟踪号（渠道面单上的号）或平台箱标号';
  if (basis.trim() === '') return '填所凭依据：照着补的那张单据、照片或与交货人核对记录的编号';
  return null;
}
