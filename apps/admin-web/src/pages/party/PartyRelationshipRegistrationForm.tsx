import { partyRoleHints, type PartyRoleCode } from './presentation';
import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeftRight } from 'lucide-react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { RegistrationAnswerNote } from '../../components/registration';
import type { ApiResult } from '../catalogue-api';
import {
  listCustomerAccounts,
  partyIdentityOutcomeLabels,
  type BusinessPartyListResponseBody,
  type PartyRelationshipRecord,
} from './api';
import { loadCustomerAccountSuggestions } from './reference-inputs';
import { problemNote } from './presentation';
import { Field, Problems, ReferencePickerFor, fieldLabel, selectClass, useLoaded } from './PublicationFormFields';
import { authorizedDeliveringPartyRole } from './authorized-delivery-scope';
import {
  AdvancedGroup,
  FormGroup,
  WallTimeField,
  businessPartyPickerOptions,
  customerAccountPickerOptions,
  useRegistrationForm,
} from './party-registration-fields';
import { advancedGroupOpen } from './registration-form';
import { pointedFieldProblem } from './caller-problem-facing';
import {
  accountOwnerIn,
  deliveryCounterpartyAdvice,
  deliveryScopeSpellingOf,
  defaultRelationshipScope,
  emptyPartyRelationshipDraft,
  firstPartyRelationshipGapPath,
  partyRelationshipAmendIntro,
  partyRelationshipFormIntro,
  partyRelationshipGapLabels,
  partyRelationshipGapSummary,
  partyRelationshipLocalProblems,
  partyRelationshipPayloadOf,
  partyRelationshipServerProblems,
  partyRelationshipSubmitGaps,
  partyRoleOptions,
  suggestedPartyRelationshipRevision,
  withGeneratedRelationshipId,
  type AccountOwner,
  type PartyRelationshipDraft,
} from './party-relationship-form';
import { wallTimeOf } from './party-relationship-end-form';
import { useSettledKeyword } from '../use-catalogue-cursor';
import { currentDisplayTimeZone } from '../moment';
import { instant } from './party-create';
import './party-relationship-registration-form.css';

/**
 * 「建立合作关系」表单（票 admin-web-group-legal-entities/10 第 2 条）。本页几册里它价值最大：格里有封闭词与从册上选的引用，
 * 粘 JSON 时打错一个词只得到一个说不清的 400。壳在 useRegistrationForm，这里只摆本册的格。
 *
 * 格按人话排，头一行就是一句话（票 business-party-redesign/11）：〔担任角色的一方〕对〔另一方〕担任〔角色〕，照着读就是这段
 * 关系；下面是从什么时候到什么时候、依据哪份单据。开始时间预填打开表单的这一刻，缺省保存后立即生效——要等内部批准的去掉
 * 「立即生效」的勾，先登为待确认。关系编号照双方与角色生成（party-relationship-form.ts 的 relationshipIdFor），与更新序号、
 * 覆盖范围、另有的批准单据一起收在「高级」里。
 *
 * 表单开在两种地方，是同一副骨架：某家单位的页上（右栏的「关联」签、对象页的「合作关系」块）给 `self`，句子里它那一方锁死、
 * 可以换方向；合作关系视图里表的上方不给 `self`，两方都选。后一处宽得多，各组在
 * 宽处排四列，排法在 party-relationship-registration-form.css。
 *
 * **本组件不算摘要、不裁任何门、不判领域规则**（伞票 admin-write-faces/07 硬句）：双方在不在册、角色与双方是否匹配、
 * 区间是否倒置、修订连不连续，一律送上去让服务端答，答回来的问题码经 field-problem-text.ts 译成人话；本地只拦编码层（修订号与
 * 各时刻），纯函数在 party-relationship-form.ts。**可缺键缺席而不是零值**——结束时间留空即长期有效、不勾「立即生效」即待确认，
 * 理由在那个文件头上。
 *
 * 双方用 ReferencePickerFor 从参与方册选：候选显名称 · 编码 · 状态，不按状态过滤，读面不可用退回手填。候选取的是页面持有的
 * 那份参与方列表答案，不另读——页面在登记册答 REGISTERED 后重取，刚登进去的那一家随新答案立刻出现在候选里（票 10 评审 N5）。
 *
 * 选了授权交付方时，适用范围一格换成「客户账户」「网点（可选）」两个输入：这一角色的范围服务端只认一种拼法，由
 * authorized-delivery-scope.ts 拼（票 ps-external-mark-relations/16）。别的角色照旧手填引用。
 */
export interface PartyRelationshipRegistrationFormProps {
  /** 页面已取回的关系列表（给修订号建议用）；没取到传 null，建议一律为 1。 */
  knownRelationships: readonly PartyRelationshipRecord[] | null;
  /** 页面持有的参与方列表答案（给双方候选用）；首取回来之前为 null。 */
  parties: ApiResult<BusinessPartyListResponseBody> | null;
  /**
   * 登记册答 `REGISTERED` 时回调，页面借它重取关系列表。逐字段那条路把送出的草稿交回，列表页据它选中刚登的那一段
   * （票 business-party-ux/06）；JSON 镜像那条路交 null。开在某家单位页上的调用方不用它也没关系。
   */
  onRegistered: (sent: PartyRelationshipDraft | null) => void;
  /** 草稿有没有没提交的输入；页面据此决定收掉表单之前要不要先确认。卸载时报 false。 */
  onUnsavedChange?: (unsaved: boolean) => void;
  /**
   * 表单开在哪一家单位的页上（右栏的「关联」签、对象页的「合作关系」块；票 business-party-edit-mode/03、business-party-redesign/11）：
   * 句子写成「本单位 对〔对方〕担任〔角色〕」，本单位那一方预填并锁死，只选对方与角色；「换方向」把本单位换到另一侧，登的就是
   * 别人对它担任角色的那一种。只在挂载时读；换一家单位由调用方换 key 重挂。不给即两方都要选（合作关系视图里的那一张）。
   */
  self?: { partyId: string; name: string };
  /**
   * 双方与角色三格每变一次报一次，卸载时报 null：页面拿去在关系图上先画出正在填的这一段。要给稳定的引用（状态的 set 函数），
   * 每次渲染换一个新函数会让它报个不停。
   */
  onPartiesChange?: (parties: { holder: string; counterparty: string; role: string } | null) => void;
  /** 「取消」。有没提交的输入时要不要先问一句由调用方定：表单收掉之后页面去哪，只有它知道。 */
  onCancel: () => void;
  /**
   * 开头那段说明（party-relationship-form.ts 的 partyRelationshipFormIntro）调用方已经摆在别处时给——合作关系视图把它摆在
   * 段头上，表单省下一行的高。
   */
  introHidden?: boolean;
  /**
   * 打开时就带着的内容（批准一段待确认的关系：party-relationship-form.ts 的 partyRelationshipApprovalPrefill）。算在空白草稿里：
   * 人还什么都没填，不算有没提交的输入。只在挂载时读；换一段由调用方换 key 重挂。
   */
  prefill?: Partial<PartyRelationshipDraft>;
  /**
   * 修改一段生效中的关系（party-relationship-form.ts 的 partyRelationshipAmendPrefill）：只放开结束时间、覆盖范围的那句备注与
   * 来源单据，其余照册带出、锁着——登记册不收改了那几格的新一版（PartyRelationship.CheckRevisionOf）；「立即生效」不摆，
   * 已生效的关系新一版必须带批准，保存即生效。只在挂载时读。
   */
  amending?: boolean;
}

const info = moduleInfoById['business-parties'];
const kind = 'party-relationship';
const roleOptions = partyRoleOptions();
// 高级组里的格：更新序号总在；授权交付方以外的角色，覆盖范围也收在这里（party-relationship-form.ts 的 defaultRelationshipScope）。
const advancedOnlyPaths = [
  'relationships[0].relationshipId',
  'relationships[0].approval.reference',
  'relationships[0].approval.approvedAt',
] as const;
const advancedAndScopePaths = [...advancedOnlyPaths, 'relationships[0].scope'] as const;

export function PartyRelationshipRegistrationForm({
  knownRelationships,
  parties,
  onRegistered,
  onUnsavedChange,
  self,
  onPartiesChange,
  onCancel,
  introHidden = false,
  prefill,
  amending = false,
}: PartyRelationshipRegistrationFormProps) {
  // 本单位站在这段关系的哪一侧：缺省是它担任角色（持有方）；「换方向」之后是别人对它担任（相对方）。
  const [selfSide, setSelfSide] = useState<'HOLDER' | 'COUNTERPARTY'>('HOLDER');
  const selfFields = (side: 'HOLDER' | 'COUNTERPARTY'): Partial<PartyRelationshipDraft> =>
    self === undefined ? {} : side === 'HOLDER' ? { holder: self.partyId } : { counterparty: self.partyId };
  // 开始时间与批准时间预填打开表单的这一刻。只取一次：空白草稿要是每次渲染都换一个时刻，「有没有没提交的输入」就永远是有。
  const [openedAt] = useState(() => wallTimeOf(new Date().toISOString(), currentDisplayTimeZone()));
  // 从单位详情增加关系时不把登记单据当作批准凭证。既有关系的批准和更正沿用各自的流程。
  const addingFromParty = !!self && !amending && !prefill;
  const form = useRegistrationForm<PartyRelationshipDraft>({
    kind,
    // 空白草稿随方向走，只换方向不算未提交的输入。
    empty: () => ({
      ...emptyPartyRelationshipDraft(),
      scope: defaultRelationshipScope,
      effectiveStartsAt: openedAt,
      approved: !addingFromParty,
      approvedAt: addingFromParty ? '' : openedAt,
      ...prefill,
      ...selfFields(selfSide),
    }),
    suggestion: (draft) => suggestedPartyRelationshipRevision(knownRelationships, draft.relationshipId),
    localProblems: (value, zone) => {
      const issues = partyRelationshipLocalProblems(value, zone);
      if (addingFromParty && value.approved) {
        if (!value.approvalReference.trim()) issues['relationships[0].approval.reference'] = ['请填写批准依据'];
        if (!(instant(value.approvedAt, zone) <= Date.now())) issues['relationships[0].approval.approvedAt'] = ['请填写不晚于当前时间的批准时间'];
      }
      return issues;
    },
    payloadOf: partyRelationshipPayloadOf,
    landedOutcome: 'REGISTERED',
    onLanded: onRegistered,
  });
  const { draft, patch, locked, timeZone, unsaved } = form;
  // 修改时锁着的那几格：送出中全锁（locked），修改时这几格本来就不让动。
  const fixed = locked || amending;
  // 必填空格在点过保存之后才进问题表。按钮保持可点：点下去才是「还缺什么」的答复，不能在人还没问时把按钮变灰。
  const [attempted, setAttempted] = useState(false);
  const formRoot = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    onUnsavedChange?.(unsaved);
  }, [onUnsavedChange, unsaved]);
  useEffect(() => () => onUnsavedChange?.(false), [onUnsavedChange]);
  useEffect(() => {
    onPartiesChange?.({ holder: draft.holder, counterparty: draft.counterparty, role: draft.role });
  }, [onPartiesChange, draft.holder, draft.counterparty, draft.role]);
  useEffect(() => () => onPartiesChange?.(null), [onPartiesChange]);
  // 一句话那一行里「对方」那一格落在草稿的哪一格上，随方向换。
  const otherParty = selfSide === 'HOLDER' ? draft.counterparty : draft.holder;
  const swapDirection = () => {
    if (self === undefined) return;
    const next = selfSide === 'HOLDER' ? 'COUNTERPARTY' : 'HOLDER';
    setSelfSide(next);
    patch(next === 'HOLDER' ? { holder: self.partyId, counterparty: otherParty } : { holder: otherParty, counterparty: self.partyId });
  };

  const known = knownRelationships?.find((row) => row.relationshipId === draft.relationshipId);
  const deliveryScope = draft.role === authorizedDeliveringPartyRole ? deliveryScopeSpellingOf(draft) : null;
  const accounts = useLoaded(loadCustomerAccountSuggestions);
  const accountOptions = accounts?.kind === 'outcome' ? customerAccountPickerOptions(accounts.body) : [];
  const accountListId = useId();
  // 授权交付方：对方要对上客户账户所属的单位（理由见 deliveryCounterpartyAdvice），按账户把它查出来。先在提示用的那一页里
  // 找；不在那一页就按编码去问一次——账户册分页，第一页里没有不等于册上没有。等输入停稳再问，不逐字发。
  const settledAccount = useSettledKeyword(draft.role === authorizedDeliveringPartyRole ? draft.scopeCustomerAccount : '');
  const listedOwner = accounts?.kind === 'outcome' ? accountOwnerIn(accounts.body.accounts, settledAccount) : null;
  const [askedOwner, setAskedOwner] = useState<{ account: string; owner: AccountOwner | null; answered: boolean } | null>(null);
  const ownerToAsk = accounts !== null && listedOwner === null && settledAccount.trim() !== '' ? settledAccount : null;
  useEffect(() => {
    if (ownerToAsk === null) return;
    let cancelled = false;
    void listCustomerAccounts({ q: ownerToAsk }).then((answer) => {
      if (cancelled) return;
      const answered = answer.kind === 'outcome';
      setAskedOwner({ account: ownerToAsk, owner: answered ? accountOwnerIn(answer.body.accounts, ownerToAsk) : null, answered });
    });
    return () => {
      cancelled = true;
    };
  }, [ownerToAsk]);
  const accountSettled = settledAccount === draft.scopeCustomerAccount;
  const accountOwner = !accountSettled ? null : (listedOwner ?? (askedOwner?.account === settledAccount ? askedOwner.owner : null));
  // 册上答了、却没有这个账户：提醒核对。读不到册时不说「没找到」。
  const accountMissing =
    accountSettled && ownerToAsk !== null && askedOwner?.account === settledAccount && askedOwner.answered && askedOwner.owner === null;
  const counterpartyAdvice = deliveryCounterpartyAdvice(draft, accountOwner);
  // 对方那一格由本单位占着时（从对方的页上进来、换过方向）不替人改，只提醒。
  const counterpartyOpen = !fixed && (self === undefined || selfSide === 'HOLDER');
  const ownerPartyId = accountOwner?.partyId ?? null;
  useEffect(() => {
    if (counterpartyAdvice === 'fill' && counterpartyOpen && ownerPartyId !== null) patch({ counterparty: ownerPartyId });
    // patch 每次渲染都是新函数，不进依赖：要跟的只有这三样。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counterpartyAdvice, counterpartyOpen, ownerPartyId]);
  // 高级组：null 即操作者还没点过，按 advancedGroupOpen 的缺省走（编号已在册时展开——这一笔是更新，让人看见序号）。
  const [advancedChoice, setAdvancedChoice] = useState<boolean | null>(null);
  const selfHolds = selfSide === 'HOLDER';
  const fieldLabels: Record<string, string> = {
    ...partyRelationshipGapLabels,
    'relationships[0].holder': self ? (selfHolds ? '本单位' : '对方') : partyRelationshipGapLabels['relationships[0].holder'],
    'relationships[0].counterparty': self ? (selfHolds ? '对方' : '本单位') : partyRelationshipGapLabels['relationships[0].counterparty'],
  };
  // 关系编号没填就照双方与角色生成；已在册的编号不再用（撤销后重新合作是另一段关系）。
  const takenIds = (knownRelationships ?? []).map((row) => row.relationshipId);
  const filled = withGeneratedRelationshipId(form.effectiveDraft, takenIds);
  const gaps = attempted ? partyRelationshipSubmitGaps(filled) : {};
  const serverDetail = form.state.kind === 'answered' && form.state.answer.kind === 'callerProblem' ? form.state.answer.detail : undefined;
  const problems = {
    ...form.problems,
    ...gaps,
    ...partyRelationshipServerProblems(serverDetail, form.effectiveDraft, { ...form.problems, ...gaps }),
  };
  const gapSummary = partyRelationshipGapSummary(gaps, (path) => fieldLabels[path] ?? path);
  // 修改时覆盖范围摆在外面，高级组里只剩编号、批准与序号，缺省收着——改的人不用看它们。
  const advancedOpen = (addingFromParty && draft.approved && advancedChoice === null) || advancedGroupOpen(
    advancedChoice,
    problems,
    deliveryScope || amending ? advancedOnlyPaths : advancedAndScopePaths,
    known !== undefined && !amending,
  );
  // 第几次更新是系统数的；只在改已有的关系时说一句，首次登记没有可说的。
  const revisionSummary = known ? [`这是关系 ${known.relationshipId} 的第 ${form.revision} 次登记`] : [];
  // 覆盖范围收在高级组里，收着时在摘要上说出登的是哪一句——人不展开也知道这段关系记成了管什么。
  const shownScope = draft.scope.trim() === '' ? defaultRelationshipScope : draft.scope.trim();
  const idSummary = draft.relationshipId !== '' ? `关系编号 ${draft.relationshipId}` : filled.relationshipId !== '' ? `关系编号 ${filled.relationshipId}（自动）` : '关系编号自动生成';
  const advancedSummary = [idSummary, ...revisionSummary, ...(deliveryScope || amending ? [] : [`覆盖范围：${shownScope}`])].join('；');

  // 一句话那一行的几件。这一行里各件一律与输入框同高（h-7）：句子里的字夹在控件之间，控件高矮不一，字就对不齐——原生下拉
  // 自己的上下留白比输入框高一截，所以在这里压到同高。
  const roleSelect = (
    <select
      className={`${selectClass} !h-7 !py-0`}
      value={draft.role}
      disabled={fixed}
      aria-label="角色"
      onChange={(event) => patch({ role: event.target.value })}
    >
      <option value="">请选择</option>
      {roleOptions.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
  const selfBox = self ? (
    <div className="min-w-0">
      <span className={fieldLabel}>本单位</span>
      <div className="flex h-7 items-center rounded-md border border-idpxyz-border bg-idpxyz-editor px-3 type-value text-idpxyz-text" title={self.name}>
        <span className="truncate">{self.name}</span>
      </div>
    </div>
  ) : null;
  // 句子里的两格各落在草稿的哪一格上是定的：前一格是担任角色的一方（holder），后一格是它面对的那一方（counterparty）。
  // 给了 `self` 时它占其中一格、锁死，另一格的标签写「对方」；没给就两格都选，标签是「哪一方」「对哪一方」。
  const partyPicker = (side: 'holder' | 'counterparty') => (
    <ReferencePickerFor<BusinessPartyListResponseBody>
      label={self ? '对方 *' : side === 'holder' ? '哪一方 *' : '对哪一方 *'}
      path={`relationships[0].${side}`}
      problems={problems}
      value={draft[side]}
      locked={fixed}
      onChange={(value) => patch(side === 'holder' ? { holder: value } : { counterparty: value })}
      answer={parties}
      optionsOf={body => businessPartyPickerOptions(body).filter(option => option.value !== self?.partyId)}
      emptyNote={`还没有登记任何往来单位；先在「新增往来单位」里登记${self ? '对方' : '双方'}，或直接填编码。`}
      readFace="往来单位"
    />
  );
  const focusField = (path: string | null) => {
    if (path === null || formRoot.current === null) return;
    const host = formRoot.current.querySelector(`[data-field-path="${CSS.escape(path)}"]`);
    const control = host?.querySelector('input, select, textarea, button');
    if (control instanceof HTMLElement) control.focus();
  };
  useEffect(() => {
    const path = pendingFocus.current;
    if (path === null) return;
    pendingFocus.current = null;
    focusField(path);
  }, [attempted]);
  useEffect(() => {
    if (form.state.kind !== 'answered' || form.state.answer.kind !== 'callerProblem') return;
    const pointed = pointedFieldProblem(form.state.answer.detail ?? '');
    if (pointed === null) return;
    focusField(pointed.paths[0]);
  }, [form.state]);
  const partyCell = (side: 'holder' | 'counterparty') => (self && (side === 'holder') === selfHolds ? selfBox : partyPicker(side));
  const sentenceHint = amending
    ? partyRelationshipAmendIntro(draft.role)
    : !self
    ? '前一格是担任角色的单位，例如客户、承运商；后一格是它面对的那一方，通常是我们自己的公司主体，授权代送时是客户账户所属的单位。'
    : selfHolds
      ? '担任角色的是本单位。要登记别的单位对它担任角色，点「换方向」。'
      : '担任角色的是对方，本单位是它面对的那一方。要登记本单位担任角色，点「换方向」。';
  const sentenceWord = (word: string) => (
    <div className="shrink-0">
      <span className={fieldLabel} aria-hidden="true">
        &nbsp;
      </span>
      <span className="flex h-7 items-center type-value text-idpxyz-text">{word}</span>
    </div>
  );

  // 授权交付方以外的角色，覆盖范围是一句备注：新登时收在高级组里，修改时摆在外面——它是能改的三样之一。
  const scopeNoteField = (
    <Field label="覆盖范围" path="relationships[0].scope" problems={problems}>
      <Input
        value={draft.scope}
        readOnly={locked}
        className="type-value"
        placeholder={defaultRelationshipScope}
        onChange={(event) => patch({ scope: event.target.value })}
      />
      <span className="block type-body text-idpxyz-breadcrumb mt-1">
        一句备注，说这段关系管哪些业务，例如「华东出口」。一般不用改；系统不按它做判断。
      </span>
    </Field>
  );

  const body = (
    <>
          {introHidden ? null : <p className="type-body text-idpxyz-breadcrumb">{partyRelationshipFormIntro}</p>}

          {/* 两段：先说这段关系是谁对谁、什么角色、管哪些业务，再说从何时到何时、依据什么（票 business-party-ux/06）。 */}
          <FormGroup title="双方与角色">
            {/* 头一行是一句话，照着读就是这段关系——〔担任角色的一方〕对〔另一方〕担任〔角色〕。各格上面留同样高的一行标签位，
                句子里的字才与控件在同一条线上。两列的组里它占整行，四列时占一半（选了授权交付方，另一半是它的范围两格）。 */}
            <div className="flex flex-col gap-2 md:col-span-2">
              <div className="flex flex-wrap items-start gap-x-2.5 gap-y-3">
                <div className="min-w-[180px] flex-[1_1_180px]">{partyCell('holder')}</div>
                {sentenceWord('对')}
                <div className="min-w-[180px] flex-[1_1_180px]">{partyCell('counterparty')}</div>
                {sentenceWord('担任')}
                <div className="min-w-[150px] flex-[0_1_210px]">
                  <Field label="角色 *" path="relationships[0].role" problems={problems}>
                    {roleSelect}
                  </Field>
                </div>
                {self ? (
                  <div className="shrink-0">
                    <span className={fieldLabel} aria-hidden="true">
                      &nbsp;
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 type-body text-idpxyz-breadcrumb"
                      disabled={fixed}
                      onClick={swapDirection}
                      title={selfHolds ? '换成别的单位对本单位担任角色' : '换成本单位对别的单位担任角色'}
                    >
                      <ArrowLeftRight className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                      换方向
                    </Button>
                  </div>
                ) : null}
              </div>
              {/* 选了角色就说一句它是什么意思、登了之后还要办什么（partyRoleHints）；码不在词表里就不说。 */}
              {draft.role in partyRoleHints ? (
                <p className="type-body leading-5 text-idpxyz-breadcrumb">{partyRoleHints[draft.role as PartyRoleCode]}</p>
              ) : null}
              {/* 本单位那一格是锁死的，登记册在它那一格上报的问题没有控件可挂，显在句子下面。 */}
              {self ? <Problems lines={problems[selfHolds ? 'relationships[0].holder' : 'relationships[0].counterparty']} /> : null}
              <p className="type-body leading-5 text-idpxyz-breadcrumb">{sentenceHint}</p>
            </div>

            {/* 只有授权交付方在这里问范围：它的范围是客户账户加网点，进授权判断。其余角色的覆盖范围系统不拿来判断，收在高级组里。
                这一格带一个钩子类：宽处四列时它占两列（party-relationship-registration-form.css）。 */}
            {deliveryScope ? (
              <div className="party-relationship-scope min-w-0">
                <Field label="覆盖范围 *" path="relationships[0].scope" problems={problems} as="div">
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className={fieldLabel}>客户账户 *</span>
                      {/* 账户册读口分页：能直接输入、带第一页候选作提示，不做成只列得出第一页的选单（票 party-commercial-uiux/13）。 */}
                      <Input
                        value={draft.scopeCustomerAccount}
                        readOnly={fixed}
                        list={accountOptions.length > 0 ? accountListId : undefined}
                        className="font-mono type-value"
                        placeholder="可从提示里选，也可直接输入账户编码"
                        onChange={(event) => patch({ scopeCustomerAccount: event.target.value })}
                      />
                      {accountOptions.length > 0 ? (
                        <datalist id={accountListId}>
                          {accountOptions.map((option) => (
                            <option key={option.value} value={option.value} label={option.label} />
                          ))}
                        </datalist>
                      ) : null}
                    </label>
                    <label className="block">
                      <span className={fieldLabel}>网点（可选）</span>
                      <Input
                        value={draft.scopeNode}
                        readOnly={fixed}
                        className="font-mono type-value"
                        placeholder="留空即不限网点"
                        onChange={(event) => patch({ scopeNode: event.target.value })}
                      />
                    </label>
                  </div>
                  <span className="block type-body text-idpxyz-breadcrumb mt-1">
                    这家单位替哪个客户账户送货，可以再限定到一个网点。
                    {accountOwner && counterpartyAdvice === null ? ` 这个账户属于 ${accountOwner.name ?? accountOwner.partyId}。` : null}
                  </span>
                  {accountOwner && counterpartyAdvice === 'mismatch' ? (
                    <p className="mt-1 flex flex-wrap items-center gap-2 type-body text-[color:var(--ds-status-warning-fg)]">
                      <span>
                        这个客户账户属于 {accountOwner.name ?? accountOwner.partyId}，上面选的对方不是它。授权只能由账户所属的单位给，照这样保存会被拒绝。
                      </span>
                      {counterpartyOpen ? (
                        <Button variant="outline" size="sm" onClick={() => patch({ counterparty: accountOwner.partyId })}>
                          对方改成它
                        </Button>
                      ) : null}
                    </p>
                  ) : null}
                  {accountMissing ? (
                    <p className="mt-1 type-body text-[color:var(--ds-status-warning-fg)]">客户账户里没有找到这个编码，请核对。</p>
                  ) : null}
                </Field>
              </div>
            ) : null}
          </FormGroup>

          <FormGroup title="有效期与依据">
            <WallTimeField
              label="开始时间 *"
              path="relationships[0].effectiveStartsAt"
              problems={problems}
              value={draft.effectiveStartsAt}
              locked={fixed}
              timeZone={timeZone}
              onChange={(effectiveStartsAt) => patch({ effectiveStartsAt })}
            />

            <WallTimeField
              label="结束时间"
              path="relationships[0].effectiveEndsAt"
              problems={problems}
              value={draft.effectiveEndsAt}
              locked={locked}
              timeZone={timeZone}
              onChange={(effectiveEndsAt) => patch({ effectiveEndsAt })}
              note="留空即长期有效，直到撤销或到期。"
            />

            <Field label="来源单据 *" path="relationships[0].basis" problems={problems}>
              <Input
                value={draft.basis}
                readOnly={locked}
                className="font-mono type-value"
                placeholder="合同编号、邮件或审批单号"
                onChange={(event) => patch({ basis: event.target.value })}
              />
              {amending ? (
                <span className="block type-body text-idpxyz-breadcrumb mt-1">这次修改凭什么：补充协议、邮件或审批单号；没有新的单据就保留原来的。</span>
              ) : null}
            </Field>
            {amending && !deliveryScope ? scopeNoteField : null}
          </FormGroup>

          {/* 批准与「高级」两块都收着时各只有一行，够宽就并排（party-relationship-registration-form.css）；哪一块展开了就
              退回上下排。 */}
          <div className={`flex flex-col gap-4 ${!advancedOpen ? 'party-relationship-extras-collapsed' : ''}`}>
            {/* 批准是一件事实而不是几格文本：勾选框才是「有没有批准」的声明，不勾时批准那几格不进载荷、残字也不进。批准单据与
                批准时间收在「高级」里：缺省取来源单据与此刻，日常不用碰。 */}
            {amending ? null : (
            <div className="party-relationship-approval flex flex-col gap-3 rounded border border-idpxyz-border p-3">
              <label className="flex items-center gap-2 type-value text-idpxyz-text">
                <input
                  type="checkbox"
                  checked={draft.approved}
                  disabled={locked}
                  onChange={(event) => {
                    patch({ approved: event.target.checked });
                    if (addingFromParty && event.target.checked) setAdvancedChoice(true);
                  }}
                />
                {addingFromParty ? '已确认' : '立即生效'}
                <span className="type-body text-idpxyz-breadcrumb">{addingFromParty ? '默认待确认。已完成线下审核时，请登记批准依据与时间。' : '要等内部批准的去掉勾，先登为待确认，批准后在这里再确认一次'}</span>
              </label>
            </div>
            )}

            <AdvancedGroup open={advancedOpen} onToggle={() => setAdvancedChoice(!advancedOpen)} summary={advancedSummary}>
              <Field label="关系编号" path="relationships[0].relationshipId" problems={problems}>
                <Input
                  value={draft.relationshipId}
                  readOnly={fixed}
                  className="font-mono type-value"
                  placeholder={filled.relationshipId !== '' ? filled.relationshipId : '选好双方与角色后自动生成'}
                  onChange={(event) => patch({ relationshipId: event.target.value })}
                />
                <span className="block type-body text-idpxyz-breadcrumb mt-1">
                  {known ? '这个编号已登记；这次保存会更新那段关系。' : '留空就照双方与角色自动生成；登记后不能改。'}
                </span>
              </Field>
              {draft.approved ? (
                <>
                  <Field label={addingFromParty ? '批准依据 *' : '批准单据'} path="relationships[0].approval.reference"  problems={problems}>
                    <Input
                      value={draft.approvalReference}
                      readOnly={locked}
                      className="font-mono type-value"
                      placeholder={addingFromParty ? '批准单据或审核记录编号' : '另有审批单号或批准邮件时填；不填同来源单据'}
                      onChange={(event) => patch({ approvalReference: event.target.value })}
                    />
                  </Field>
                  <WallTimeField
                    label={addingFromParty ? '批准时间 *' : '批准时间'}
                    path="relationships[0].approval.approvedAt"
                    problems={problems}
                    value={draft.approvedAt}
                    locked={locked}
                    timeZone={timeZone}
                    onChange={(approvedAt) => patch({ approvedAt })}
                  />
                </>
              ) : null}
              {deliveryScope || amending ? null : scopeNoteField}
            </AdvancedGroup>
          </div>

    </>
  );
  // 动作行左边说话、右边「取消 / 保存」，主动作靠右，与对象页编辑态的页脚同一排法。
  const save = () => {
    const nextGaps = partyRelationshipSubmitGaps(filled);
    if (!form.canSend || Object.keys(nextGaps).length > 0) {
      const path = firstPartyRelationshipGapPath(nextGaps) ?? firstPartyRelationshipGapPath(form.problems);
      if (attempted) focusField(path);
      else pendingFocus.current = path;
      setAttempted(true);
      return;
    }
    // 生成的编号先落进草稿再送：落册之后草稿与送出的那一份是同一份，不被算成还有没提交的输入；回调交回的也带着编号，
    // 列表页据它选中刚登的那一段。
    form.sendVia((sending, submitDraft) => {
      const sent = withGeneratedRelationshipId(sending, takenIds);
      if (sent.relationshipId !== sending.relationshipId) patch({ relationshipId: sent.relationshipId });
      return submitDraft(partyRelationshipPayloadOf(sent, timeZone), sent);
    });
  };
  return (
    <div ref={formRoot} className="party-relationship-form flex flex-col gap-4">
      {body}
      <div className="flex flex-wrap items-start justify-between gap-3 border-t border-idpxyz-border pt-3">
        <div className="min-w-0 flex-1 type-body">
          {gapSummary ? <p className="type-body leading-4 text-idpxyz-danger">{gapSummary}</p> : null}
          <RegistrationAnswerNote
            state={form.state}
            owner={info.owner}
            outcomeLabels={partyIdentityOutcomeLabels}
            problemNote={problemNote}
            fieldLabels={fieldLabels}
          />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="outline" size="sm" className="type-body" disabled={locked} onClick={onCancel}>
            取消
          </Button>
          <Button variant="default" size="sm" className={`${primaryActionClass} type-body`} onClick={save} disabled={locked || !form.canSend}>
            {locked ? '保存中…' : '保存'}
          </Button>
        </div>
      </div>
    </div>
  );
}
