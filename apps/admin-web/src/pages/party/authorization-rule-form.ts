// 授权规则发布表单的纯逻辑（票 admin-write-faces/17）：草稿形状、草稿 → 载荷、表单认领的 JSON 路径、请求方下拉的选项
// 来源判读。全部是纯函数，node:test 钉着；组件 AuthorizationRulePublicationForm.tsx 只负责摆。写法照 customer-contract-form.ts。
//
// **本文件不算摘要、不裁任何门、不判领域规则**（伞票 07 硬句）。取消授权目录一行两格（请求方 / 规则引用）照草稿原样送
// 上去：没选请求方、没填规则、同一请求方写了两行、一行都没有——都由服务端答（逐格问题或预览上的`未受理`带成因），
// 表单不代判也不静默补齐、不给默认不预选。请求方与授权动作的封闭集从服务端词表读口取（票 20），这里没有任何一份内置的码。
//
// 一版的正文只带一样：取消授权目录，或一条授予（服务端同一条规矩，两样都带在预览上答`未受理`）。草稿里两样都留着，
// 换来换去不丢已填的格；送出时只送选中的那一样。

import { isOperatorRefusal, type OperatorRefusal } from '../../auth/access-refusal';
import type { ApiResult } from '../catalogue-api';
import { currentDisplayTimeZone } from '../moment';
import type { AuthorizationRuleRecord } from './api';
import {
  vocabularyOptions,
  type CommercialPublicationPayload,
  type PublicationVocabularyResponseBody,
  type VocabularyOption,
  type VocabularySetRecord,
} from './publication-draft-api';
import { wallMomentOf, wallMomentProblem } from './publication-form-shared';

/** 目录的一行草稿：`party` 是请求方原词（`''` = 还没选），`rule` 是规则引用串。 */
export interface CancellationRowDraft {
  party: string;
  rule: string;
}

/** 授予一节的草稿：`action` 是授权动作原词（`''` = 还没选），其余是引用串与本地墙钟。 */
export interface AuthorityGrantDraft {
  action: string;
  legalEntity: string;
  level: string;
  scope: string;
  effectiveStartsAt: string;
  effectiveEndsAt: string;
}

/** 这一版的正文声明哪一样。 */
export type AuthorizationRuleBodyChoice = 'cancellation' | 'grant';

export interface AuthorizationRuleDraft {
  objectId: string;
  version: string;
  scope: string;
  effectiveStartsAt: string;
  effectiveEndsAt: string;
  /** 壳上指名的价格政策对象标识。空即不指名。不进内容摘要。 */
  pricePolicy: string;
  body: AuthorizationRuleBodyChoice;
  rows: CancellationRowDraft[];
  grant: AuthorityGrantDraft;
}

export function emptyCancellationRowDraft(): CancellationRowDraft {
  return { party: '', rule: '' };
}

export function emptyAuthorityGrantDraft(): AuthorityGrantDraft {
  return { action: '', legalEntity: '', level: '', scope: '', effectiveStartsAt: '', effectiveEndsAt: '' };
}

export function emptyAuthorizationRuleDraft(): AuthorizationRuleDraft {
  return {
    objectId: '',
    version: '',
    scope: '',
    effectiveStartsAt: '',
    effectiveEndsAt: '',
    pricePolicy: '',
    body: 'cancellation',
    rows: [emptyCancellationRowDraft()],
    grant: emptyAuthorityGrantDraft(),
  };
}

/**
 * 「照版本信息填」：把壳上的适用范围与生效区间抄进授予一节。是操作者点了才抄的一次动作，不是默认值——授予的范围要
 * 对上客户账户接单依据上登记的那个范围，与这一版的适用范围不一定是同一个。
 */
export function grantWithShellRange(draft: AuthorizationRuleDraft): AuthorityGrantDraft {
  return {
    ...draft.grant,
    scope: draft.scope,
    effectiveStartsAt: draft.effectiveStartsAt,
    effectiveEndsAt: draft.effectiveEndsAt,
  };
}

/**
 * 「基于此版本发新版本」的预填（票 party-commercial-uiux/14）：同一个规则对象，适用范围与取消授权目录的每一行
 * （请求方 × 规则引用）按目录原序照抄，指名的价格政策也照抄——漏了它，新版就不再给价卡授权；版本号与两个生效区间的格一律留空——版本号要人起，抄上一版的区间会让新旧两版重叠。
 * 记录上没有目录行（未声明目录，或响应里一行都没有）时不凭空造行，保留空草稿那一行空行让人填：目录至少要有一行，
 * 填什么不是这里能替人定的。带授予的版本照抄动作、责任法人、等级与范围，授予的区间同样留空。
 */
export function authorizationRuleDraftFromRecord(record: AuthorizationRuleRecord): AuthorizationRuleDraft {
  const rows: CancellationRowDraft[] = record.cancellationAuthorities.map((authority) => ({
    party: authority.party,
    rule: authority.ruleReference,
  }));
  const grant = record.authorityGrant;
  return {
    ...emptyAuthorizationRuleDraft(),
    objectId: record.objectId,
    scope: record.scope,
    pricePolicy: record.pricePolicy ?? '',
    ...(rows.length > 0 ? { rows } : {}),
    ...(grant
      ? {
          body: 'grant' as const,
          grant: {
            ...emptyAuthorityGrantDraft(),
            action: grant.action,
            legalEntity: grant.legalEntity,
            level: grant.level,
            scope: grant.scope,
          },
        }
      : {}),
  };
}

/** 行里有没有人写过字。两格都空的行不算声明，整节因此可以留空。 */
function cancellationRowTouched(row: CancellationRowDraft): boolean {
  return row.party.trim() !== '' || row.rule.trim() !== '';
}

/**
 * 草稿 → 载荷。可缺的壳格留空即不进载荷（Go 侧 omitempty 同义）。取消目录整节没人写过就不出这一节——
 * 那是未声明，不是送一个空数组让服务端当成缺件。只要有一行写了字，行照原样送，空格与同一请求方两行由服务端点名。
 * 价格政策写在壳上的指名引用，不进正文。时刻格是日期时间控件交出的本地墙钟，按显示时区换成 UTC
 * （wallMomentOf）。载荷里没有身份也没有摘要。
 *
 * 选了授予就只送授予一节，空着的格照送、由服务端逐格点名；目录那几行留在草稿里不送。
 */
export function payloadOf(
  draft: AuthorizationRuleDraft,
  timeZone: string = currentDisplayTimeZone(),
): CommercialPublicationPayload {
  const payload: CommercialPublicationPayload = {
    kind: 'AUTHORIZATION_RULE',
    objectId: draft.objectId,
    version: draft.version,
    scope: draft.scope,
    effectiveStartsAt: wallMomentOf(draft.effectiveStartsAt, timeZone),
  };
  if (draft.effectiveEndsAt.trim() !== '') payload.effectiveEndsAt = wallMomentOf(draft.effectiveEndsAt, timeZone);
  if (draft.body === 'grant') {
    const grant = draft.grant;
    payload.authorizationRule = {
      authorityGrant: {
        action: grant.action,
        legalEntity: grant.legalEntity,
        level: grant.level,
        scope: grant.scope,
        effectiveStartsAt: wallMomentOf(grant.effectiveStartsAt, timeZone),
        ...(grant.effectiveEndsAt.trim() !== '' ? { effectiveEndsAt: wallMomentOf(grant.effectiveEndsAt, timeZone) } : {}),
      },
    };
  } else if (draft.rows.some(cancellationRowTouched)) {
    payload.authorizationRule = {
      cancellationAuthority: draft.rows.map((row) => ({ party: row.party, rule: row.rule })),
    };
  }
  const pricePolicy = draft.pricePolicy.trim();
  if (pricePolicy !== '') payload.references = { PRICE_RULE: pricePolicy };
  return payload;
}

const grantBase = 'authorizationRule.authorityGrant';

/**
 * 本地组不出载荷的格，按 JSON 路径归组；空对象即可送预览。**只有时刻格**：墙钟换不成时刻就没有那一格可送，这不是
 * 校验——空着照送，由服务端点名。
 */
export function authorizationRuleLocalProblems(
  draft: AuthorizationRuleDraft,
  timeZone: string = currentDisplayTimeZone(),
): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  const moments: [string, string][] = [
    ['effectiveStartsAt', draft.effectiveStartsAt],
    ['effectiveEndsAt', draft.effectiveEndsAt],
  ];
  if (draft.body === 'grant') {
    moments.push([`${grantBase}.effectiveStartsAt`, draft.grant.effectiveStartsAt], [`${grantBase}.effectiveEndsAt`, draft.grant.effectiveEndsAt]);
  }
  for (const [path, raw] of moments) {
    const moment = wallMomentProblem(raw, timeZone);
    if (moment !== null) problems[path] = [moment];
  }
  return problems;
}

const shellPaths = ['objectId', 'version', 'scope', 'effectiveStartsAt', 'effectiveEndsAt'] as const;
const grantPaths = [grantBase, ...['action', 'legalEntity', 'level', 'scope', 'effectiveStartsAt', 'effectiveEndsAt'].map((key) => `${grantBase}.${key}`)];

/** 正文那一节的路径：选了哪一样就只有哪一样的格在页上。 */
function bodyPaths(draft: AuthorizationRuleDraft): string[] {
  if (draft.body === 'grant') return [...grantPaths];
  const paths = ['authorizationRule.cancellationAuthority'];
  draft.rows.forEach((_, index) => {
    const row = `authorizationRule.cancellationAuthority[${index}]`;
    paths.push(row, `${row}.party`, `${row}.rule`);
  });
  return paths;
}

/**
 * 表单渲染了哪几条 JSON 路径（流程组件把服务端点名的其余路径单独列出）。目录按行数长：服务端对整行与行里每一格
 * 都可能点名。
 */
export function authorizationRuleFieldPaths(draft: AuthorizationRuleDraft): string[] {
  return [...shellPaths, 'references.PRICE_RULE', 'authorizationRule', ...bodyPaths(draft)];
}

/**
 * 组件里显 Problems 的路径表（票 22 判据 3），按 AuthorizationRulePublicationForm 的 JSX 逐处抄：壳五格各一 Field；
 * 正文根 `authorizationRule` 一处 Problems 挂在「这一版声明什么」下；选目录时目录根一处 Problems 挂在目录节标题下，
 * 每行 RowFrame 显行本身，行里两格各一 Field；选授予时授予根一处 Problems 挂在授予节标题下，五格各一 Field（动作是
 * VocabularySelect、责任法人是 ReferencePicker、范围是 ScopePicker、两个时刻是 WallTimeField，都自带 Field）。与上面的
 * 认领表由 publication-form-rendered-paths.test.ts 比对——改 JSX 里的 path 要同步改这里，改认领表要先在 JSX 里找到显它的地方。
 */
export function authorizationRuleRenderedPaths(draft: AuthorizationRuleDraft): string[] {
  return [...shellPaths, 'references.PRICE_RULE', 'authorizationRule', ...bodyPaths(draft)];
}

/** 词表答复里授权动作那一集；没有这一集答 null（与空数组分开，见 VocabularySelect）。 */
export function actionCodesOf(sets: readonly VocabularySetRecord[]): string[] | null {
  return sets.find((set) => set.name === 'action')?.codes ?? null;
}

/**
 * 请求方下拉的选项来源，由词表读口的答复判读：读到了就是服务端码 × 本页中文词表（vocabularyOptions，集外原样）；
 * 403 是可辨的「未配置」——下拉显占位、不内置任何码顶替；需要登录与没有授予同样可辨、各成一格（票 operator-channel/07），
 * 续办不同；别的失败与「答复里没有 `party` 集」都是读不到，同样只显占位。
 * 选项里没有任何一项带「选中」：不给默认、不预选归表单硬句。
 */
export type PartyOptionsState =
  | { kind: 'loading' }
  | { kind: 'options'; options: VocabularyOption[] }
  | { kind: 'unconfigured' }
  | OperatorRefusal
  | { kind: 'unavailable' };

export function partyOptionsOf(
  answer: ApiResult<PublicationVocabularyResponseBody> | null,
  labels: Record<string, string>,
): PartyOptionsState {
  if (answer === null) return { kind: 'loading' };
  if (answer.kind === 'unconfigured') return { kind: 'unconfigured' };
  if (isOperatorRefusal(answer)) return { kind: answer.kind };
  if (answer.kind !== 'outcome') return { kind: 'unavailable' };
  const party = answer.body.sets.find((set) => set.name === 'party');
  if (!party) return { kind: 'unavailable' };
  return { kind: 'options', options: vocabularyOptions(party.codes, labels) };
}
