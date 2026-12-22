import { listOurCompanies } from './company-parties';
import { heldRelationships } from './party-relationships-of';
import { useRegisterList } from './register-list';
import { useAnswer } from '../../query/answers';
import { partyAnswersDomain } from './party-writes';
import { useEffect, useId, useRef, useState } from 'react';
import { CooperationRegistrationForm, UnitPicker } from './CooperationRegistrationForm';
import { Button, Input } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { RegistrationAnswerNote } from '../../components/registration';
import type { ApiResult } from '../catalogue-api';
import {
  listCustomerAccounts,
  partyIdentityOutcomeLabels,
  type BusinessPartyListResponseBody,
  type BusinessPartyRecord,
  type PartyRelationshipRecord,
} from './api';
import { loadCustomerAccountSuggestions } from './reference-inputs';
import { problemNote } from './presentation';
import { Field, ReferencePickerFor, fieldLabel } from './PublicationFormFields';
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
  self?: { partyId: string; name: string; company: boolean; effectiveFrom: string };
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
  /**
   * 新登一段合作时已经知道的几格：往来单位、合作公司与角色（「供应商与采购」里把供应商拖到一家主体上）。人还能改；算在空白草稿
   * 里，不算有没提交的输入。只在挂载时读。
   */
  preset?: CooperationPreset;
}
export interface CooperationPreset {
  unit?: BusinessPartyRecord;
  /** 合作公司的往来单位编码。 */
  company?: string;
  role?: string;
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

export function PartyRelationshipRegistrationForm(props: PartyRelationshipRegistrationFormProps) {
  return props.prefill ? <RelationshipRevisionOrDelivery {...props} /> : <CooperationRegistrationForm {...props} />;
}

function RelationshipRevisionOrDelivery({
  knownRelationships,
  parties,
  onRegistered,
  onUnsavedChange,
  onPartiesChange,
  onCancel,
  introHidden = false,
  prefill,
  amending = false,
}: PartyRelationshipRegistrationFormProps) {
  const [openedAt] = useState(() => wallTimeOf(new Date().toISOString(), currentDisplayTimeZone()));
  const revision = !!prefill?.relationshipId;
  const delivery = prefill?.role === authorizedDeliveringPartyRole;
  const form = useRegistrationForm<PartyRelationshipDraft>({
    kind,

    empty: () => ({
      ...emptyPartyRelationshipDraft(),
      scope: defaultRelationshipScope,
      effectiveStartsAt: openedAt,
      approved: revision,
      approvedAt: '',
      ...prefill,
    }),
    suggestion: (draft) => suggestedPartyRelationshipRevision(knownRelationships, draft.relationshipId),
    localProblems: (value, zone) => {
      const issues = partyRelationshipLocalProblems(value, zone);
      if (value.effectiveEndsAt && instant(value.effectiveEndsAt, zone) <= instant(value.effectiveStartsAt, zone))
        issues['relationships[0].effectiveEndsAt'] = ['结束时间须晚于开始时间'];
      if (value.approved) {
        if (!value.approvalReference.trim()) issues['relationships[0].approval.reference'] = ['请填写批准依据'];
        if (!(instant(value.approvedAt, zone) <= Date.now()))
          issues['relationships[0].approval.approvedAt'] = ['请填写不晚于当前时间的批准时间'];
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
  const candidates = useRegisterList(listOurCompanies, { enabled: !delivery && !amending });
  const held = useAnswer([partyAnswersDomain, 'held-cooperations', draft.holder], () => heldRelationships(draft.holder), {
    enabled: !revision && !!draft.holder,
  });
  const [picked, setPicked] = useState<BusinessPartyListResponseBody['parties'][number] | null>(null);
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

  const known = knownRelationships?.find((row) => row.relationshipId === draft.relationshipId);
  const deliveryScope = draft.role === authorizedDeliveringPartyRole ? deliveryScopeSpellingOf(draft) : null;
  const accountQuery = useRegisterList(loadCustomerAccountSuggestions, { enabled: delivery });
  const accounts = accountQuery.answer;
  const accountOptions = accounts?.kind === 'outcome' ? customerAccountPickerOptions(accounts.body) : [];
  const accountListId = useId();
  // 授权交付方：对方要对上客户账户所属的单位（理由见 deliveryCounterpartyAdvice），按账户把它查出来。先在提示用的那一页里
  // 找；不在那一页就按编码去问一次——账户册分页，第一页里没有不等于册上没有。等输入停稳再问，不逐字发。
  const settledAccount = useSettledKeyword(draft.role === authorizedDeliveringPartyRole ? draft.scopeCustomerAccount : '');
  const listedOwner = accounts?.kind === 'outcome' ? accountOwnerIn(accounts.body.accounts, settledAccount) : null;
  const accountSettled = settledAccount === draft.scopeCustomerAccount;
  const needLookup = !!settledAccount.trim() && accountSettled && !listedOwner && accounts !== null;
  const lookup = useAnswer(
    [partyAnswersDomain, 'delivery-account', settledAccount],
    () => listCustomerAccounts({ q: settledAccount }),
    { enabled: needLookup },
  );
  const accountOwner = !accountSettled
    ? null
    : (listedOwner ??
      (needLookup && lookup.answer?.kind === 'outcome' ? accountOwnerIn(lookup.answer.body.accounts, settledAccount) : null));
  const accountMissing = needLookup && lookup.answer?.kind === 'outcome' && !accountOwner;
  const companyChoices =
    candidates.answer?.kind === 'outcome' ? candidates.answer.body.parties.filter((c) => c.partyId !== draft.holder) : [];
  const blocked =
    (!revision && held.answer?.kind !== 'outcome') ||
    !draft.holder ||
    draft.holder === draft.counterparty ||
    (!amending &&
      (delivery
        ? !accountOwner || accountOwner.partyId !== draft.counterparty
        : !companyChoices.some((c) => c.partyId === draft.counterparty)));
  const counterpartyAdvice = deliveryCounterpartyAdvice(draft, accountOwner);

  const counterpartyOpen = !fixed;
  const ownerPartyId = accountOwner?.partyId ?? null;
  useEffect(() => {
    if (counterpartyAdvice === 'fill' && counterpartyOpen && ownerPartyId !== null) patch({ counterparty: ownerPartyId });
    // patch 每次渲染都是新函数，不进依赖：要跟的只有这三样。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counterpartyAdvice, counterpartyOpen, ownerPartyId]);
  // 高级组：null 即操作者还没点过，按 advancedGroupOpen 的缺省走（编号已在册时展开——这一笔是更新，让人看见序号）。
  const [advancedChoice, setAdvancedChoice] = useState<boolean | null>(null);
  const fieldLabels: Record<string, string> = {
    ...partyRelationshipGapLabels,
    'relationships[0].holder': delivery ? '代送单位' : '往来单位',
    'relationships[0].counterparty': delivery ? '客户单位' : '合作公司',
  };
  const takenIds = (!revision && held.answer?.kind === 'outcome' ? held.answer.body.relationships : (knownRelationships ?? [])).map(
    (row) => row.relationshipId,
  );
  const filled = withGeneratedRelationshipId(form.effectiveDraft, takenIds);
  const gaps = attempted ? partyRelationshipSubmitGaps(filled) : {};
  const serverDetail =
    form.state.kind === 'answered' && form.state.answer.kind === 'callerProblem' ? form.state.answer.detail : undefined;
  const problems = {
    ...form.problems,
    ...gaps,
    ...partyRelationshipServerProblems(serverDetail, form.effectiveDraft, { ...form.problems, ...gaps }),
  };
  const gapSummary = partyRelationshipGapSummary(gaps, (path) => fieldLabels[path] ?? path);
  // 修改时覆盖范围摆在外面，高级组里只剩编号、批准与序号，缺省收着——改的人不用看它们。
  const advancedOpen =
    (draft.approved && advancedChoice === null) ||
    advancedGroupOpen(
      advancedChoice,
      problems,
      deliveryScope || amending ? advancedOnlyPaths : advancedAndScopePaths,
      known !== undefined && !amending,
    );
  // 第几次更新是系统数的；只在改已有的关系时说一句，首次登记没有可说的。
  const revisionSummary = known ? [`这是关系 ${known.relationshipId} 的第 ${form.revision} 次登记`] : [];
  // 覆盖范围收在高级组里，收着时在摘要上说出登的是哪一句——人不展开也知道这段关系记成了管什么。
  const shownScope = draft.scope.trim() === '' ? defaultRelationshipScope : draft.scope.trim();
  const idSummary =
    draft.relationshipId !== ''
      ? `关系编号 ${draft.relationshipId}`
      : filled.relationshipId !== ''
        ? `关系编号 ${filled.relationshipId}（自动）`
        : '关系编号自动生成';
  const advancedSummary = [idSummary, ...revisionSummary, ...(deliveryScope || amending ? [] : [`覆盖范围：${shownScope}`])].join(
    '；',
  );

  const partyPicker = (side: 'holder' | 'counterparty') => {
    const holder = side === 'holder';
    const label = holder ? (delivery ? '代送单位 *' : '往来单位 *') : delivery ? '客户单位（由账户确定）' : '合作公司 *';
    const path = `relationships[0].${side}`;
    if (holder && !amending && parties?.kind === 'outcome' && parties.body.page.next) {
      const row = picked ?? parties.body.parties.find((p) => p.partyId === draft.holder);
      return (
        <Field label={label} path={path} problems={problems} as="div">
          {draft.holder && !row ? (
            <div>
              {draft.holder}{' '}
              <button disabled={locked} className="text-idpxyz-accent" type="button" onClick={() => patch({ holder: '' })}>
                重新选择
              </button>
            </div>
          ) : (
            <UnitPicker
              disabled={locked}
              row={row ?? null}
              exclude={delivery ? accountOwner?.partyId : undefined}
              onChange={(item) => {
                setPicked(item);
                patch({ holder: item?.partyId ?? '' });
              }}
            />
          )}
        </Field>
      );
    }
    const chooseCompany = !holder && !delivery && !amending;
    return (
      <ReferencePickerFor<BusinessPartyListResponseBody>
        label={label}
        path={path}
        problems={problems}
        value={draft[side]}
        locked={fixed || (!holder && delivery) || (chooseCompany && !companyChoices.length)}
        onChange={(value) => patch(holder ? { holder: value } : { counterparty: value })}
        answer={chooseCompany ? candidates.answer : parties}
        optionsOf={(body) =>
          businessPartyPickerOptions(body).filter((pick) =>
            chooseCompany ? pick.value !== draft.holder : !holder || amending || pick.value !== accountOwner?.partyId,
          )
        }
        emptyNote={chooseCompany ? '暂无可用的合作公司。' : '请先登记往来单位。'}
        readFace={chooseCompany ? '我方公司' : '往来单位'}
      />
    );
  };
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

      {delivery && !revision && accounts && accounts.kind !== 'outcome' && (
        <button type="button" className="self-start text-idpxyz-accent" onClick={accountQuery.retry}>
          客户账户读取失败，重新读取
        </button>
      )}
      {!revision && draft.holder && held.answer && held.answer.kind !== 'outcome' && (
        <button type="button" onClick={held.retry}>
          已有授权读取失败，重新读取
        </button>
      )}
      {!delivery && !amending && candidates.answer && candidates.answer.kind !== 'outcome' && (
        <button type="button" onClick={candidates.retry}>
          我方公司读取失败，重新读取
        </button>
      )}
      {draft.holder && draft.holder === draft.counterparty && (
        <p role="alert" className="text-idpxyz-danger">
          请选择不同的两家单位。
        </p>
      )}
      <FormGroup title={delivery ? '代送授权范围' : '合作双方'}>
        {partyPicker('holder')}
        {partyPicker('counterparty')}
        {!delivery && (
          <Field label="业务角色" path="relationships[0].role" problems={problems}>
            <select
              className="h-8 w-full rounded border border-idpxyz-border bg-idpxyz-bg px-2"
              aria-label="业务角色"
              disabled={fixed}
              value={draft.role}
              onChange={(e) => patch({ role: e.target.value })}
            >
              {roleOptions
                .filter((o) => o.value !== authorizedDeliveringPartyRole)
                .map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
            </select>
          </Field>
        )}
        {deliveryScope ? (
          <div className="party-relationship-scope min-w-0">
            <Field
              label="覆盖范围 *"
              path="relationships[0].scope"
              problems={draft.scopeCustomerAccount || attempted ? problems : {}}
              as="div"
            >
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
                    onChange={(event) => patch({ scopeCustomerAccount: event.target.value, counterparty: '' })}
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
                  <span>该账户属于 {accountOwner.name ?? accountOwner.partyId}，请核对客户单位。</span>
                  {counterpartyOpen ? (
                    <Button variant="outline" size="sm" onClick={() => patch({ counterparty: accountOwner.partyId })}>
                      使用账户所属单位
                    </Button>
                  ) : null}
                </p>
              ) : null}
              {accountOwner?.partyId === draft.holder && (
                <p role="alert" className="text-idpxyz-danger">
                  代送单位不能与客户单位相同。
                </p>
              )}
              {needLookup && lookup.answer && lookup.answer.kind !== 'outcome' && (
                <button className="text-idpxyz-accent" type="button" onClick={lookup.retry}>
                  客户账户读取失败，重新读取
                </button>
              )}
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
          {amending ? <span className="block type-body text-idpxyz-breadcrumb mt-1">可填写补充协议编号或沿用原单据。</span> : null}
        </Field>
        {amending && !deliveryScope ? scopeNoteField : null}
      </FormGroup>

      {/* 批准与「高级」两块都收着时各只有一行，够宽就并排（party-relationship-registration-form.css）；哪一块展开了就
              退回上下排。 */}
      <div className={`flex flex-col gap-4 ${!advancedOpen ? 'party-relationship-extras-collapsed' : ''}`}>
        {!revision && (
          <label className="flex items-center gap-2 type-body">
            <input
              type="checkbox"
              checked={draft.approved}
              disabled={locked}
              onChange={(event) => {
                patch({ approved: event.target.checked });
                setAdvancedChoice(event.target.checked);
              }}
            />
            已确认
            <span className="text-idpxyz-breadcrumb">未确认的授权不能用于送货交接。</span>
          </label>
        )}
        <AdvancedGroup open={advancedOpen} onToggle={() => setAdvancedChoice(!advancedOpen)} summary={advancedSummary}>
          <Field label="关系编号" path="relationships[0].relationshipId" problems={problems}>
            <Input
              value={draft.relationshipId}
              readOnly
              className="font-mono type-value"
              placeholder={filled.relationshipId || '选择单位和账户后自动生成'}
            />
            <span className="block type-body text-idpxyz-breadcrumb mt-1">
              {known ? '这个编号已登记，将保留历史版本。' : '根据双方和角色生成。'}
            </span>
          </Field>
          {draft.approved ? (
            <>
              <Field label="批准依据 *" path="relationships[0].approval.reference" problems={problems}>
                <Input
                  value={draft.approvalReference}
                  readOnly={locked}
                  className="font-mono type-value"
                  placeholder="批准单据或审核记录编号"
                  onChange={(event) => patch({ approvalReference: event.target.value })}
                />
              </Field>
              <WallTimeField
                label="批准时间 *"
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
    if (blocked || !form.canSend || Object.keys(nextGaps).length > 0) {
      const path = firstPartyRelationshipGapPath(nextGaps) ?? firstPartyRelationshipGapPath(form.problems);
      if (attempted) focusField(path);
      else pendingFocus.current = path;
      setAttempted(true);
      return;
    }
    // 新授权只在提交时分配编号，不把失败请求的编号绑定到下一次修改的双方。
    form.sendVia((sending, submitDraft) => {
      const sent = withGeneratedRelationshipId(sending, takenIds);

      return submitDraft(partyRelationshipPayloadOf(sent, timeZone), sent);
    });
  };
  if (delivery && !revision && accounts?.kind === 'outcome' && accounts.body.page.total === 0 && !draft.scopeCustomerAccount) {
    return (
      <div className="flex flex-wrap items-center gap-3 py-3 type-body">
        <div className="flex-1">
          <p className="type-section">还没有客户账户</p>
          <p className="mt-1 text-idpxyz-breadcrumb">登记客户账户后，才能指定代送单位、网点和授权期限。</p>
        </div>
        <Button variant="outline" size="sm" onClick={onCancel}>
          取消
        </Button>
        <a className="text-idpxyz-accent hover:underline" href="#/party-contracts?tab=accounts">
          查看客户账户
        </a>
      </div>
    );
  }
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
          <Button
            variant="default"
            size="sm"
            className={`${primaryActionClass} type-body`}
            onClick={save}
            disabled={locked || !form.canSend || blocked}
          >
            {locked ? '保存中…' : '保存'}
          </Button>
        </div>
      </div>
    </div>
  );
}
