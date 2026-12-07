import { useEffect, useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { RegistrationAnswerNote, type RegistrationPanelState } from '../../components/registration';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { currentDisplayTimeZone } from '../moment';
import { EnabledCurrencyPicker } from '../reference-data/EnabledCurrencyPicker';
import {
  listBusinessParties,
  listCustomerAccounts,
  listGroupLegalEntities,
  listResolutionKeys,
  registerResolutionKey,
  resolutionKeyOutcomeLabels,
  resolutionKeyRegistrationEndpoint,
} from './api';
import { Field, SearchableSelect, useLoaded, type PickerOption } from './PublicationFormFields';
import { ScopePicker } from './ScopePicker';
import {
  WallTimeField,
  businessPartyPickerOptions,
  customerAccountPickerOptions,
  legalEntityPickerOptions,
} from './party-registration-fields';
import { problemNote } from './presentation';
import {
  emptyResolutionKeyDraft,
  requiredBaseOptions,
  resolutionKeyDirty,
  resolutionKeyGaps,
  resolutionKeyPayload,
  withRequiredBase,
  type ResolutionKeyDraft,
} from './resolution-key-form';

/**
 * 「登记解析键」的逐格表单：这个客户账户接单时按哪个范围、哪个责任法人、哪个选择锚点、要哪几种商业依据去解析。一个账户一行，
 * 登下就不改；再登同样的内容答已登记，换任何一格答内容冲突。账户、法人与往来单位从各自的册里选，读不到时退回手填编号——在不在册
 * 由接单时的解析判，读不到不等于没有。
 */
export function ResolutionKeyForm({
  onRegistered,
  onUnsavedChange,
}: {
  onRegistered?: () => void;
  onUnsavedChange?: (unsaved: boolean) => void;
}) {
  const timeZone = currentDisplayTimeZone();
  const [draft, setDraft] = useState<ResolutionKeyDraft>(emptyResolutionKeyDraft);
  const [attempted, setAttempted] = useState(false);
  const [state, setState] = useState<RegistrationPanelState>({ kind: 'idle' });
  const accounts = useLoaded(listCustomerAccounts);
  const entities = useLoaded(listGroupLegalEntities);
  const parties = useLoaded(listBusinessParties);
  const keysAnswer = useLoaded(listResolutionKeys);
  const registered = new Set(keysAnswer?.kind === 'outcome' ? keysAnswer.body.keys.map((key) => key.customerAccountId) : []);
  const patch = (change: Partial<ResolutionKeyDraft>) => setDraft((current) => ({ ...current, ...change }));

  const dirty = resolutionKeyDirty(draft);
  useEffect(() => {
    onUnsavedChange?.(dirty);
  }, [dirty]);

  const gaps = attempted ? resolutionKeyGaps(draft, timeZone) : [];
  const problems: Record<string, string[]> = {};
  for (const gap of gaps) (problems[gap.path] ??= []).push(gap.text);
  const accountOptions =
    accounts?.kind === 'outcome'
      ? customerAccountPickerOptions(accounts.body).map((option) =>
          registered.has(option.value) ? { ...option, label: `${option.label} · 已登解析键` } : option,
        )
      : null;
  const entityOptions = entities?.kind === 'outcome' ? legalEntityPickerOptions(entities.body) : null;
  const partyOptions = parties?.kind === 'outcome' ? businessPartyPickerOptions(parties.body) : null;
  const accountParty =
    accounts?.kind === 'outcome'
      ? accounts.body.accounts.find((account) => account.accountId === draft.customerAccountId)?.customerPartyId
      : undefined;
  const settles = draft.requiredBases.includes('SETTLEMENT_POLICY');
  const credits = draft.requiredBases.includes('CREDIT_POLICY');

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
      if (answer.kind === 'outcome' && (answer.body.outcome === 'SAVED' || answer.body.outcome === 'ALREADY_REGISTERED')) {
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
  ) =>
    options === null ? (
      <Input
        aria-label={label}
        value={draft[path]}
        disabled={busy}
        className="font-mono type-value"
        placeholder={loading ? `正在读${register}…` : `${register}读不到，先手填编号`}
        onChange={(event) => patch({ [path]: event.target.value })}
      />
    ) : (
      <SearchableSelect
        options={options}
        value={draft[path]}
        disabled={busy}
        ariaLabel={label}
        unknownNote={`${register}里没有这个编号`}
        onChange={(next) => patch({ [path]: next })}
      />
    );

  return (
    <div className="flex-1 overflow-auto p-4">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 rounded border border-idpxyz-border bg-idpxyz-bg p-4">
        <p className="type-body text-idpxyz-textMuted">
          接单时，系统按这一行去找这个账户适用的商业依据：在哪个商业范围、以哪个责任法人、按哪个时点选版本、要哪几种依据。没登解析键的账户，接单停在「商业解析键未配置」。
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Field label="客户账户 *" path="customerAccountId" problems={problems} as="div">
            {picker('customerAccountId', '客户账户 *', accountOptions, accounts === null, '客户账户册')}
            {registered.has(draft.customerAccountId) ? (
              <span className="mt-1 block type-body text-idpxyz-danger">
                这个账户已经登过解析键。一行登下就不改：再登同样的内容答已登记，换任何一格答内容冲突。
              </span>
            ) : null}
          </Field>
          <ScopePicker
            label="商业范围 *"
            path="scope"
            problems={problems}
            value={draft.scope}
            locked={busy}
            onChange={(scope) => patch({ scope })}
            note="合同、规则包与各项政策发布在哪个范围，这里就选哪个。"
          />
          <Field label="责任法人 *" path="legalEntity" problems={problems} as="div">
            {picker('legalEntity', '责任法人 *', entityOptions, entities === null, '法人册')}
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">和这位客户签合同、承担服务责任的本公司法人。</span>
          </Field>
          <Field label="锚点政策版本 *" path="anchorPolicyVersion" problems={problems}>
            <Input
              value={draft.anchorPolicyVersion}
              disabled={busy}
              className="font-mono type-value"
              placeholder="如 ANCHOR-POLICY-01"
              onChange={(event) => patch({ anchorPolicyVersion: event.target.value })}
            />
          </Field>
          <WallTimeField
            label="锚点时刻 *"
            path="anchorAt"
            problems={problems}
            value={draft.anchorAt}
            locked={busy}
            timeZone={timeZone}
            note="账户级的受理前估价与信用按这个时刻选版本；每一笔委托接受时按那一版提交的发生时间选。"
            plain
            onChange={(value) => patch({ anchorAt: value })}
          />
        </div>

        <Field label="必需依据 *" path="requiredBases" problems={problems} as="div">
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
            勾的每一种都要恰好有一版适用：没发布答未配置，同时两版命中答适用冲突。要冻结预付款就勾结算政策（连同客户合同）；要索赔期限与材料就勾客户服务规则。
          </span>
        </Field>

        {settles ? (
          <div className="grid grid-cols-2 gap-3 rounded border border-idpxyz-border p-3">
            <Field label="结算相对方 *" path="counterparty" problems={problems} as="div">
              {picker('counterparty', '结算相对方 *', partyOptions, parties === null, '往来单位册')}
              {accountParty && draft.counterparty !== accountParty ? (
                <Button variant="outline" className="mt-1" disabled={busy} onClick={() => patch({ counterparty: accountParty })}>
                  用账户所属客户
                </Button>
              ) : null}
            </Field>
            <Field label="费用范围 *" path="chargeScope" problems={problems}>
              <Input
                value={draft.chargeScope}
                disabled={busy}
                className="font-mono type-value"
                placeholder="与结算政策上的费用范围同一个"
                onChange={(event) => patch({ chargeScope: event.target.value })}
              />
            </Field>
            <Field label="币种 *" path="currency" problems={problems}>
              <EnabledCurrencyPicker
                value={draft.currency}
                disabled={busy}
                ariaLabel="解析键结算币种"
                onChange={(currency) => patch({ currency })}
              />
            </Field>
            <p className="col-span-2 type-body text-idpxyz-breadcrumb">
              这三格要和这位客户的结算政策对得上；结算政策挂哪一版合同由解析出的合同定，这里不选合同。
            </p>
          </div>
        ) : null}

        {credits ? (
          <div className="grid grid-cols-2 gap-3 rounded border border-idpxyz-border p-3">
            <Field label="商业权限等级 *" path="creditLevel" problems={problems}>
              <Input
                value={draft.creditLevel}
                disabled={busy}
                className="font-mono type-value"
                onChange={(event) => patch({ creditLevel: event.target.value })}
              />
            </Field>
            <Field label="费用类型 *" path="creditChargeType" problems={problems}>
              <Input
                value={draft.creditChargeType}
                disabled={busy}
                className="font-mono type-value"
                onChange={(event) => patch({ creditChargeType: event.target.value })}
              />
            </Field>
          </div>
        ) : null}

        {gaps.length > 0 ? <p className="type-body text-idpxyz-danger">还有 {gaps.length} 处要改，见上面标红的格。</p> : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="default" className={primaryActionClass} disabled={busy} onClick={submit}>
            {busy ? '登记中…' : '登记'}
          </Button>
          <RegistrationAnswerNote
            state={state}
            owner={moduleInfoById['party-contracts'].owner}
            outcomeLabels={resolutionKeyOutcomeLabels}
            problemNote={problemNote}
          />
        </div>
        <p className="type-caption text-idpxyz-breadcrumb">
          按本地时刻（{timeZone}）填。登记后不能改这一行。POST {resolutionKeyRegistrationEndpoint}
        </p>
      </div>
    </div>
  );
}
