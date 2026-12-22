import { useEffect, useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { RegistrationAnswerNote, type RegistrationPanelState } from '../../components/registration';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { currentDisplayTimeZone } from '../moment';
import { EnabledCurrencyPicker } from '../reference-data/EnabledCurrencyPicker';
import {
  commercialPolicyLoaders,
  listBusinessParties,
  listCustomerAccounts,
  listGroupLegalEntities,
  listResolutionKeys,
  registerResolutionKey,
  resolutionKeyOutcomeLabels,
  type CommercialPolicyListResponseBody,
  type ResolutionKeyRecord,
} from './api';
import { Field, SearchableSelect, useLoaded, type PickerOption } from './PublicationFormFields';
import { ChargeScopeInput } from './ReferenceSuggestions';
import { ScopePicker } from './ScopePicker';
import { SuggestedInput } from './reference-inputs';
import {
  WallTimeField,
  businessPartyPickerOptions,
  customerAccountPickerOptions,
  legalEntityPickerOptions,
} from './party-registration-fields';
import { problemNote } from './presentation';
import {
  emptyResolutionKeyDraft,
  latestResolutionKey,
  requiredBaseOptions,
  resolutionKeyDirty,
  resolutionKeyDraftForAccount,
  resolutionKeyDraftOf,
  resolutionKeyGaps,
  resolutionKeyPayload,
  resolutionKeyVersionLabel,
  withRequiredBase,
  type ResolutionKeyDraft,
} from './resolution-key-form';

interface ResolutionKeyFormProps {
  /** 已经知道是哪一户时给：列表上某一户的「修改」，或从往来单位过来登。登过的直接带出最新一版的内容。 */
  accountId?: string;
  /** 从往来单位过来时知道由哪家公司主体接；这一户登过的以册上的为准。 */
  companyId?: string;
  onRegistered?: () => void;
  onUnsavedChange?: (unsaved: boolean) => void;
}

/**
 * 「登记接单依据」的逐格表单：这个客户账户接单时按哪个公司主体、哪个范围、要哪几种商业依据去找。登过的账户改就是在最新一版上登新的
 * 一版，说从什么时候提交的委托起用，旧版留着。账户、公司主体与往来单位从各自的册里选，读不到时退回手填编号——在不在册由接单时
 * 判，读不到不等于没有。
 *
 * 已登的那一册读到之前不摆表单：先摆出来，人选了账户才发现它登过，填到一半的内容会被换掉。
 */
export function ResolutionKeyForm(props: ResolutionKeyFormProps) {
  const keysAnswer = useLoaded(listResolutionKeys);
  if (keysAnswer === null) return <p className="p-6 type-body text-idpxyz-textMuted">正在读已登的接单依据…</p>;
  return (
    <ResolutionKeyFields
      {...props}
      records={keysAnswer.kind === 'outcome' ? keysAnswer.body.keys : []}
      recordsUnread={keysAnswer.kind !== 'outcome'}
    />
  );
}

function ResolutionKeyFields({
  accountId,
  companyId = '',
  onRegistered,
  onUnsavedChange,
  records,
  recordsUnread,
}: ResolutionKeyFormProps & { records: readonly ResolutionKeyRecord[]; recordsUnread: boolean }) {
  const timeZone = currentDisplayTimeZone();
  const [opened, setOpened] = useState<ResolutionKeyDraft>(() =>
    accountId === undefined ? emptyResolutionKeyDraft() : resolutionKeyDraftForAccount({ ...emptyResolutionKeyDraft(), legalEntity: companyId }, accountId, records),
  );
  const [draft, setDraft] = useState<ResolutionKeyDraft>(opened);
  const [attempted, setAttempted] = useState(false);
  const [state, setState] = useState<RegistrationPanelState>({ kind: 'idle' });
  const accounts = useLoaded(listCustomerAccounts);
  const entities = useLoaded(listGroupLegalEntities);
  const parties = useLoaded(listBusinessParties);
  const creditPolicies = useLoaded(commercialPolicyLoaders.CREDIT_POLICY);
  const patch = (change: Partial<ResolutionKeyDraft>) => setDraft((current) => ({ ...current, ...change }));

  const dirty = resolutionKeyDirty(draft, records, opened);
  useEffect(() => {
    onUnsavedChange?.(dirty);
  }, [dirty]);

  const gaps = attempted ? resolutionKeyGaps(draft, timeZone) : [];
  const problems: Record<string, string[]> = {};
  for (const gap of gaps) (problems[gap.path] ??= []).push(gap.text);

  const recordOf = (id: string) => records.find((candidate) => candidate.customerAccountId === id);
  const record = recordOf(draft.customerAccountId);
  const latest = latestResolutionKey(record);
  // 填到一半时别人先登了一版：在旧的一版上改会被拒，这里先说出来，内容换不换由人点。
  const overtakenBy = latest !== null && latest.version > draft.baseVersion ? latest.version : null;

  const accountOptions =
    accounts?.kind === 'outcome'
      ? customerAccountPickerOptions(accounts.body).map((option) => {
          const registered = latestResolutionKey(recordOf(option.value));
          return registered === null ? option : { ...option, label: `${option.label} · 已登到${resolutionKeyVersionLabel(registered.version)}` };
        })
      : null;
  const entityOptions = entities?.kind === 'outcome' ? legalEntityPickerOptions(entities.body) : null;
  const partyOptions = parties?.kind === 'outcome' ? businessPartyPickerOptions(parties.body) : null;
  const accountParty =
    accounts?.kind === 'outcome'
      ? accounts.body.accounts.find((account) => account.accountId === draft.customerAccountId)?.customerPartyId
      : undefined;
  const settles = draft.requiredBases.includes('SETTLEMENT_POLICY');
  const credits = draft.requiredBases.includes('CREDIT_POLICY');
  const revising = draft.baseVersion > 0;

  const submit = () => {
    setAttempted(true);
    const payload = resolutionKeyPayload(draft, timeZone);
    if (payload === null) {
      setState({ kind: 'idle' });
      return;
    }
    setState({ kind: 'submitting' });
    void registerResolutionKey(payload).then((answer) => {
      setState({ kind: 'answered', answer });
      if (answer.kind === 'outcome' && answer.body.outcome === 'SAVED') {
        setOpened(emptyResolutionKeyDraft());
        setDraft(emptyResolutionKeyDraft());
        setAttempted(false);
        onRegistered?.();
      }
    });
  };
  const busy = state.kind === 'submitting';

  const picker = (
    path: 'customerAccountId' | 'legalEntity' | 'counterparty',
    label: string,
    options: PickerOption[] | null,
    loading: boolean,
    register: string,
    onPick: (value: string) => void = (value) => patch({ [path]: value }),
  ) =>
    options === null ? (
      <Input
        aria-label={label}
        value={draft[path]}
        disabled={busy}
        className="font-mono type-value"
        placeholder={loading ? `正在读${register}…` : `${register}读不到，先手填编号`}
        onChange={(event) => onPick(event.target.value)}
      />
    ) : (
      <SearchableSelect
        options={options}
        value={draft[path]}
        disabled={busy}
        ariaLabel={label}
        unknownNote={`${register}里没有这个编号`}
        onChange={onPick}
      />
    );

  return (
    <div className="flex-1 overflow-auto p-4">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 rounded border border-idpxyz-border bg-idpxyz-bg p-4">
        <p className="type-body text-idpxyz-textMuted">
          系统接这个账户的委托时，按这里去找合同、规则和政策。没登的账户，委托提交后接不下来。
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Field label="客户账户 *" path="customerAccountId" problems={problems} as="div">
            {picker('customerAccountId', '客户账户 *', accountOptions, accounts === null, '客户账户册', (next) =>
              setDraft((current) => resolutionKeyDraftForAccount(current, next, records)),
            )}
            {revising ? (
              <span className="mt-1 block type-body text-idpxyz-breadcrumb">
                这个账户已登到{resolutionKeyVersionLabel(draft.baseVersion)}，下面是它的内容。改好保存就是新的一版，旧版都留着。
              </span>
            ) : null}
            {overtakenBy !== null && !busy ? (
              <span className="mt-1 block type-body text-idpxyz-danger">
                这个账户刚被登到{resolutionKeyVersionLabel(overtakenBy)}，你填的还是在它之前的内容。
                <Button variant="outline" size="sm" className="ml-2" onClick={() => record && setDraft(resolutionKeyDraftOf(record))}>
                  换成{resolutionKeyVersionLabel(overtakenBy)}的内容
                </Button>
              </span>
            ) : null}
            {recordsUnread ? (
              <span className="mt-1 block type-body text-idpxyz-danger">
                这会儿读不到已登的接单依据，看不出这个账户登过没有；登过的在这里改不了。
              </span>
            ) : null}
          </Field>
          <Field label="公司主体 *" path="legalEntity" problems={problems} as="div">
            {picker('legalEntity', '公司主体 *', entityOptions, entities === null, '公司主体册')}
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">和这位客户签合同、承担服务责任的那一家。</span>
          </Field>
          {/* 范围独占一行：格里除了选单还有就地登记的两只输入框。 */}
          <div className="col-span-2">
            <ScopePicker
              label="商业范围 *"
              path="scope"
              problems={problems}
              value={draft.scope}
              locked={busy}
              onChange={(scope) => patch({ scope })}
              note="合同、规则包和各项政策发布在哪个范围，这里就选哪个。"
            />
          </div>
        </div>

        <Field label="接单要找齐哪几种依据 *" path="requiredBases" problems={problems} as="div">
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {requiredBaseOptions.map((option) => (
              <label key={option.value} className="inline-flex items-center gap-1 type-value text-idpxyz-text">
                <input
                  type="checkbox"
                  checked={draft.requiredBases.includes(option.value)}
                  disabled={busy}
                  onChange={(event) => setDraft((current) => withRequiredBase(current, option.value, event.target.checked))}
                />
                {option.label}
              </label>
            ))}
          </div>
          <span className="mt-1 block type-body text-idpxyz-breadcrumb">
            勾的每一种都要正好有一版适用；一版都没有，或同时有两版适用，委托都接不下来。合同写明不做财务控制的，不去找控制策略。
            <br />
            要冻结预付款，勾客户合同、结算政策和接受前财务控制策略；要查信用额度，再勾信用政策；要算索赔期限，勾客户服务规则。
          </span>
        </Field>

        {settles ? (
          <div className="grid grid-cols-2 gap-3 rounded border border-idpxyz-border p-3">
            <Field label="和谁结算 *" path="counterparty" problems={problems} as="div">
              {picker('counterparty', '和谁结算 *', partyOptions, parties === null, '往来单位册')}
              {accountParty && draft.counterparty !== accountParty ? (
                <Button variant="outline" size="sm" className="mt-1" disabled={busy} onClick={() => patch({ counterparty: accountParty })}>
                  用账户所属客户
                </Button>
              ) : null}
            </Field>
            <ChargeScopeInput
              label="费用范围 *"
              path="chargeScope"
              problems={problems}
              value={draft.chargeScope}
              locked={busy}
              onChange={(chargeScope) => patch({ chargeScope })}
            />
            <Field label="币种 *" path="currency" problems={problems}>
              <EnabledCurrencyPicker
                value={draft.currency}
                disabled={busy}
                ariaLabel="接单依据结算币种"
                onChange={(currency) => patch({ currency })}
              />
            </Field>
            <p className="col-span-2 type-body text-idpxyz-breadcrumb">
              这三格要和这位客户的结算政策写的一样，系统才找得到那份政策。
            </p>
          </div>
        ) : null}

        {credits ? (
          <div className="grid grid-cols-2 gap-3 rounded border border-idpxyz-border p-3">
            <SuggestedInput
              label="授权等级 *"
              path="creditLevel"
              problems={problems}
              value={draft.creditLevel}
              locked={busy}
              onChange={(creditLevel) => patch({ creditLevel })}
              options={creditPolicyOptions(creditPolicies?.kind === 'outcome' ? creditPolicies.body : undefined, 'authorityLevel')}
              hint="和信用政策上写的一样。"
            />
            <SuggestedInput
              label="费用类型 *"
              path="creditChargeType"
              problems={problems}
              value={draft.creditChargeType}
              locked={busy}
              onChange={(creditChargeType) => patch({ creditChargeType })}
              options={creditPolicyOptions(creditPolicies?.kind === 'outcome' ? creditPolicies.body : undefined, 'chargeType')}
              hint="和信用政策上写的一样。"
            />
          </div>
        ) : null}

        {revising ? (
          <div className="flex flex-col gap-2 rounded border border-idpxyz-border p-3">
            <span className="type-value text-idpxyz-text">新的一版从什么时候提交的委托起用</span>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2" role="radiogroup" aria-label="新的一版从什么时候起用">
              {(
                [
                  ['now', '从现在起'],
                  ['at', '指定时间'],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className="inline-flex items-center gap-1 type-value text-idpxyz-text">
                  <input type="radio" name="resolution-key-starts" checked={draft.starts === value} disabled={busy} onChange={() => patch({ starts: value })} />
                  {label}
                </label>
              ))}
            </div>
            {draft.starts === 'at' ? (
              <WallTimeField
                label="起用时间 *"
                path="startsAt"
                problems={problems}
                value={draft.startsAt}
                locked={busy}
                timeZone={timeZone}
                plain
                note={`按本地时间（${timeZone}）填。可以填以后，到时自动换；也可以填以前，用来更正登错的内容。`}
                onChange={(startsAt) => patch({ startsAt })}
              />
            ) : null}
            <p className="type-body text-idpxyz-breadcrumb">
              已经接下的委托不受影响。还没接下的，看它是什么时候提交的：在起用时间之后提交的用新的一版，之前的用旧版。
            </p>
          </div>
        ) : null}

        {gaps.length > 0 ? <p className="type-body text-idpxyz-danger">还有 {gaps.length} 处要改，见上面标红的格。</p> : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="default" className={primaryActionClass} disabled={busy} onClick={submit}>
            {busy ? '保存中…' : revising ? `保存为${resolutionKeyVersionLabel(draft.baseVersion + 1)}` : '保存'}
          </Button>
          <RegistrationAnswerNote
            state={state}
            owner={moduleInfoById['party-contracts'].owner}
            outcomeLabels={resolutionKeyOutcomeLabels}
            problemNote={problemNote}
          />
        </div>
      </div>
    </div>
  );
}

/** 信用政策上已经写着的等级或费用类型，供选；同一个写法只列一次。 */
function creditPolicyOptions(body: CommercialPolicyListResponseBody | undefined, dimension: 'authorityLevel' | 'chargeType'): PickerOption[] {
  const uses = new Map<string, Set<string>>();
  for (const policy of body?.kind === 'CREDIT_POLICY' ? body.policies : []) {
    uses.set(policy[dimension], (uses.get(policy[dimension]) ?? new Set<string>()).add(policy.objectId));
  }
  return [...uses].map(([value, policies]) => ({ value, label: `已用在信用政策 ${policies.size} 份` }));
}
