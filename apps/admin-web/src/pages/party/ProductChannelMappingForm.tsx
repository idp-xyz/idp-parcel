import { useEffect, useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { RegistrationAnswerNote, RegistrationPanel, type RegistrationPanelState } from '../../components/registration';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { currentDisplayTimeZone } from '../moment';
import {
  commercialRegistrationEndpoints,
  listBusinessParties,
  listChannelProducts,
  listProductChannelMappings,
  listServiceProducts,
  productChannelOutcomeLabels,
  registerCommercial,
} from './api';
import { Field, SearchableSelect, useLoaded } from './PublicationFormFields';
import { WallTimeField } from './party-registration-fields';
import { problemNote, registrationSnapshotHints, registrationTitles, updateOrdinalLabel } from './presentation';
import { channelProductOptionsOf } from './channel-product-form';
import {
  emptyProductChannelMappingDraft,
  mappingsOfProduct,
  nextRevisionOf,
  productChannelMappingDirty,
  productChannelMappingGaps,
  productChannelMappingPayload,
  productOfKey,
  productOptionsOf,
  type ProductChannelMappingDraft,
} from './product-channel-mapping-form';
import { revisionFollowingId } from './revision-suggestion';

/**
 * 「设置产品渠道」的逐格表单：哪个服务产品版本、能走哪些渠道、从什么时候起。渠道从渠道产品册里选——服务端只收已登记、
 * 在这条设置开始那一刻有效的渠道产品；册读不到时退回手填编号，对不对照样由服务端判。
 *
 * 一条设置按「更新」推进：同一个设置编号再登一笔、更新序号加一，旧的一笔留在历史里。表单把这个产品已有的设置列出来，
 * 点「接着改这一条」带出编号与下一个序号；序号是算出来的建议，人可以改，对不对由服务端判。
 *
 * 原先的粘贴 JSON 收进页底的「高级」，给手上已有登记快照的人。
 */
export function ProductChannelMappingForm({
  onRegistered,
  onUnsavedChange,
}: {
  onRegistered?: () => void;
  onUnsavedChange?: (unsaved: boolean) => void;
}) {
  const timeZone = currentDisplayTimeZone();
  const [draft, setDraft] = useState<ProductChannelMappingDraft>(emptyProductChannelMappingDraft);
  const [attempted, setAttempted] = useState(false);
  const [state, setState] = useState<RegistrationPanelState>({ kind: 'idle' });
  const [snapshotUnsaved, setSnapshotUnsaved] = useState(false);
  const products = useLoaded(listServiceProducts);
  const mappingsAnswer = useLoaded(listProductChannelMappings);
  const mappings = mappingsAnswer?.kind === 'outcome' ? mappingsAnswer.body.mappings : [];
  const channelsAnswer = useLoaded(listChannelProducts);
  const parties = useLoaded(listBusinessParties);
  const partyNames = new Map(parties?.kind === 'outcome' ? parties.body.parties.map((party) => [party.partyId, party.partyName]) : []);
  const channelOptions =
    channelsAnswer?.kind === 'outcome' ? channelProductOptionsOf(channelsAnswer.body.channelProducts, partyNames, new Date()) : null;
  const patch = (change: Partial<ProductChannelMappingDraft>) => setDraft((current) => ({ ...current, ...change }));
  const setChannel = (index: number, value: string) =>
    patch({ channels: draft.channels.map((current, at) => (at === index ? value : current)) });

  const dirty = productChannelMappingDirty(draft) || snapshotUnsaved;
  useEffect(() => {
    onUnsavedChange?.(dirty);
  }, [dirty]);

  const gaps = attempted ? productChannelMappingGaps(draft, timeZone) : [];
  const problems: Record<string, string[]> = {};
  for (const gap of gaps) (problems[gap.path] ??= []).push(gap.text);

  const product = productOfKey(draft.product);
  const existing = mappingsOfProduct(mappings, product);
  const productOptions = products?.kind === 'outcome' ? productOptionsOf(products.body.products) : null;

  const submit = () => {
    setAttempted(true);
    const payload = productChannelMappingPayload(draft, timeZone);
    if (payload === null) {
      setState({ kind: 'idle' });
      return;
    }
    setState({ kind: 'submitting' });
    void registerCommercial('product-channel-mapping', payload).then((answer) => {
      setState({ kind: 'answered', answer });
      if (answer.kind === 'outcome' && (answer.body.outcome === 'REGISTERED' || answer.body.outcome === 'ALREADY_REGISTERED')) {
        // 登上了：表单清空，下一条从头填；答复那一句留着。
        setDraft(emptyProductChannelMappingDraft());
        setAttempted(false);
        onRegistered?.();
      }
    });
  };
  const busy = state.kind === 'submitting';

  return (
    <div className="flex-1 overflow-auto p-4">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 rounded border border-idpxyz-border bg-idpxyz-bg p-4">
        <Field label="服务产品版本 *" path="product" problems={problems} as="div">
          {productOptions === null ? (
            <p className="type-body text-idpxyz-textMuted">{products === null ? '正在读服务产品…' : '服务产品这会儿读不到，稍后刷新再试。'}</p>
          ) : productOptions.length === 0 ? (
            <p className="type-body text-idpxyz-textMuted">还没有发布任何服务产品。先到「产品与价格 › 服务产品」发布一个版本，再回来设置它能走的渠道。</p>
          ) : (
            <SearchableSelect
              options={productOptions}
              value={draft.product}
              disabled={busy}
              ariaLabel="服务产品版本 *"
              onChange={(value) => patch({ product: value })}
            />
          )}
          <span className="mt-1 block type-body text-idpxyz-breadcrumb">设置钉在这一个版本上；产品发了新版本，要给新版本另登一条。</span>
        </Field>

        {existing.length > 0 ? (
          <div className="flex flex-col gap-1 rounded border border-idpxyz-border bg-idpxyz-inputBg p-3 type-body">
            <p className="text-idpxyz-text">这个产品版本已经有渠道设置。要改它，接着同一个编号登下一笔；另起一个编号是另一条设置。</p>
            {existing.map((row) => (
              <div key={row.mappingId} className="flex flex-wrap items-center gap-2">
                <span className="font-mono">{row.mappingId}</span>
                <span className="text-idpxyz-textMuted">
                  {updateOrdinalLabel(row.revision)} · {row.channels.length > 0 ? row.channels.join('、') : '没有可走的渠道'}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="type-body"
                  disabled={busy}
                  onClick={() =>
                    patch({
                      mappingId: row.mappingId,
                      revision: String(nextRevisionOf(mappings, row.mappingId)),
                      channels: row.channels.length > 0 ? [...row.channels] : [''],
                      noChannels: row.channels.length === 0,
                    })
                  }
                >
                  接着改这一条
                </Button>
              </div>
            ))}
          </div>
        ) : null}

        <Field label="可走的渠道 *" path="channels" problems={problems} as="div">
          <div className="flex flex-col gap-2">
            {channelOptions !== null && channelOptions.length === 0 ? (
              <p className="type-body text-idpxyz-textMuted">还没有登记任何渠道产品。先到「渠道产品」签登记，再回来设置产品能走哪些。</p>
            ) : null}
            {draft.channels.map((channel, index) => (
              <div key={index} className="grid grid-cols-[1fr_auto] items-center gap-2">
                {channelOptions === null ? (
                  <Input
                    aria-label={`渠道 ${index + 1}`}
                    value={channel}
                    disabled={busy || draft.noChannels}
                    className="font-mono type-value"
                    placeholder={channelsAnswer === null ? '正在读渠道产品…' : '渠道产品册读不到，先手填编号'}
                    onChange={(event) => setChannel(index, event.target.value)}
                  />
                ) : (
                  <SearchableSelect
                    options={channelOptions}
                    value={channel}
                    disabled={busy || draft.noChannels}
                    ariaLabel={`渠道 ${index + 1}`}
                    unknownNote="渠道产品册里没有这个编号"
                    onChange={(value) => setChannel(index, value)}
                  />
                )}
                <Button
                  variant="outline"
                  disabled={busy || draft.noChannels || draft.channels.length === 1}
                  onClick={() => patch({ channels: draft.channels.filter((_, at) => at !== index) })}
                >
                  删
                </Button>
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-4">
              <Button variant="outline" disabled={busy || draft.noChannels} onClick={() => patch({ channels: [...draft.channels, ''] })}>
                加一个渠道
              </Button>
              <label className="flex items-center gap-1.5 type-body text-idpxyz-text">
                <input type="checkbox" checked={draft.noChannels} disabled={busy} onChange={(event) => patch({ noChannels: event.target.checked })} />
                暂时没有可走的渠道
              </label>
            </div>
          </div>
          <span className="mt-1 block type-body text-idpxyz-breadcrumb">
            只能选在这条设置的开始时间那一刻有效的渠道产品；括注「已停用」「还没开始」说的是此刻。下单择优只在这里列出的渠道里选。
          </span>
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="设置编号 *" path="mappingId" problems={problems}>
            <Input
              value={draft.mappingId}
              disabled={busy}
              className="font-mono type-value"
              placeholder="如 MAP-CN-SG-EXPRESS-01"
              onChange={(event) => {
                const mappingId = event.target.value;
                setDraft((current) => ({
                  ...current,
                  mappingId,
                  revision: revisionFollowingId(
                    { id: current.mappingId, revision: current.revision },
                    mappingId,
                    (id) => nextRevisionOf(mappings, id),
                  ),
                }));
              }}
            />
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">这条设置自己的编号，由本公司起。</span>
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
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">新编号从 1 起；改已有的设置，填它最新一笔的序号加一。</span>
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
            note="留空即长期有效。"
            plain
            onChange={(value) => patch({ effectiveEndsAt: value })}
          />
        </div>
        <Field label="来源单据 *" path="basis" problems={problems}>
          <Input
            value={draft.basis}
            disabled={busy}
            className="type-value"
            placeholder="定下这组渠道的依据，如渠道合作确认单的编号"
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
            outcomeLabels={productChannelOutcomeLabels}
            problemNote={problemNote}
          />
        </div>
        <p className="type-caption text-idpxyz-breadcrumb">按本地时刻（{timeZone}）填。登记后不能改这一笔；要调整，用同一个设置编号登下一笔。</p>

        <details className="type-body text-idpxyz-textMuted">
          <summary className="cursor-pointer select-none">高级：粘贴登记快照 JSON</summary>
          <div className="mt-2">
            <RegistrationPanel
              moduleId="channel-product-catalog"
              title={registrationTitles['product-channel-mapping']}
              endpoint={`POST ${commercialRegistrationEndpoints['product-channel-mapping']}`}
              snapshotHint={registrationSnapshotHints['product-channel-mapping']}
              submit={(snapshot) => registerCommercial('product-channel-mapping', snapshot)}
              outcomeLabels={productChannelOutcomeLabels}
              problemNote={problemNote}
              onUnsavedChange={setSnapshotUnsaved}
            />
          </div>
        </details>
      </div>
    </div>
  );
}
