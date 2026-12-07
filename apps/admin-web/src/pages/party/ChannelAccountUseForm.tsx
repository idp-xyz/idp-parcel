import { useEffect, useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { RegistrationAnswerNote, RegistrationPanel, type RegistrationPanelState } from '../../components/registration';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { currentDisplayTimeZone } from '../moment';
import {
  channelAccountUseOutcomeLabels,
  commercialRegistrationEndpoints,
  listBusinessParties,
  listChannelAccountUses,
  listChannelProducts,
  registerCommercial,
} from './api';
import { Field, SearchableSelect, useLoaded } from './PublicationFormFields';
import { ScopePicker } from './ScopePicker';
import { WallTimeField, businessPartyPickerOptions } from './party-registration-fields';
import { problemNote, registrationSnapshotHints, registrationTitles } from './presentation';
import { channelProductOptionsOf } from './channel-product-form';
import {
  businessStandingOptions,
  channelAccountUseDirty,
  channelAccountUseGaps,
  channelAccountUsePayload,
  emptyChannelAccountUseDraft,
  nextAuthorizationRevisionOf,
  technicalStandingOptions,
  type BusinessStanding,
  type ChannelAccountUseDraft,
  type TechnicalStanding,
} from './channel-account-use-form';
import { revisionFollowingId } from './revision-suggestion';

/**
 * 「登记账号使用授权」的逐格表单：账号持有人允许被授权人在哪个渠道产品上、哪个范围里、哪段期间用这个账号。渠道只从渠道产品
 * 册里选——服务端只收已登记、在授权开始那一刻有效的渠道产品。技术上能不能连与业务上给没给授权两格分开如实填；业务未授权时服务端不登。
 *
 * 换范围是另一笔授权（另起编号），不是这一笔的下一修订；结束授权走撤销，不在这里改。
 */
export function ChannelAccountUseForm({
  onRegistered,
  onUnsavedChange,
}: {
  onRegistered?: () => void;
  onUnsavedChange?: (unsaved: boolean) => void;
}) {
  const timeZone = currentDisplayTimeZone();
  const [draft, setDraft] = useState<ChannelAccountUseDraft>(emptyChannelAccountUseDraft);
  const [attempted, setAttempted] = useState(false);
  const [state, setState] = useState<RegistrationPanelState>({ kind: 'idle' });
  const [snapshotUnsaved, setSnapshotUnsaved] = useState(false);
  const parties = useLoaded(listBusinessParties);
  const channels = useLoaded(listChannelProducts);
  const usesAnswer = useLoaded(listChannelAccountUses);
  const uses = usesAnswer?.kind === 'outcome' ? usesAnswer.body.channelAccountUses : [];
  const patch = (change: Partial<ChannelAccountUseDraft>) => setDraft((current) => ({ ...current, ...change }));

  const dirty = channelAccountUseDirty(draft) || snapshotUnsaved;
  useEffect(() => {
    onUnsavedChange?.(dirty);
  }, [dirty]);

  const gaps = attempted ? channelAccountUseGaps(draft, timeZone) : [];
  const problems: Record<string, string[]> = {};
  for (const gap of gaps) (problems[gap.path] ??= []).push(gap.text);
  const partyOptions = parties?.kind === 'outcome' ? businessPartyPickerOptions(parties.body) : null;
  const partyNames = new Map(parties?.kind === 'outcome' ? parties.body.parties.map((party) => [party.partyId, party.partyName]) : []);
  const channelOptions =
    channels?.kind === 'outcome' ? channelProductOptionsOf(channels.body.channelProducts, partyNames, new Date()) : null;

  const submit = () => {
    setAttempted(true);
    const payload = channelAccountUsePayload(draft, timeZone);
    if (payload === null) {
      setState({ kind: 'idle' });
      return;
    }
    setState({ kind: 'submitting' });
    void registerCommercial('channel-account-use', payload).then((answer) => {
      setState({ kind: 'answered', answer });
      if (answer.kind === 'outcome' && (answer.body.outcome === 'REGISTERED' || answer.body.outcome === 'ALREADY_REGISTERED')) {
        setDraft(emptyChannelAccountUseDraft());
        setAttempted(false);
        onRegistered?.();
      }
    });
  };
  const busy = state.kind === 'submitting';

  // 往来单位册读不到时退回手填编号：在不在册由服务端判，读不到不等于没有。
  const partyPicker = (path: 'grantor' | 'grantee', label: string) =>
    partyOptions === null ? (
      <Input
        aria-label={label}
        value={draft[path]}
        disabled={busy}
        className="font-mono type-value"
        placeholder={parties === null ? '正在读往来单位…' : '往来单位读不到，先手填编号'}
        onChange={(event) => patch({ [path]: event.target.value })}
      />
    ) : (
      <SearchableSelect
        options={partyOptions}
        value={draft[path]}
        disabled={busy}
        ariaLabel={label}
        unknownNote="往来单位册里没有这个编号"
        onChange={(next) => patch({ [path]: next })}
      />
    );

  return (
    <div className="flex-1 overflow-auto p-4">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 rounded border border-idpxyz-border bg-idpxyz-bg p-4">
        <Field label="渠道产品 *" path="channel" problems={problems} as="div">
          {channelOptions === null ? (
            <p className="type-body text-idpxyz-textMuted">{channels === null ? '正在读渠道产品…' : '渠道产品这会儿读不到，稍后刷新再试。'}</p>
          ) : channelOptions.length === 0 ? (
            <p className="type-body text-idpxyz-textMuted">还没有登记任何渠道产品。先到「渠道产品」签登记，再回来登授权。</p>
          ) : (
            <SearchableSelect
              options={channelOptions}
              value={draft.channel}
              disabled={busy}
              ariaLabel="渠道产品 *"
              unknownNote="渠道产品册里没有这个编号"
              onChange={(value) => patch({ channel: value })}
            />
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="账号 *" path="account" problems={problems}>
            <Input
              value={draft.account}
              disabled={busy}
              className="font-mono type-value"
              placeholder="服务方给的业务账号，不是登录密码"
              onChange={(event) => patch({ account: event.target.value })}
            />
          </Field>
          <ScopePicker
            label="业务范围 *"
            path="scope"
            problems={problems}
            value={draft.scope}
            locked={busy}
            onChange={(scope) => patch({ scope })}
            note="这笔授权管哪一片业务；换范围要另登一笔授权。"
          />
          <Field label="账号持有人 *" path="grantor" problems={problems} as="div">
            {partyPicker('grantor', '账号持有人 *')}
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">账号开在谁名下；客户自带账号时是那位客户。</span>
          </Field>
          <Field label="被授权人 *" path="grantee" problems={problems} as="div">
            {partyPicker('grantee', '被授权人 *')}
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">用这个账号下单的一方，一般是本公司自己。</span>
          </Field>
          <Field label="技术上 *" path="technicalStanding" problems={problems} as="div">
            <SearchableSelect
              options={technicalStandingOptions}
              value={draft.technicalStanding}
              disabled={busy}
              ariaLabel="技术上 *"
              onChange={(value) => patch({ technicalStanding: value as TechnicalStanding })}
            />
          </Field>
          <Field label="业务授权 *" path="businessStanding" problems={problems} as="div">
            <SearchableSelect
              options={businessStandingOptions}
              value={draft.businessStanding}
              disabled={busy}
              ariaLabel="业务授权 *"
              onChange={(value) => patch({ businessStanding: value as BusinessStanding })}
            />
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">技术上连得通不等于持有人同意用；还没同意就照实选，系统不会登。</span>
          </Field>
          <Field label="授权编号 *" path="authorizationId" problems={problems}>
            <Input
              value={draft.authorizationId}
              disabled={busy}
              className="font-mono type-value"
              placeholder="如 CAU-US-MERIDIAN-01"
              onChange={(event) => {
                const authorizationId = event.target.value;
                setDraft((current) => ({
                  ...current,
                  authorizationId,
                  revision: revisionFollowingId(
                    { id: current.authorizationId, revision: current.revision },
                    authorizationId,
                    (id) => nextAuthorizationRevisionOf(uses, id),
                  ),
                }));
              }}
            />
          </Field>
          <Field label="更新序号 *" path="revision" problems={problems}>
            <Input
              value={draft.revision}
              disabled={busy}
              inputMode="numeric"
              className="font-mono type-value"
              placeholder="第一次登记填 1"
              onChange={(event) => patch({ revision: event.target.value })}
            />
          </Field>
          <WallTimeField
            label="开始时间 *"
            path="effectiveStartsAt"
            problems={problems}
            value={draft.effectiveStartsAt}
            locked={busy}
            timeZone={timeZone}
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
            note="持有人约定了截止才填；提前收回走撤销。"
            plain
            onChange={(value) => patch({ effectiveEndsAt: value })}
          />
          <WallTimeField
            label="授权发出时间 *"
            path="publishedAt"
            problems={problems}
            value={draft.publishedAt}
            locked={busy}
            timeZone={timeZone}
            note="持有人给出这份授权的时刻。"
            plain
            onChange={(value) => patch({ publishedAt: value })}
          />
        </div>

        {gaps.length > 0 ? <p className="type-body text-idpxyz-danger">还有 {gaps.length} 处要改，见上面标红的格。</p> : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="default" className={primaryActionClass} disabled={busy} onClick={submit}>
            {busy ? '登记中…' : '登记'}
          </Button>
          <RegistrationAnswerNote
            state={state}
            owner={moduleInfoById['channel-product-catalog'].owner}
            outcomeLabels={channelAccountUseOutcomeLabels}
            problemNote={problemNote}
          />
        </div>
        <p className="type-caption text-idpxyz-breadcrumb">按本地时刻（{timeZone}）填。登记后不能改这一笔。</p>

        <details className="type-body text-idpxyz-textMuted">
          <summary className="cursor-pointer select-none">高级：粘贴登记快照 JSON</summary>
          <div className="mt-2">
            <RegistrationPanel
              moduleId="channel-product-catalog"
              title={registrationTitles['channel-account-use']}
              endpoint={`POST ${commercialRegistrationEndpoints['channel-account-use']}`}
              snapshotHint={registrationSnapshotHints['channel-account-use']}
              submit={(snapshot) => registerCommercial('channel-account-use', snapshot)}
              outcomeLabels={channelAccountUseOutcomeLabels}
              problemNote={problemNote}
              onUnsavedChange={setSnapshotUnsaved}
            />
          </div>
        </details>
      </div>
    </div>
  );
}
