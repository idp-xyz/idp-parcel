// 清关单页各张表单填的是什么、哪一格没填对、送出去的是哪一份（纯函数，node:test 直接跑）。

import { good, read, unread, type ShipmentJob } from '../shipment-request/shipment-draft';
import { closeAdmission, registerCustomsConfiguration, type AdmissionJudgementBody, type DeclarationUnitBody, type ExternalResultBody } from './api';
import { roleMissing, type EstablishDraft, type RoleDraft } from './case-establish';
import { settled, type CloseItem, type CloseState } from './case-plan';
import { admissionClosureNote } from './admission-closure';
import { decisionStep, resultEntry, type Step } from './case-run';
import { sourceText } from './case-words';

type Issues<Field extends string> = Partial<Record<Field, string>>;
/** 只留有话的那几格。 */
const only = <Field extends string>(issues: Record<Field, string | false | undefined>): Issues<Field> => Object.fromEntries(Object.entries(issues).filter(([, issue]) => issue)) as Issues<Field>;
const past = (value: string, now: number, what: string): string | undefined => {
  if (!value) return `填${what}`;
  const at = Date.parse(value);
  return Number.isNaN(at) ? '时间没填全' : at > now + 60_000 ? '不能晚于现在' : undefined;
};

// ── 建单 ──

export function establishIssues({ jurisdiction, direction, procedure, obligation, parcels, roles }: EstablishDraft) {
  return only({
    jurisdiction: !jurisdiction.trim() && '填报给哪个海关辖区',
    direction: !direction && '选出口还是进口',
    procedure: !procedure.trim() && '填怎么报',
    obligation: !obligation.trim() && '填这一次申报叫什么',
    parcels: !parcels.length && '至少一件',
    roles: (!roles.length || roles.some(roleMissing)) && '每一行的角色、哪一家、凭什么都要填',
  });
}
export const roleIssue = (role: RoleDraft) => only({ role: !role.role.trim() && '填角色', party: !role.party.trim() && '填哪一家', authority: !role.authority.trim() && '填凭什么' });

// ── 录一条海关答复 ──

export interface ResultDraft {
  layer: string;
  /** 放行到什么程度；只在放行时填。 */
  kind: string;
  condition: string;
  role: string;
  number: string;
  said: string;
  at: string;
  original: string;
}
export const blankResult: ResultDraft = { layer: '', kind: '', condition: '', role: '', number: '', said: '', at: '', original: '' };
/** 更正哪一条：先照它原来的写，人改要改的。 */
export function resultDraftOf(result: ExternalResultBody): ResultDraft {
  return {
    layer: result.layer ?? '',
    kind: result.release?.kind ?? '',
    condition: result.release?.condition ?? '',
    role: result.role ?? '',
    number: '',
    said: result.rawSemantics ?? '',
    at: result.occurredAt ?? '',
    original: '',
  };
}
export function resultIssues(draft: ResultDraft, now: number, correct?: ExternalResultBody) {
  const before = correct ? resultDraftOf(correct) : null;
  const same = before && (['layer', 'kind', 'condition', 'role', 'said', 'at'] as const).every((field) => before[field].trim() === draft[field].trim());
  return only({
    layer: !draft.layer && '选海关说的是哪一种',
    kind: draft.layer === 'RELEASE_RESULT' && !draft.kind && '选放到什么程度',
    condition: draft.layer === 'RELEASE_RESULT' && draft.kind === 'CONDITIONAL' && !draft.condition.trim() && '填附了什么条件',
    said: !draft.said.trim() && '照回执抄',
    role: !draft.role.trim() && '填是谁发的',
    at: past(draft.at, now, '回执上的时间'),
    original: !draft.original.trim() && '填凭的是哪份回执',
    same: same ? '和原来一样，没有改' : undefined,
  });
}
/**
 * 一条答复的标识：由批次、哪一种与受理号定。没有受理号的、同一种又来了一条的往后编号，不和册上那一条撞上——撞上会被当成同一条的
 * 另一种说法拒掉。
 */
export function resultIdOf(unit: Pick<DeclarationUnitBody, 'unit' | 'results'>, layer: string, number: string): string {
  const taken = new Set(unit.results.map(({ source }) => sourceText(source)));
  const base = [unit.unit, layer, number.trim()].filter(Boolean).join('/');
  let id = base;
  for (let round = 2; taken.has(id); round += 1) id = `${base}-${round}`;
  return id;
}
export function resultStep(draft: ResultDraft, unit: Pick<DeclarationUnitBody, 'unit' | 'results' | 'submission'>, correct?: ExternalResultBody): Step {
  const attempts = unit.submission?.attempts ?? [];
  return resultEntry({
    sourceId: resultIdOf(unit, draft.layer, draft.number),
    layer: draft.layer,
    role: draft.role.trim(),
    rawSemantics: draft.said.trim(),
    claimedVersion: correct?.submissionVersion ?? unit.submission?.version ?? '',
    attempt: attempts[attempts.length - 1]?.sequence ?? 1,
    // 海关答复只到整批：更正的照原来那条说的是哪一批。
    scope: correct?.scope ?? unit.unit,
    occurredAt: draft.at,
    original: draft.original.trim(),
    ...(correct ? { correctsSourceId: correct.source } : {}),
    ...(draft.layer === 'RELEASE_RESULT' ? { release: { kind: draft.kind, authority: draft.role.trim(), ...(draft.kind === 'CONDITIONAL' ? { condition: draft.condition.trim() } : {}) } } : {}),
  });
}

// ── 关闭核对 ──

export interface ItemDraft {
  key: string;
  obligation: string;
  state: CloseState;
  basis: string;
  handedTo: string;
  /** 说法不一的是哪几样，一行一样。 */
  between: string;
  at: string;
  /** 清单上原来没了结的那一项，换成新的一版：要比原来的晚。 */
  floor?: string;
}
export const itemDraftOf = (key: string, item?: CloseItem): ItemDraft => ({ key, obligation: item?.obligation ?? '', state: item?.state ?? 'CONCLUDED', basis: item?.basis ?? '', handedTo: item?.handedTo ?? '', between: (item?.conflictsWith ?? []).join('\n'), at: item?.appliesFrom ?? '' });
const linesOf = (text: string) => [...new Set(text.split('\n').map((line) => line.trim()).filter(Boolean))];
export function itemIssues(item: ItemDraft, all: readonly ItemDraft[], now: number) {
  const name = item.obligation.trim();
  return only({
    obligation: !name ? '填核对的是什么' : all.some((each) => each.key !== item.key && each.obligation.trim() === name) && '这一项列了两次',
    basis: !item.basis.trim() && '填凭什么',
    handedTo: item.state === 'HANDED_OVER' && !item.handedTo.trim() && '填交给谁了',
    between: item.state === 'CONFLICT' && linesOf(item.between).length < 2 && '说法不一的至少写两样，一行一样',
    at: past(item.at, now, '从何时起算') ?? (item.floor && Date.parse(item.at) <= Date.parse(item.floor) ? '要晚于上一次登的' : undefined),
  });
}
export const itemOf = ({ obligation, state, basis, handedTo, between, at }: ItemDraft): CloseItem => ({ obligation, state, basis, appliesFrom: at, ...(state === 'HANDED_OVER' ? { handedTo } : {}), ...(state === 'CONFLICT' ? { conflictsWith: linesOf(between) } : {}) });
export const allSettled = (items: readonly Pick<ItemDraft, 'state'>[]) => items.every(({ state }) => settled(state));

// ── 舱单 ──

export interface ManifestDraft {
  manifest: string;
  version: string;
  procedure: string;
  direction: 'EXPORT' | 'IMPORT' | '';
  scope: string;
  carrier: string;
  original: string;
}
/** `held` 是换版本时册上那一份：程序与方向随它，不随版本改。 */
export function manifestIssues(draft: ManifestDraft, held?: { version: string }) {
  return only({
    manifest: !draft.manifest.trim() && '填舱单号',
    carrier: !draft.carrier.trim() && '填哪家承运商',
    version: !draft.version.trim() ? '填版本' : held && held.version === draft.version.trim() && '和现在的版本一样',
    direction: !held && !draft.direction && '选出口还是进口',
    procedure: !held && !draft.procedure.trim() && '填怎么报',
    scope: !draft.scope.trim() && '填管哪些货',
    original: !draft.original.trim() && '填凭的是哪份材料',
  });
}
export function manifestStep(draft: ManifestDraft, held: boolean): Step {
  const common = { manifestId: draft.manifest.trim(), version: draft.version.trim(), scope: draft.scope.trim(), carrier: draft.carrier.trim(), original: draft.original.trim() };
  return held
    ? decisionStep('manifest-revision-entry', ['REVISED', 'EXISTING', 'ASSOCIATED', 'PENDING_ASSOCIATION'], common)
    : decisionStep('manifest-reference-entry', ['ASSOCIATED', 'PENDING_ASSOCIATION', 'EXISTING'], { ...common, procedure: draft.procedure.trim(), direction: draft.direction });
}

// ── 监管凭证 ──

export interface CredentialDraft {
  credential: string;
  issuer: string;
  holder: string;
  procedure: string;
  from: string;
  to: string;
  uses: string;
}
export function credentialIssues(draft: CredentialDraft) {
  const span = [draft.from, draft.to].map((at) => (at ? Date.parse(at) : undefined));
  return only({
    credential: !draft.credential.trim() && '填凭证号',
    issuer: !draft.issuer.trim() && '填谁发的',
    holder: !draft.holder.trim() && '填谁持有',
    procedure: !draft.procedure.trim() && '填用在哪种报法上',
    from: !draft.from ? '填从哪天起有效' : Number.isNaN(span[0]) && '时间没填全',
    to: !draft.to ? '填到哪天为止' : Number.isNaN(span[1]) ? '时间没填全' : span[0] !== undefined && span[1] !== undefined && span[1] <= span[0] && '要晚于开始那天',
    uses: !!draft.uses.trim() && !/^[1-9]\d{0,8}$/.test(draft.uses.trim()) && '填整数；原件没写就空着',
  });
}
export const credentialBody = ({ credential, issuer, holder, procedure, from, to, uses }: CredentialDraft) => ({
  credentialId: credential.trim(),
  issuerRef: issuer.trim(),
  holderRef: holder.trim(),
  procedureRef: procedure.trim(),
  validFrom: from,
  validTo: to,
  ...(uses.trim() ? { uses: Number(uses.trim()) } : {}),
});
export const credentialJob = (draft: CredentialDraft): ShipmentJob => ({
  key: 'credential',
  content: draft,
  run: async () =>
    read(await registerCustomsConfiguration('regulatory-credential', credentialBody(draft)), {
      REGISTERED: good('登好了'),
      EXISTING: good('这个凭证登过了，内容一样'),
      CONTENT_CONFLICT: '这个凭证号已经登过，内容不一样。登了不能改：核对证件，续期或换号的照新的号登。',
      NOT_ACCEPTED: '内容不完整或不成立，没有登上。',
    }),
});

// ── 放行检查收起来 ──

export const settleJob = ({ judgement }: Pick<AdmissionJudgementBody, 'judgement'>, reason: string): ShipmentJob => ({
  key: `settle|${judgement}`,
  content: reason,
  run: async () => {
    const answer = await closeAdmission(judgement, reason.trim());
    if (answer.kind !== 'outcome') return unread(answer);
    const { done, title } = admissionClosureNote(answer.body);
    return { done, text: title };
  },
});
