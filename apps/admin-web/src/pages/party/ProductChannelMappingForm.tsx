import { useEffect, useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import type { RegistrationPanelState } from '../../components/registration';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import {
  listBusinessParties,
  productChannelOutcomeLabels,
  registerCommercial,
  type ChannelProductRecord,
  type ProductChannelMappingRecord,
  type ServiceProductRecord,
} from './api';
import { channelProductOptionsOf, channelStartProblem, futureStartCaution, startNotBeforeChannel } from './channel-product-form';
import { Field, SearchableSelect, useLoaded } from './PublicationFormFields';
import { WallTimeField } from './party-registration-fields';
import { mappingCovers } from './product-channel-coverage';
import {
  draftContinuing,
  draftForProduct,
  emptyProductChannelMappingDraft,
  declaredChannels,
  mappingsOfProduct,
  productChannelMappingDirty,
  productChannelMappingGaps,
  productChannelMappingPayload,
  productKeyOf,
  productOfKey,
  productOptionsOf,
  type MappingOrigin,
  type ProductChannelMappingDraft,
} from './product-channel-mapping-form';
import { RegisterFormFooter } from './RegisterFormFooter';
import { everyChannelProduct, everyProductChannelMapping, everyServiceProduct } from './whole-register';

/** 表单从哪里打开的：改目录里的一条、给某个产品版本设、把某个渠道加给一个产品，或什么都没带。 */
export interface MappingFormStart {
  mapping?: ProductChannelMappingRecord;
  product?: Pick<ServiceProductRecord, 'objectId' | 'version' | 'scope'>;
  channel?: string;
}

interface MappingFormProps {
  start?: MappingFormStart;
  onSaved: (product: string) => void;
  onUnsavedChange?: (unsaved: boolean) => void;
}

/**
 * 「设置产品渠道」的表单：哪个服务产品版本、能走哪些渠道、从什么时候起。选定版本就把该有的内容带出来——这一版设过的接着改，没设过
 * 的照上一版——所以产品与已有设置两本册要先读到；读不到就不给填，凭空起一条会和册上已有的那条并存，出面单时要人去挑。
 */
export function ProductChannelMappingForm(props: MappingFormProps) {
  const products = useLoaded(everyServiceProduct);
  const mappings = useLoaded(everyProductChannelMapping);
  // 渠道册读不到还能手填编号，所以只等它答完，答不出不拦。
  const channels = useLoaded(everyChannelProduct);
  if (products === null || mappings === null || channels === null) return <FormNotice text="正在读服务产品与已有的渠道设置…" />;
  if (products.kind !== 'outcome' || mappings.kind !== 'outcome') return <FormNotice text="服务产品或已有的渠道设置这会儿读不到，稍后刷新再试。" />;
  if (products.body.length === 0) {
    return <FormNotice text="还没有发布任何服务产品。先到「服务产品」发布一个版本，再回来设置它能走的渠道。" />;
  }
  return <MappingFields {...props} products={products.body} mappings={mappings.body} channels={channels.kind === 'outcome' ? channels.body : null} />;
}

function FormNotice({ text }: { text: string }) {
  return <p className="p-6 type-body text-idpxyz-textMuted">{text}</p>;
}

interface Opened {
  draft: ProductChannelMappingDraft;
  origin: MappingOrigin;
}

function MappingFields({
  start = {},
  products,
  mappings,
  channels,
  onSaved,
  onUnsavedChange,
}: MappingFormProps & {
  products: readonly ServiceProductRecord[];
  mappings: readonly ProductChannelMappingRecord[];
  channels: readonly ChannelProductRecord[] | null;
}) {
  const timeZone = currentDisplayTimeZone();
  const extraChannel = start.channel ?? '';
  const productOf = (id: string, version: string) => products.find((row) => row.objectId === id && row.version === version);
  const keyOf = (row: ServiceProductRecord) => productKeyOf({ productId: row.objectId, version: row.version, scope: row.scope });
  const channelOf = (id: string) => channels?.find((row) => row.channelProductId === id);
  const open = (product: ServiceProductRecord): Opened => {
    const { draft: next, origin: from } = draftForProduct(product, mappings, new Date(), timeZone, extraChannel);
    return { draft: { ...next, effectiveStartsAt: startNotBeforeChannel(next.effectiveStartsAt, channelOf(extraChannel), timeZone) }, origin: from };
  };
  const blank: Opened = { draft: emptyProductChannelMappingDraft(), origin: { kind: 'blank' } };

  const [opened, setOpened] = useState<Opened>(() => {
    if (start.mapping) {
      const product = productOf(start.mapping.productObjectId, start.mapping.productVersionLabel);
      return product ? { draft: draftContinuing(start.mapping, keyOf(product), timeZone), origin: { kind: 'continued', record: start.mapping, reopened: false } } : blank;
    }
    const product = start.product ? productOf(start.product.objectId, start.product.version) : undefined;
    return product ? open(product) : blank;
  });
  const [draft, setDraft] = useState<ProductChannelMappingDraft>(opened.draft);
  const [attempted, setAttempted] = useState(false);
  const [state, setState] = useState<RegistrationPanelState>({ kind: 'idle' });
  const parties = useLoaded(listBusinessParties);
  const partyNames = new Map(parties?.kind === 'outcome' ? parties.body.parties.map((party) => [party.partyId, party.partyName]) : []);
  const now = new Date();
  const channelOptions = channels === null ? null : channelProductOptionsOf(channels, partyNames, now);
  const channelName = (id: string) => channelOf(id)?.name ?? id;

  const patch = (change: Partial<ProductChannelMappingDraft>) => setDraft((current) => ({ ...current, ...change }));
  const setChannel = (index: number, value: string) =>
    patch({
      channels: draft.channels.map((current, at) => (at === index ? value : current)),
      effectiveStartsAt: startNotBeforeChannel(draft.effectiveStartsAt, channelOf(value), timeZone),
    });
  const take = (next: Opened) => {
    setOpened(next);
    setDraft(next.draft);
    setAttempted(false);
    setState({ kind: 'idle' });
  };

  const dirty = productChannelMappingDirty(draft, opened.draft);
  useEffect(() => {
    onUnsavedChange?.(dirty);
  }, [dirty]);

  const gaps = attempted ? productChannelMappingGaps(draft, timeZone) : [];
  const problems: Record<string, string[]> = {};
  for (const gap of gaps) (problems[gap.path] ??= []).push(gap.text);
  // 带出来的渠道可能已经停用，人也可能把开始时间改回去：不等点保存就说，服务端照这一条整笔不收。
  const chosen = draft.noChannels ? [] : declaredChannels(draft).flatMap((id) => channelOf(id) ?? []);
  const misfits = chosen.flatMap((channel) => channelStartProblem(channel, draft.effectiveStartsAt, timeZone) ?? []);
  if (misfits.length > 0) problems.channels = [...(problems.channels ?? []), ...misfits];
  // 开始时间是跟着哪个渠道挪的，说一声。
  const before =
    opened.origin.kind === 'continued' ? wallTimeOf(new Date(opened.origin.record.effectiveStartsAt), timeZone) : opened.draft.effectiveStartsAt;
  const follows =
    draft.effectiveStartsAt === before
      ? undefined
      : chosen.find((channel) => wallTimeOf(new Date(channel.effectiveStartsAt), timeZone) === draft.effectiveStartsAt);

  const product = productOfKey(draft.product);
  const { origin } = opened;
  // 从某个渠道点过来的：选定版本时替人把它加上了，说一声，免得人以为册上本来就有。
  const addedChannel =
    extraChannel !== '' && !(origin.kind === 'continued' && origin.record.channels.includes(extraChannel)) && draft.channels.includes(extraChannel) ? extraChannel : '';
  const siblings = mappingsOfProduct(mappings, product, now).filter((row) => row.mappingId !== draft.mappingId);
  const caution = futureStartCaution(
    draft.effectiveStartsAt,
    timeZone,
    now,
    { inForce: origin.kind === 'continued' && mappingCovers(origin.record, now.getTime()) },
    '这个产品版本没有渠道可走，出不了面单',
  );

  const submit = () => {
    setAttempted(true);
    const payload = misfits.length > 0 ? null : productChannelMappingPayload(draft, timeZone);
    if (payload === null || product === null) {
      setState({ kind: 'idle' });
      return;
    }
    setState({ kind: 'submitting' });
    void registerCommercial('product-channel-mapping', payload).then((answer) => {
      if (answer.kind === 'outcome' && (answer.body.outcome === 'REGISTERED' || answer.body.outcome === 'ALREADY_REGISTERED')) {
        onSaved(`${productOf(product.productId, product.version)?.displayName ?? product.productId} ${product.version}`);
        return;
      }
      setState({ kind: 'answered', answer });
    });
  };
  const busy = state.kind === 'submitting';

  return (
    <div className="flex-1 overflow-auto p-4">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 rounded border border-idpxyz-border bg-idpxyz-bg p-4">
        <Field label="服务产品版本 *" path="product" problems={problems} as="div">
          <SearchableSelect
            options={productOptionsOf(products, now, draft.product)}
            value={draft.product}
            // 从目录点「修改」进来的就改那一条，不在这里换成别的产品。
            disabled={busy || start.mapping !== undefined}
            ariaLabel="服务产品版本 *"
            onChange={(value) => {
              const chosen = productOfKey(value);
              const row = chosen ? productOf(chosen.productId, chosen.version) : undefined;
              take(row ? open(row) : blank);
            }}
          />
          <span className="mt-1 block type-body leading-5 text-idpxyz-breadcrumb">
            {product === null
              ? '渠道按产品版本设；产品发了新版本，要给新版本另设。'
              : origin.kind === 'continued'
                ? origin.reopened
                  ? '这个版本设过渠道，但那条已经结束。下面带出它的内容，去掉了结束时间，核对后保存。'
                  : '这个版本已经设过渠道，下面是现在的内容，改完保存就按新的办。'
                : origin.kind === 'copied'
                  ? `这个版本还没有设过渠道，下面照 ${origin.from.productVersionLabel} 的带出来，核对后保存。`
                  : '这个产品还没有设过渠道。'}
            {product !== null && addedChannel !== '' ? `已经把「${channelName(addedChannel)}」加进下面。` : null}
          </span>
        </Field>

        {siblings.length > 0 ? (
          <div className="flex flex-col gap-1.5 rounded border border-idpxyz-border bg-idpxyz-inputBg p-3 type-body">
            <p className="text-idpxyz-text">这个版本还有别的渠道设置。几条同时有效时，出面单要人挑走哪一条；一般只留一条。</p>
            {siblings.map((row) => (
              <div key={row.mappingId} className="flex flex-wrap items-center gap-2">
                <span className="text-idpxyz-textMuted">{row.channels.length > 0 ? row.channels.map(channelName).join('、') : '没有可走的渠道'}</span>
                <Button
                  variant="outline"
                  size="sm"
                  className="type-body"
                  disabled={busy || dirty}
                  onClick={() => take({ draft: draftContinuing(row, draft.product, timeZone), origin: { kind: 'continued', record: row, reopened: false } })}
                >
                  改这一条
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
                    placeholder="渠道产品册读不到，先手填编号"
                    onChange={(event) => setChannel(index, event.target.value)}
                  />
                ) : (
                  <SearchableSelect
                    // 别的行已经选了的不再列出来，免得同一个渠道选两遍。
                    options={channelOptions.filter((option) => option.value === channel || !draft.channels.includes(option.value))}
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
                  去掉
                </Button>
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-4">
              <Button variant="outline" disabled={busy || draft.noChannels} onClick={() => patch({ channels: [...draft.channels, ''] })}>
                加一个渠道
              </Button>
              <label className="flex items-center gap-1.5 type-body text-idpxyz-text">
                <input
                  type="checkbox"
                  checked={draft.noChannels}
                  disabled={busy}
                  onChange={(event) => patch(event.target.checked ? { noChannels: true, channels: [''] } : { noChannels: false })}
                />
                暂时没有可走的渠道
              </label>
            </div>
          </div>
          <span className="mt-1 block type-body text-idpxyz-breadcrumb">下单比价只在这里列出的渠道里选；先后不影响比价。</span>
        </Field>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <WallTimeField
            label="开始时间 *"
            path="effectiveStartsAt"
            problems={problems}
            value={draft.effectiveStartsAt}
            locked={busy}
            timeZone={timeZone}
            note={caution ?? (follows ? `「${follows.name}」从这时起才在用，开始时间跟着它。` : '所选渠道那时要已经在用。')}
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
            placeholder="定下这组渠道所凭的单据编号，如渠道合作确认单"
            onChange={(event) => patch({ basis: event.target.value })}
          />
        </Field>
        <RegisterFormFooter
          gapCount={gaps.length + (attempted ? misfits.length : 0)}
          state={state}
          outcomeLabels={productChannelOutcomeLabels}
          onSubmit={submit}
          timeZone={timeZone}
          note="保存后随时可以修改，改之前的内容留在版本历史里。"
        />
      </div>
    </div>
  );
}
