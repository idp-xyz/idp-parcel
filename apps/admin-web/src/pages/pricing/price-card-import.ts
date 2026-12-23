// 导入价卡、批准与发布没发布的价卡时用的词表、排法与判读。逐格问题按表、行、列排，才能对回模板里的那一格。纯函数，node:test 钉着。

import { operatorRefusalSentence, type OperatorRefusalKind } from '../../auth/access-refusal';
import type { ApiResult } from '../catalogue-api';
import { httpRows, type TechnicalRow } from '../../components/TechnicalDetails';
import {
  registrationOutcomeLabels,
  type PriceCardDraftProgressBody,
  type PriceCardDraftReferencePayload,
  type PriceCardPlanReference,
  type PriceCardProblem,
} from './api';
import { labelOf, problemNote } from './presentation';

export const priceCardPreviewOutcomeLabels: Record<string, string> = {
  VALIDATED: '通过，可以存下等批准',
  HAS_PROBLEMS: '有几处要改：照下表逐格改好，再拖一次',
  NOT_ACCEPTED: '读不出这是哪张价卡（方案编号或版本没填），请用模板重新填写',
  DIRECTION_AUTHORIZATION_NOT_PUBLISHED: '引用的定价授权找不到，或还没发布；先到「商业规则」发布它，再检查一次',
  DIRECTION_AUTHORIZATION_EXPIRED_OR_CLOSED: '引用的定价授权已到期或不用了，换一条在用的',
  DIRECTION_AUTHORIZATION_DIRECTION_MISMATCH: '引用的授权不是给这个方向的，换一条对得上的',
  CURRENCY_NOT_ENABLED: '这张价卡的币种还没有启用，或已经停用；先到「基础数据 › 币种」启用，再检查一次',
  CHARGE_CODE_NOT_CATALOGUED: '有费用代码还没登记，登记以后再检查一次',
};

/** 检查答「代码不在目录里」时点名是哪几个码；别的答案答 null。 */
export function uncataloguedChargeCodesText(reading: { outcome: string; uncataloguedChargeCodes?: string[] }): string | null {
  const codes = reading.uncataloguedChargeCodes ?? [];
  if (reading.outcome !== 'CHARGE_CODE_NOT_CATALOGUED' || codes.length === 0) return null;
  return `目录里没有的代码：${codes.join('、')}`;
}

export const priceCardDraftOutcomeLabels: Record<string, string> = {
  DRAFT_SUBMITTED: '已存下，等批准',
  DRAFT_REPLAYED: '同一版、同样的内容早已存过，这次没有变化',
  DRAFT_REVISED: '这一版还没批准，已换成这次上传的内容',
  CONTENT_FIXED: '这一版已经批准，内容不能再改；要改请换一个新版本号',
  DRAFT_WITHDRAWN: '这一版已经撤下，版本号不再使用；要再用请换一个新版本号重新录入',
  NOT_ACCEPTED: '没能存下，请先按检查出来的问题改好',
};

export const priceCardDraftStatusLabels: Record<string, string> = {
  DRAFT: '要改',
  VALIDATED: '等批准',
  APPROVED: '待发布',
  PUBLISHED: '已发布',
  // 总表里 WITHDRAWN 是「已撤回」。价卡这一格的词是「已撤下」，不改总表。
  WITHDRAWN: '已撤下',
};

/**
 * 检查过的那一份能不能存下。逐格有问题的可以先存着；币种没启用、代码不在目录里、授权用不了的不行——服务端存的时候不再核这几样，
 * 存下就成了「等批准」，批完才发现发布不出去。
 */
export function draftSubmittable(preview: ApiResult<{ outcome: string }> | null): boolean {
  return preview?.kind === 'outcome' && ['VALIDATED', 'HAS_PROBLEMS'].includes(preview.body.outcome);
}

/** 按表、行、列排。同一格多条问题保持原顺序，方便对回模板里的那一格。 */
export function sortPriceCardProblems(problems: readonly PriceCardProblem[]): PriceCardProblem[] {
  return problems
    .map((problem, index) => ({ problem, index }))
    .sort((left, right) => {
      const sheet = left.problem.sheet.localeCompare(right.problem.sheet);
      if (sheet !== 0) return sheet;
      if (left.problem.row !== right.problem.row) return left.problem.row - right.problem.row;
      const column = left.problem.column.localeCompare(right.problem.column);
      if (column !== 0) return column;
      return left.index - right.index;
    })
    .map((entry) => entry.problem);
}

// ---- 草稿签（票 price-card-import/06）----

/**
 * 批准口的答案代数（`application.ApprovePriceCardDraftOutcome` 原名），逐格中文。负向各格都是答案不是失败：
 * 审批职责规则没登记、主体相同、授予不足各有各的续办，折成一句「批准失败」会让人以为重试有用。
 */
export const priceCardApprovalOutcomeLabels: Record<string, string> = {
  DRAFT_APPROVED: '已批准，可以发布了',
  NOT_CONFIGURED: '审批规则未配置：贵公司还没设置价卡由谁批准，暂时不能批准。请权限管理员在「设置 › 审批规则 › 价卡发布」登记。',
  NEEDS_ANOTHER_APPROVER: '录入人不能自己批准：按贵公司的审批规则，请换一位同事批准',
  APPROVER_NOT_QUALIFIED: '没有批准权限：请让有价卡审批权限的同事批准',
  DRAFT_NOT_VALIDATED: '这一版检查没通过，不能批准；改好后重新导入',
  DRAFT_ALREADY_APPROVED: '这一版已经批准过了',
  DRAFT_ALREADY_PUBLISHED: '这一版已经发布了',
  DRAFT_WITHDRAWN: '这一版已经撤下，不能再批准',
  DRAFT_CHANGED: '批准时这一版刚被人重新导入替换，这次没有批准；刷新后再看',
  DRAFT_NOT_FOUND: '这一版已经不在了，刷新后再看',
};

/** 发布口的答案代数（`application.PublishPriceCardDraftOutcome` 原名）。登记那一格另按登记答案代数呈现。 */
export const priceCardPublicationOutcomeLabels: Record<string, string> = {
  DRAFT_PUBLISHED: '已发布，新的单就按它算',
  PUBLICATION_NOT_LANDED: '没有发布成功，仍是已批准',
  DRAFT_NOT_APPROVED: '这一版还没批准，不能发布',
  DRAFT_ALREADY_PUBLISHED: '这一版已经发布了',
  DRAFT_WITHDRAWN: '这一版已经撤下，不能发布，也不会进价卡册',
  DRAFT_NOT_FOUND: '这一版已经不在了，刷新后再看',
  ACCEPTANCE_REQUIRED: '发布要以一条有效接受为依据，这次没有带上，仍是已批准',
  CITATION_REJECTED: '所带的依据不是这一版的一条有效接受，没有发布，仍是已批准',
};

/** 撤下口的答案代数（`application.WithdrawPriceCardDraftOutcome` 原名）。 */
export const priceCardWithdrawalOutcomeLabels: Record<string, string> = {
  DRAFT_WITHDRAWN: '已撤下。这一版不能再发布，版本号不再使用；还要用就另起版本号重新录入、重新批准',
  DRAFT_NOT_APPROVED: '这一版还没批准，不能撤下',
  DRAFT_PUBLISHED: '这一版已经发布，撤不下来；不想再用它，就发布新版让它让位',
  NOT_ACCEPTED: '没写原因，或原因里有不能保存的字符，没有撤下',
  DRAFT_CHANGED: '撤下时这一版刚被人动过，这次没有撤下；刷新后再看',
  DRAFT_NOT_FOUND: '这一版已经不在了，刷新后再看',
};

export type PriceCardDraftAction = 'approve' | 'publish' | 'withdraw';

export const priceCardDraftActionLabels: Record<PriceCardDraftAction, string> = {
  approve: '批准',
  publish: '发布',
  withdraw: '撤下',
};

/**
 * 动作只在对应状态出现：已校验才能批准，已批准才能发布；草稿与已发布没有动作。别的状态名（服务端新增一格）同样
 * 不给动作——给错一个按钮比少一个按钮代价大，服务端照样会按它自己的那一格拒。
 */
/** 已校验给批准；已批准同时给发布和撤下。别的状态，包括已撤下，不给动作。 */
export function draftActionsOf(status: string): PriceCardDraftAction[] {
  if (status === 'VALIDATED') return ['approve'];
  if (status === 'APPROVED') return ['publish', 'withdraw'];
  return [];
}

export function draftActionOf(status: string): PriceCardDraftAction | null {
  return draftActionsOf(status)[0] ?? null;
}

/**
 * 撤下原因：去首尾空白后必须还有字，且不含控制字符。空的不受理，页面不发出去。
 * 控制字符的范围与服务端认的那一档对齐：拉丁-1 里的控制字符。
 */
export function withdrawalReason(raw: string): string | null {
  const reason = raw.trim();
  if (reason === '') return null;
  for (const char of reason) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return null;
  }
  return reason;
}

/** 两口的载荷只有草稿引用；租户与批准者在操作者信封里，这里不放任何身份格。 */
export function draftReferencePayload(plan: PriceCardPlanReference): PriceCardDraftReferencePayload {
  return { planId: plan.id, planVersion: plan.version };
}

/** 一次动作的答复。`refused` 多带那一格，页面据它在需要登录时接一颗重新登录。 */
export type DraftActionNote =
  | { tone: 'answered'; text: string; technical: TechnicalRow[] }
  | { tone: 'unconfigured'; text: string }
  | { tone: 'refused'; kind: OperatorRefusalKind; text: string }
  | { tone: 'problem'; text: string; technical: TechnicalRow[] };

/**
 * 答复逐格如实呈现：正文只说中文，发布交给了登记时另接登记那一格的中文；状态码与 outcome 原名进技术详情（改版第一步：
 * 英文枚举不上屏）。未收录的原名原样过线，不归进既有说法。渠道那一格与调用方问题、未形成答案、传输失败各说各的，
 * 不折成一句「失败」。
 */
export function draftActionNoteOf(
  action: PriceCardDraftAction,
  answer: ApiResult<PriceCardDraftProgressBody>,
): DraftActionNote {
  const verb = priceCardDraftActionLabels[action];
  switch (answer.kind) {
    case 'outcome': {
      const labels =
    action === 'approve'
      ? priceCardApprovalOutcomeLabels
      : action === 'publish'
        ? priceCardPublicationOutcomeLabels
        : priceCardWithdrawalOutcomeLabels;
      const { outcome, registration } = answer.body;
      const head = `${verb}：${labelOf(labels, outcome)}`;
      return {
        tone: 'answered',
        text: registration ? `${head}；登记：${labelOf(registrationOutcomeLabels, registration)}` : head,
        technical: [
          { label: 'HTTP 状态', value: String(answer.status) },
          { label: '结果码', value: outcome },
          ...(registration ? [{ label: '登记结果码', value: registration }] : []),
        ],
      };
    }
    case 'unconfigured':
      return {
        tone: 'unconfigured',
        // 渠道未配置是诚实答案（ADR-0055）：部署没设发行方参数时如实拒绝，重试不会变。
        text: `${verb}：访问通道尚未配置（403），这次没有${verb}；重试也不会变，请管理员先配置访问通道。`,
      };
    case 'loginRequired':
    case 'notGranted':
      return { tone: 'refused', kind: answer.kind, text: operatorRefusalSentence(answer.kind, verb) };
    case 'callerProblem':
      return {
        tone: 'problem',
        text: `没能${verb}：${problemNote(answer.code)}${answer.detail ? ` 原因：${answer.detail}` : ''}`,
        technical: httpRows(answer.status, answer.code),
      };
    case 'noAnswer':
      return {
        tone: 'problem',
        text: `这次${verb}没处理完${action === 'publish' ? '，发没发布成功还不确定' : ''}：${problemNote(answer.code)}`,
        technical: httpRows(answer.status, answer.code),
      };
    case 'transport':
      return { tone: 'problem', text: `没能${verb}：没有连上服务，检查网络后再试一次。`, technical: [] };
  }
}
