import { CodeIssue, useMasterCode } from '../document-numbering/MasterCodeField';
import { useEffect, useState } from 'react';
import { Input } from '@idpxyz/ui-primitives';
import type { RegistrationPanelState } from '../../components/registration';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { channelProductOutcomeLabels, listBusinessParties, registerCommercial, type ChannelProductRecord } from './api';
import { Field, SearchableSelect, useLoaded } from './PublicationFormFields';
import { WallTimeField, businessPartyPickerOptions, supplierPickerOptions } from './party-registration-fields';
import {
  channelProductDirty,
  channelProductDraftFromRecord,
  channelProductGaps,
  channelProductOfferedAt,
  channelProductPayload,
  emptyChannelProductDraft,
  futureStartCaution,
  type ChannelProductDraft,
} from './channel-product-form';
import { RegisterFormFooter } from './RegisterFormFooter';
import { everyChannelProduct } from './whole-register';

/**
 * 「登记渠道产品」与「修改」同一张表单：本公司在哪家渠道服务方那里买的哪一项服务。产品渠道设置与账号授权只收册上、在它们开始那一刻
 * 有效的渠道产品，比价只选此刻有效的，所以要先在这里登。
 *
 * `editing` 是从目录行点「修改」带来的那一条，编号不能换。新登的编号撞上册上已有的就拦下：登记册按同一个编号接着往下记，不拦的话
 * 想新登一个渠道，会无声地把别的渠道改掉。
 */
export function ChannelProductForm({
  editing,
  onSaved,
  onUnsavedChange,
}: {
  editing?: ChannelProductRecord;
  onSaved: (name: string) => void;
  onUnsavedChange?: (unsaved: boolean) => void;
}) {
  const timeZone = currentDisplayTimeZone();
  const [opened] = useState<ChannelProductDraft>(() =>
    editing ? channelProductDraftFromRecord(editing, timeZone) : { ...emptyChannelProductDraft(), effectiveStartsAt: wallTimeOf(new Date(), timeZone) },
  );
  const [draft, setDraft] = useState<ChannelProductDraft>(opened);
  const [attempted, setAttempted] = useState(false);
  const [state, setState] = useState<RegistrationPanelState>({ kind: 'idle' });
  const parties = useLoaded(listBusinessParties);
  const channelsAnswer = useLoaded(everyChannelProduct);
  const channels = channelsAnswer?.kind === 'outcome' ? channelsAnswer.body : null;
  const patch = (change: Partial<ChannelProductDraft>) => setDraft((current) => ({ ...current, ...change }));

  const dirty = channelProductDirty(draft, opened);
  useEffect(() => {
    onUnsavedChange?.(dirty);
  }, [dirty]);

  const code = useMasterCode(editing ? null : 'CHANNEL_PRODUCT');
  const suggestedId = code.preview;
  const sending: ChannelProductDraft = editing ? draft : { ...draft, channelProductId: draft.channelProductId.trim() || suggestedId, revision: '1' };
  const taken = editing ? undefined : channels?.find((row) => row.channelProductId === sending.channelProductId);
  const gaps = attempted ? channelProductGaps(sending, timeZone) : [];
  const problems: Record<string, string[]> = {};
  for (const gap of gaps) (problems[gap.path] ??= []).push(gap.text);
  if (taken) problems.channelProductId = [`这个编号已经给了「${taken.name}」。要改那一条，回列表点开它再点「修改」。`];
  const gapCount = gaps.length + (attempted && taken ? 1 : 0);

  const submit = async () => {
    setAttempted(true);
    const payload = taken ? null : channelProductPayload(sending, timeZone);
    if (payload === null || (!editing && !code.rule)) {
      setState({ kind: 'idle' });
      return;
    }
    setState({ kind: 'submitting' });
    const id = (editing || draft.channelProductId.trim()) ? sending.channelProductId : await code.take();
    const finalPayload = id && channelProductPayload({ ...sending, channelProductId: id }, timeZone);
    if (!finalPayload) {
      setState({ kind: 'idle' });
      return;
    }
    void registerCommercial('channel-product', finalPayload).then((answer) => {
      if (answer.kind === 'outcome' && (answer.body.outcome === 'REGISTERED' || answer.body.outcome === 'ALREADY_REGISTERED')) {
        onSaved(sending.name.trim());
        return;
      }
      setState({ kind: 'answered', answer });
    });
  };
  const busy = state.kind === 'submitting';
  const now = new Date();
  const caution = futureStartCaution(
    draft.effectiveStartsAt,
    timeZone,
    now,
    { inForce: editing !== undefined && channelProductOfferedAt(editing, now) },
    '这个渠道不参加比价',
  );

  // 往来单位册读不到时退回手填编号：在不在册、停没停用由服务端判，读不到不等于没有。
  const partyPicker = (path: 'provider' | 'carrier', label: string) => {
    const options = parties?.kind === 'outcome' ? (path === 'provider' ? supplierPickerOptions(parties.body) : businessPartyPickerOptions(parties.body)) : null;
    return options === null ? (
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
        options={options}
        value={draft[path]}
        disabled={busy}
        ariaLabel={label}
        unknownNote="往来单位册里没有这个编号"
        onChange={(next) => patch({ [path]: next })}
      />
    );
  };

  return (
    <div className="flex-1 overflow-auto p-4">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 rounded border border-idpxyz-border bg-idpxyz-bg p-4">
        <CodeIssue code={code} />
        <Field label="名称 *" path="name" problems={problems}>
          <Input
            value={draft.name}
            disabled={busy}
            className="type-value"
            placeholder="给人看的叫法，如 USPS Ground Advantage（经 Meridian）"
            onChange={(event) => patch({ name: event.target.value })}
          />
        </Field>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Field label="渠道服务方 *" path="provider" problems={problems} as="div">
            {partyPicker('provider', '渠道服务方 *')}
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">
              卖这项服务、开面单、给我们开账单的那一方；经渠道商买的就选渠道商。要和它签有供应商协议，比价才算得出成本。
            </span>
          </Field>
          <Field label="标称承运商" path="carrier" problems={problems} as="div">
            {partyPicker('carrier', '标称承运商')}
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">最后送货的那家，只供查看与筛选；和服务方是同一家就留空。</span>
          </Field>
          <WallTimeField
            label="开始时间 *"
            path="effectiveStartsAt"
            problems={problems}
            value={draft.effectiveStartsAt}
            locked={busy}
            timeZone={timeZone}
            note={caution ?? undefined}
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
            note={editing?.effectiveEndsAt ? '清空它就恢复长期有效。' : '留空即长期有效。'}
            plain
            onChange={(value) => patch({ effectiveEndsAt: value })}
          />
          <Field label="来源单据 *" path="basis" problems={problems}>
            <Input
              value={draft.basis}
              disabled={busy}
              className="type-value"
              placeholder={editing ? '这次改动所凭的单据编号' : '开通这个渠道所凭的单据编号，如开户确认单'}
              onChange={(event) => patch({ basis: event.target.value })}
            />
          </Field>
          {editing ? null : (
            <Field label="渠道产品编号" path="channelProductId" problems={problems}>
              <Input
                value={draft.channelProductId}
                disabled={busy || !code.rule?.allowManual}
                className="font-mono type-value"
                placeholder={suggestedId || '如 CH-US-USPS-GA'}
                onChange={(event) => patch({ channelProductId: event.target.value })}
              />
              <span className="mt-1 block type-body text-idpxyz-breadcrumb">
                {suggestedId ? `取号预览 ${suggestedId}。` : ''}面单、比价与价格都按编号认它，登记后不能换。
              </span>
            </Field>
          )}
        </div>
        <RegisterFormFooter
          gapCount={gapCount}
          state={state}
          outcomeLabels={channelProductOutcomeLabels}
          onSubmit={submit}
          timeZone={timeZone}
          note={editing ? `渠道产品编号 ${editing.channelProductId} 不变；改之前的内容留在版本历史里。` : '登记后随时可以修改，改之前的内容留在版本历史里。'}
        />
      </div>
    </div>
  );
}
