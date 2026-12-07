import { useEffect, useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { RegistrationAnswerNote, RegistrationPanel, type RegistrationPanelState } from '../../components/registration';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { currentDisplayTimeZone } from '../moment';
import {
  channelProductOutcomeLabels,
  commercialRegistrationEndpoints,
  listBusinessParties,
  listChannelProducts,
  registerCommercial,
} from './api';
import { Field, SearchableSelect, useLoaded } from './PublicationFormFields';
import { WallTimeField, businessPartyPickerOptions } from './party-registration-fields';
import { problemNote, registrationSnapshotHints, registrationTitles } from './presentation';
import {
  channelProductDirty,
  channelProductGaps,
  channelProductPayload,
  emptyChannelProductDraft,
  nextChannelProductRevisionOf,
  type ChannelProductDraft,
} from './channel-product-form';
import { revisionFollowingId } from './revision-suggestion';

/**
 * 「登记渠道产品」的逐格表单：本公司在哪家渠道服务方那里买的哪一项服务。映射与账号使用授权只收册上、在它们开始那一刻有效的
 * 渠道产品，择优只选此刻有效的，所以要先在这里登。按「更新」推进：同一个编号再登一笔、序号加一，旧的留在历史里；停用就是登下一笔并填上结束时间。
 *
 * `start` 是从目录行「接着改」带来的草稿；给了就照它起表单。
 */
export function ChannelProductForm({
  start,
  onRegistered,
  onUnsavedChange,
}: {
  start?: ChannelProductDraft;
  onRegistered?: () => void;
  onUnsavedChange?: (unsaved: boolean) => void;
}) {
  const timeZone = currentDisplayTimeZone();
  const [draft, setDraft] = useState<ChannelProductDraft>(() => start ?? emptyChannelProductDraft());
  const [attempted, setAttempted] = useState(false);
  const [state, setState] = useState<RegistrationPanelState>({ kind: 'idle' });
  const [snapshotUnsaved, setSnapshotUnsaved] = useState(false);
  const parties = useLoaded(listBusinessParties);
  const productsAnswer = useLoaded(listChannelProducts);
  const products = productsAnswer?.kind === 'outcome' ? productsAnswer.body.channelProducts : [];
  const patch = (change: Partial<ChannelProductDraft>) => setDraft((current) => ({ ...current, ...change }));

  const dirty = channelProductDirty(draft) || snapshotUnsaved;
  useEffect(() => {
    onUnsavedChange?.(dirty);
  }, [dirty]);

  const gaps = attempted ? channelProductGaps(draft, timeZone) : [];
  const problems: Record<string, string[]> = {};
  for (const gap of gaps) (problems[gap.path] ??= []).push(gap.text);
  const partyOptions = parties?.kind === 'outcome' ? businessPartyPickerOptions(parties.body) : null;

  const submit = () => {
    setAttempted(true);
    const payload = channelProductPayload(draft, timeZone);
    if (payload === null) {
      setState({ kind: 'idle' });
      return;
    }
    setState({ kind: 'submitting' });
    void registerCommercial('channel-product', payload).then((answer) => {
      setState({ kind: 'answered', answer });
      if (answer.kind === 'outcome' && (answer.body.outcome === 'REGISTERED' || answer.body.outcome === 'ALREADY_REGISTERED')) {
        setDraft(emptyChannelProductDraft());
        setAttempted(false);
        onRegistered?.();
      }
    });
  };
  const busy = state.kind === 'submitting';

  // 往来单位册读不到时退回手填编号：在不在册、停没停用由服务端判，读不到不等于没有。
  const partyPicker = (path: 'provider' | 'carrier', label: string, value: string) =>
    partyOptions === null ? (
      <Input
        aria-label={label}
        value={value}
        disabled={busy}
        className="font-mono type-value"
        placeholder={parties === null ? '正在读往来单位…' : '往来单位读不到，先手填编号'}
        onChange={(event) => patch({ [path]: event.target.value })}
      />
    ) : (
      <SearchableSelect
        options={partyOptions}
        value={value}
        disabled={busy}
        ariaLabel={label}
        unknownNote="往来单位册里没有这个编号"
        onChange={(next) => patch({ [path]: next })}
      />
    );

  return (
    <div className="flex-1 overflow-auto p-4">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 rounded border border-idpxyz-border bg-idpxyz-bg p-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="渠道产品编号 *" path="channelProductId" problems={problems}>
            <Input
              value={draft.channelProductId}
              disabled={busy}
              className="font-mono type-value"
              placeholder="如 CH-US-USPS-GA"
              onChange={(event) => {
                const channelProductId = event.target.value;
                setDraft((current) => ({
                  ...current,
                  channelProductId,
                  revision: revisionFollowingId(
                    { id: current.channelProductId, revision: current.revision },
                    channelProductId,
                    (id) => nextChannelProductRevisionOf(products, id),
                  ),
                }));
              }}
            />
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">由本公司起；面单、择优与映射各处都按这个编号指它。</span>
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
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">新编号从 1 起；改已有的，填它最新一笔的序号加一。</span>
          </Field>
        </div>
        <Field label="名称 *" path="name" problems={problems}>
          <Input
            value={draft.name}
            disabled={busy}
            className="type-value"
            placeholder="给人看的叫法，如 USPS Ground Advantage（经 Meridian）"
            onChange={(event) => patch({ name: event.target.value })}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="渠道服务方 *" path="provider" problems={problems} as="div">
            {partyPicker('provider', '渠道服务方 *', draft.provider)}
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">
              卖这项服务、开面单、开账单的那一方。经渠道商买的填渠道商；供应商协议的供应商要与它一致，择优才译得出依据。
            </span>
          </Field>
          <Field label="标称承运商" path="carrier" problems={problems} as="div">
            {partyPicker('carrier', '标称承运商', draft.carrier)}
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">实际送货的承运商，只供查看与筛选；与服务方是同一家或不想声明就留空。</span>
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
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
            note="留空即长期有效；要停用这个渠道，登下一笔并填上结束时间。"
            plain
            onChange={(value) => patch({ effectiveEndsAt: value })}
          />
        </div>
        <Field label="来源单据 *" path="basis" problems={problems}>
          <Input
            value={draft.basis}
            disabled={busy}
            className="type-value"
            placeholder="开通这个渠道的依据，如与服务方的开户确认单编号"
            onChange={(event) => patch({ basis: event.target.value })}
          />
        </Field>

        {gaps.length > 0 ? <p className="type-body text-idpxyz-danger">还有 {gaps.length} 处要改，见上面标红的格。</p> : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="default" className={primaryActionClass} disabled={busy} onClick={submit}>
            {busy ? '登记中…' : '登记'}
          </Button>
          <RegistrationAnswerNote
            state={state}
            owner={moduleInfoById['channel-product-catalog'].owner}
            outcomeLabels={channelProductOutcomeLabels}
            problemNote={problemNote}
          />
        </div>
        <p className="type-caption text-idpxyz-breadcrumb">按本地时刻（{timeZone}）填。登记后不能改这一笔；要调整，用同一个编号登下一笔。</p>

        <details className="type-body text-idpxyz-textMuted">
          <summary className="cursor-pointer select-none">高级：粘贴登记快照 JSON</summary>
          <div className="mt-2">
            <RegistrationPanel
              moduleId="channel-product-catalog"
              title={registrationTitles['channel-product']}
              endpoint={`POST ${commercialRegistrationEndpoints['channel-product']}`}
              snapshotHint={registrationSnapshotHints['channel-product']}
              submit={(snapshot) => registerCommercial('channel-product', snapshot)}
              outcomeLabels={channelProductOutcomeLabels}
              problemNote={problemNote}
              onUnsavedChange={setSnapshotUnsaved}
            />
          </div>
        </details>
      </div>
    </div>
  );
}
