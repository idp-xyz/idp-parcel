import { useEffect, useState } from 'react';
import { Input } from '@idpxyz/ui-primitives';
import type { RegistrationPanelState } from '../../components/registration';
import type { ChannelAccountUseStart } from './channel-product-catalog-address';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { channelAccountUseOutcomeLabels, listBusinessParties, listGroupLegalEntities, registerCommercial } from './api';
import { channelProductOptionsOf, channelStartProblem, startNotBeforeChannel } from './channel-product-form';
import {
  channelAccountUseDirty,
  channelAccountUseGaps,
  channelAccountUsePayload,
  emptyChannelAccountUseDraft,
  liveUsesLike,
  newAuthorizationId,
  ourCompanyOptions,
  type ChannelAccountUseDraft,
} from './channel-account-use-form';
import { Field, Problems, SearchableSelect, useLoaded } from './PublicationFormFields';
import { WallTimeField, businessPartyPickerOptions } from './party-registration-fields';
import { RegisterFormFooter } from './RegisterFormFooter';
import { ScopePicker } from './ScopePicker';
import { everyChannelAccountUse, everyChannelProduct } from './whole-register';

/**
 * 「登记账号使用授权」的表单：在哪个渠道、用哪个账号、账号由谁提供、我们哪家公司用、管哪片业务、到什么时候。账号缺省认渠道服务方
 * 开给我们的；客户自带或关联公司名下的另选单位。我们这一方只从公司主体里选。授权编号由系统起。
 */
export function ChannelAccountUseForm({
  channel = '',
  from,
  onSaved,
  onUnsavedChange,
}: {
  /** 从某个渠道产品点过来时已经选好的渠道。 */
  channel?: string;
  /** 从往来单位过来时知道的：用谁的账号、给我们哪家公司用。 */
  from?: ChannelAccountUseStart;
  onSaved: (account: string) => void;
  onUnsavedChange?: (unsaved: boolean) => void;
}) {
  const timeZone = currentDisplayTimeZone();
  const [opened] = useState<ChannelAccountUseDraft>(() => ({
    ...emptyChannelAccountUseDraft(),
    channel,
    ...(from ? { holder: 'other' as const, otherHolder: from.holder, grantee: from.company } : {}),
    effectiveStartsAt: wallTimeOf(new Date(), timeZone),
  }));
  const [draft, setDraft] = useState<ChannelAccountUseDraft>(opened);
  const [attempted, setAttempted] = useState(false);
  const [state, setState] = useState<RegistrationPanelState>({ kind: 'idle' });
  const parties = useLoaded(listBusinessParties);
  const entities = useLoaded(listGroupLegalEntities);
  const channelsAnswer = useLoaded(everyChannelProduct);
  const usesAnswer = useLoaded(everyChannelAccountUse);
  const patch = (change: Partial<ChannelAccountUseDraft>) => setDraft((current) => ({ ...current, ...change }));

  const channels = channelsAnswer?.kind === 'outcome' ? channelsAnswer.body : null;
  const uses = usesAnswer?.kind === 'outcome' ? usesAnswer.body : null;
  const partyNames = new Map(parties?.kind === 'outcome' ? parties.body.parties.map((party) => [party.partyId, party.partyName]) : []);
  const companies = entities?.kind === 'outcome' ? ourCompanyOptions(entities.body) : null;
  const chosen = channels?.find((row) => row.channelProductId === draft.channel);
  const provider = chosen?.providerPartyId ?? '';

  // 只有一家公司的租户不必每次点一下。
  const onlyCompany = companies?.length === 1 ? companies[0].value : '';
  const effective: ChannelAccountUseDraft = { ...draft, grantee: draft.grantee || onlyCompany };
  const dirty = channelAccountUseDirty(draft, opened);
  useEffect(() => {
    onUnsavedChange?.(dirty);
  }, [dirty]);

  const gaps = attempted ? channelAccountUseGaps(effective, timeZone) : [];
  const problems: Record<string, string[]> = {};
  for (const gap of gaps) (problems[gap.path] ??= []).push(gap.text);
  const misfit = chosen ? channelStartProblem(chosen, draft.effectiveStartsAt, timeZone) : null;
  if (misfit !== null) problems.channel = [...(problems.channel ?? []), misfit];
  const now = new Date();
  const alike = liveUsesLike(draft, uses ?? [], now);

  const submit = () => {
    setAttempted(true);
    const payload =
      uses === null || misfit !== null ? null : channelAccountUsePayload(effective, { provider, authorizationId: newAuthorizationId(draft.channel, uses) }, timeZone);
    if (payload === null) {
      setState({ kind: 'idle' });
      return;
    }
    setState({ kind: 'submitting' });
    void registerCommercial('channel-account-use', payload).then((answer) => {
      if (answer.kind === 'outcome' && (answer.body.outcome === 'REGISTERED' || answer.body.outcome === 'ALREADY_REGISTERED')) {
        onSaved(payload.account);
        return;
      }
      setState({ kind: 'answered', answer });
    });
  };
  const busy = state.kind === 'submitting';

  // 渠道册定着服务方、授权册定着编号，缺一本都组不出一笔，不给填到最后才说不行。
  if (channelsAnswer === null || usesAnswer === null) return <p className="p-6 type-body text-idpxyz-textMuted">正在读渠道产品与已有的授权…</p>;
  if (channels === null || uses === null) return <p className="p-6 type-body text-idpxyz-textMuted">渠道产品或已有的授权这会儿读不到，稍后刷新再试。</p>;
  if (channels.length === 0) return <p className="p-6 type-body text-idpxyz-textMuted">还没有登记任何渠道产品。先到「渠道产品」签登记，再回来登授权。</p>;

  const providerWords = provider === '' ? '渠道服务方' : `渠道服务方（${partyNames.get(provider) ?? provider}）`;
  return (
    <div className="flex-1 overflow-auto p-4">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 rounded border border-idpxyz-border bg-idpxyz-bg p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Field label="渠道产品 *" path="channel" problems={problems} as="div">
            <SearchableSelect
              options={channelProductOptionsOf(channels, partyNames, now)}
              value={draft.channel}
              disabled={busy}
              ariaLabel="渠道产品 *"
              unknownNote="渠道产品册里没有这个编号"
              onChange={(value) =>
                patch({
                  channel: value,
                  effectiveStartsAt: startNotBeforeChannel(draft.effectiveStartsAt, channels.find((row) => row.channelProductId === value), timeZone),
                })
              }
            />
          </Field>
          <Field label="账号 *" path="account" problems={problems}>
            <Input
              value={draft.account}
              disabled={busy}
              className="font-mono type-value"
              placeholder="下单用的业务账号，不是登录密码"
              onChange={(event) => patch({ account: event.target.value })}
            />
          </Field>
        </div>

        <fieldset className="flex flex-col gap-2" disabled={busy}>
          <legend className="mb-1 type-body text-idpxyz-breadcrumb">账号由谁提供 *</legend>
          <label className="flex items-center gap-1.5 type-value text-idpxyz-text">
            <input type="radio" name="account-holder" checked={draft.holder === 'provider'} onChange={() => patch({ holder: 'provider' })} />
            {providerWords}开给我们的
          </label>
          <label className="flex items-center gap-1.5 type-value text-idpxyz-text">
            <input type="radio" name="account-holder" checked={draft.holder === 'other'} onChange={() => patch({ holder: 'other' })} />
            别的单位的账号，借给我们用（客户自带、关联公司名下的）
          </label>
          {draft.holder === 'other' ? (
            <div className="pl-5">
              {parties?.kind === 'outcome' ? (
                <SearchableSelect
                  options={businessPartyPickerOptions(parties.body)}
                  value={draft.otherHolder}
                  disabled={busy}
                  ariaLabel="提供账号的单位 *"
                  unknownNote="往来单位册里没有这个编号"
                  onChange={(value) => patch({ otherHolder: value })}
                />
              ) : (
                <Input
                  aria-label="提供账号的单位 *"
                  value={draft.otherHolder}
                  disabled={busy}
                  className="font-mono type-value"
                  placeholder={parties === null ? '正在读往来单位…' : '往来单位读不到，先手填编号'}
                  onChange={(event) => patch({ otherHolder: event.target.value })}
                />
              )}
              <Problems lines={problems.otherHolder ?? []} />
            </div>
          ) : null}
        </fieldset>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Field label="我们哪家公司用 *" path="grantee" problems={problems} as="div">
            {companies === null ? (
              <p className="type-body text-idpxyz-textMuted">{entities === null ? '正在读公司主体…' : '公司主体这会儿读不到，稍后刷新再试。'}</p>
            ) : (
              <SearchableSelect
                options={companies}
                value={effective.grantee}
                disabled={busy}
                ariaLabel="我们哪家公司用 *"
                unknownNote="公司主体里没有这一家"
                onChange={(value) => patch({ grantee: value })}
              />
            )}
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">要和这些运单的责任法人是同一家，不然出面单会停下。</span>
          </Field>
          <ScopePicker
            label="业务范围 *"
            path="scope"
            problems={problems}
            value={draft.scope}
            locked={busy}
            onChange={(scope) => patch({ scope })}
            note="这笔授权管哪一片业务。"
          />
        </div>

        {alike.length > 0 ? (
          <p className="rounded border border-idpxyz-border bg-idpxyz-inputBg px-3 py-2 type-body leading-5 text-idpxyz-text">
            这个渠道在这片业务上已经有有效的授权（账号 {alike.map((use) => use.account).join('、')}）。只想改有效期，回列表点开那一笔再点「改有效期」；换一个账号才在这里另登。
          </p>
        ) : null}

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <WallTimeField
            label="开始时间 *"
            path="effectiveStartsAt"
            problems={problems}
            value={draft.effectiveStartsAt}
            locked={busy}
            timeZone={timeZone}
            note="渠道产品那时要已经在用。"
            plain
            onChange={(value) => patch({ effectiveStartsAt: value })}
          />
          <WallTimeField
            label="结束时间"
            path="effectiveEndsAt"
            problems={problems}
            value={draft.effectiveEndsAt}
            locked={busy}
            timeZone={timeZone}
            note="没有约定截止就留空；提前收回用「撤销」。"
            plain
            onChange={(value) => patch({ effectiveEndsAt: value })}
          />
          <WallTimeField
            label="对方给出授权的时间 *"
            path="publishedAt"
            problems={problems}
            value={draft.publishedAt}
            locked={busy}
            timeZone={timeZone}
            plain
            shortcuts={[
              { label: '和开始时间相同', value: draft.effectiveStartsAt },
              { label: '现在', value: wallTimeOf(now, timeZone) },
            ]}
            onChange={(value) => patch({ publishedAt: value })}
          />
        </div>
        <div>
          <label className="flex items-center gap-1.5 type-value text-idpxyz-text">
            <input type="checkbox" checked={draft.agreed} disabled={busy} onChange={(event) => patch({ agreed: event.target.checked })} />
            对方已经同意我们用这个账号
          </label>
          <Problems lines={problems.agreed ?? []} />
        </div>

        <RegisterFormFooter
          gapCount={gaps.length + (attempted && misfit !== null ? 1 : 0)}
          state={state}
          outcomeLabels={channelAccountUseOutcomeLabels}
          onSubmit={submit}
          timeZone={timeZone}
          note="登记后可以改有效期或撤销；换账号、换渠道、换一方或换业务范围要另登一笔。"
        />
      </div>
    </div>
  );
}
