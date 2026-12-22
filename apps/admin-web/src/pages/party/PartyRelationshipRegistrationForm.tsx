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
import { Field, Problems, ReferencePickerFor, fieldLabel, selectClass } from './PublicationFormFields';
import { authorizedDeliveringPartyRole } from './authorized-delivery-scope';
import {
  FormGroup,
  WallTimeField,
  businessPartyPickerOptions,
  customerAccountPickerOptions,
  useRegistrationForm,
} from './party-registration-fields';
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
import { useNodeNames } from '../network/use-place-names';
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
  /** `all` 是这一次一起登的几段；一次只登一段的不给。 */
  onRegistered: (sent: PartyRelationshipDraft | null, all?: readonly PartyRelationshipDraft[]) => void;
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
   * 开头那段说明（party-relationship-form.ts 的 partyRelationshipFormIntro）调用方已经摆在别处时给——往来单位的右栏把它
   * 摆在表头上，表单省下一行的高。
   */
  introHidden?: boolean;
  /**
   * 打开时就带着的内容（批准一段待确认的关系：party-relationship-form.ts 的 partyRelationshipApprovalPrefill）。算在空白草稿里：
   * 人还什么都没填，不算有没提交的输入。只在挂载时读；换一段由调用方换 key 重挂。
   */
  prefill?: Partial<PartyRelationshipDraft>;
  /**
   * 修改一段生效中的关系（party-relationship-form.ts 的 partyRelationshipAmendPrefill）：只放开结束时间、合作范围的那句备注与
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

/** 「网点」那一格的提示：登记过的网点。读不到就没有提示，照样能手填。 */
function NodeOptions({ id }: { id: string }) {
  const names = useNodeNames();
  return (
    <datalist id={id}>
      {[...names].map(([code, name]) => (
        <option key={code} value={code} label={name} />
      ))}
    </datalist>
  );
}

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
  // 对方由账户带出来，不是人填的：并进空白草稿，光这一格变了不算有没保存的内容。
  const derived = useRef('');
  const form = useRegistrationForm<PartyRelationshipDraft>({
    kind,
    empty: () => ({
      ...emptyPartyRelationshipDraft(),
      scope: defaultRelationshipScope,
      effectiveStartsAt: openedAt,
      approved: revision,
      approvedAt: '',
      counterparty: derived.current,
      ...prefill,
    }),
    suggestion: (draft) => suggestedPartyRelationshipRevision(knownRelationships, draft.relationshipId),
    localProblems: (value, zone) => {
      const issues = partyRelationshipLocalProblems(value, zone);
      if (value.effectiveEndsAt && instant(value.effectiveEndsAt, zone) <= instant(value.effectiveStartsAt, zone))
        issues['relationships[0].effectiveEndsAt'] = ['结束时间须晚于开始时间'];
      if (value.approved && instant(value.approvedAt, zone) > Date.now()) issues['relationships[0].approval.approvedAt'] = ['批准时间不能晚于现在'];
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
  const listId = useId();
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
    if (counterpartyAdvice !== 'fill' || !counterpartyOpen || ownerPartyId === null) return;
    derived.current = ownerPartyId;
    patch({ counterparty: ownerPartyId });
    // patch 每次渲染都是新函数，不进依赖：要跟的只有这三样。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counterpartyAdvice, counterpartyOpen, ownerPartyId]);
  const fieldLabels: Record<string, string> = {
    ...partyRelationshipGapLabels,
    'relationships[0].holder': delivery ? '代送单位' : '往来单位',
    'relationships[0].counterparty': delivery ? '客户账户' : '合作公司',
    'relationships[0].scope': delivery ? '客户账户' : '合作范围',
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
  const partyPicker = (side: 'holder' | 'counterparty') => {
    const holder = side === 'holder';
    const label = holder ? (delivery ? '代送单位 *' : '往来单位 *') : '合作公司 *';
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
        locked={fixed || (chooseCompany && !companyChoices.length)}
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
    // 代送授权没有单独的「客户」一格，缺客户就是缺账户。
    const at = delivery && path === 'relationships[0].counterparty' ? 'relationships[0].scope' : path;
    const host = formRoot.current.querySelector(`[data-field-path="${CSS.escape(at)}"]`);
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
  // 授权交付方以外的角色，这一格是一句备注，待确认与已生效时都能改。
  const scopeNoteField = (
    <Field label="合作范围" path="relationships[0].scope" problems={problems}>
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
  // 已登记的那一段再登一版必须带批准：确认与修改时就是来填这两格的。
  const approvalFields = draft.approved ? (
    <FormGroup title="批准">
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
        shortcuts={[{ label: '现在', value: wallTimeOf(new Date().toISOString(), timeZone) }]}
      />
    </FormGroup>
  ) : null;

  const body = (
    <>
      {amending ? (
        <p className="type-body leading-5 text-idpxyz-breadcrumb">{partyRelationshipAmendIntro(draft.role)}</p>
      ) : introHidden ? null : (
        <p className="type-body text-idpxyz-breadcrumb">{partyRelationshipFormIntro}</p>
      )}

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
      {revision && !amending ? approvalFields : null}
      {/* 修改时双方、角色、开始时间与授权范围都不能动，不摆成点不动的格子；说的是哪一段在调用方的表头上。 */}
      {amending ? null : (
        <FormGroup title={delivery ? '谁替谁送' : '合作双方'}>
          {partyPicker('holder')}
          {delivery ? null : partyPicker('counterparty')}
          {!delivery && (
            <Field label="业务角色" path="relationships[0].role" problems={problems}>
              <select
                className={selectClass}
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
            <>
              <Field label="客户账户 *" path="relationships[0].scope" problems={draft.scopeCustomerAccount || attempted ? problems : {}}>
                {/* 账户册读口分页：能直接输入、带第一页候选作提示，不做成只列得出第一页的选单（票 party-commercial-uiux/13）。 */}
                <Input
                  value={draft.scopeCustomerAccount}
                  readOnly={locked}
                  list={accountOptions.length > 0 ? listId + 'accounts' : undefined}
                  className="font-mono type-value"
                  placeholder="选一个，或直接输入账户编码"
                  onChange={(event) => patch({ scopeCustomerAccount: event.target.value, counterparty: '' })}
                />
                {accountOptions.length > 0 ? (
                  <datalist id={listId + 'accounts'}>
                    {accountOptions.map((option) => (
                      <option key={option.value} value={option.value} label={option.label} />
                    ))}
                  </datalist>
                ) : null}
                {/* 授权是账户所属的单位给的，客户是谁由账户定，不另摆一格。 */}
                <span className="mt-1 block type-body text-idpxyz-breadcrumb">
                  {accountOwner && counterpartyAdvice === null ? `替 ${accountOwner.name ?? accountOwner.partyId} 送货` : '替哪个客户账户送货'}
                </span>
                {accountOwner && counterpartyAdvice === 'mismatch' ? (
                  <span className="mt-1 flex flex-wrap items-center gap-2 type-body text-[color:var(--ds-status-warning-fg)]">
                    <span>这个账户现在属于 {accountOwner.name ?? accountOwner.partyId}，和登记时的客户不是同一家。</span>
                    <Button variant="outline" size="sm" className="type-body" disabled={locked} onClick={() => patch({ counterparty: accountOwner.partyId })}>
                      改成账户所属的客户
                    </Button>
                  </span>
                ) : null}
                {accountOwner?.partyId === draft.holder && (
                  <span role="alert" className="mt-1 block type-body text-idpxyz-danger">
                    代送单位不能是客户自己。
                  </span>
                )}
                {needLookup && lookup.answer && lookup.answer.kind !== 'outcome' && (
                  <button className="mt-1 type-body text-idpxyz-accent" type="button" onClick={lookup.retry}>
                    客户账户读取失败，重新读取
                  </button>
                )}
                {accountMissing ? (
                  <span className="mt-1 block type-body text-[color:var(--ds-status-warning-fg)]">客户账户里没有找到这个编码，请核对。</span>
                ) : null}
              </Field>
              <label className="block min-w-0">
                <span className={fieldLabel}>网点</span>
                <Input
                  value={draft.scopeNode}
                  readOnly={locked}
                  list={listId + 'nodes'}
                  className="font-mono type-value"
                  placeholder="留空即不限网点"
                  onChange={(event) => patch({ scopeNode: event.target.value })}
                />
                <NodeOptions id={listId + 'nodes'} />
                <span className="mt-1 block type-body text-idpxyz-breadcrumb">只准送到一个网点时才填，填网点编码。</span>
              </label>
            </>
          ) : null}
        </FormGroup>
      )}

      <FormGroup title="有效期与依据">
        {amending ? null : (
          <WallTimeField
            label="开始时间 *"
            path="relationships[0].effectiveStartsAt"
            problems={problems}
            value={draft.effectiveStartsAt}
            locked={locked}
            timeZone={timeZone}
            onChange={(effectiveStartsAt) => patch({ effectiveStartsAt })}
          />
        )}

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
        {deliveryScope ? null : scopeNoteField}
      </FormGroup>

      {amending ? approvalFields : null}
      {!revision ? (
        <>
          <label className="flex items-center gap-2 type-body">
            <input type="checkbox" checked={draft.approved} disabled={locked} onChange={(event) => patch({ approved: event.target.checked })} />
            已确认
            <span className="text-idpxyz-breadcrumb">未确认的授权不能用于送货交接。</span>
          </label>
          {approvalFields}
        </>
      ) : null}
      {/* 编号与第几次登记是系统定的，只说一句，不摆成格子。 */}
      <div data-field-path="relationships[0].relationshipId" className="type-body text-idpxyz-breadcrumb">
        关系编号 <span className="break-all font-mono">{filled.relationshipId || '选好单位和账户后自动生成'}</span>
        {known ? `，这是第 ${form.revision} 次登记，以前的都保留` : ''}
        <Problems lines={problems['relationships[0].relationshipId']} />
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
      {/* 表单比右栏高时，动作行贴在底边，保存一直看得见。 */}
      <div className="sticky bottom-0 z-[1] flex flex-wrap items-start justify-between gap-3 border-t border-idpxyz-border bg-idpxyz-bg py-3">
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
            disabled={locked}
          >
            {locked ? '保存中…' : !revision || amending ? '保存' : delivery ? '确认授权' : '确认合作'}
          </Button>
        </div>
      </div>
    </div>
  );
}
