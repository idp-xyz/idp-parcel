import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Plug, Route as RouteIcon, X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { channelSelectionSourcingEndpoint } from '../channel-selection/sourcing-entry';
import { Choice, FormFrame } from '../network/network-fields';
import { inputClass } from '../party/party-workspace-parts';
import { Hint, Slot } from '../party/PublicationRun';
import { useCommercialNameDirectory } from '../party/RefLink';
import type { LabelChannelEndpointRow } from './api';
import { endpointJob, sourcingJob } from './label-draft';
import { allSettled } from './label-fields';
import { latestOf } from './label-routes';
import { choicesFor, draftOfSourcing, emptyCandidate, hasIssue, pricingScopeOf, refill, scopeIssues, sourcingOf, type CandidateDraft, type Choosable, type ScopeDraft } from './label-sourcing';
import { labelTransactionEntryForm } from './label-transaction-forms';
import { Note, useShipmentWrite } from './shipment-fields';
import type { LabelFormProps } from './LabelIssueForms';
import { useEndpoints, useRouteBooks, type LabelNames } from './use-label-books';

const wrong = (issue?: string) => (issue ? '' : undefined);
function Select({ label, value, options, issue, hint, empty = '未选', onChange }: { label: string; value: string; options: readonly Choosable[]; issue?: string; hint?: string; empty?: string; onChange: (value: string) => void }) {
  return (
    <Slot label={label} must issue={issue}>
      <select className={inputClass} data-wrong={wrong(issue)} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{empty}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {hint ? <Hint>{hint}</Hint> : null}
    </Slot>
  );
}

/** 一个业务范围能从哪几家渠道里选。整份一起登：没列上来的以后就不参加比价。 */
export function SourcingForm({ scope, candidate, names, ...sheet }: { scope: string; candidate?: string } & LabelFormProps) {
  const books = useRouteBooks();
  if (!books.ready || books.sourcings === null)
    return (
      <FormFrame icon={RouteIcon} title="定从哪几家渠道里选" intro={scope ? names.scope(scope) : '选一个业务范围'} write={{ form: { current: null }, busy: false, alarm: '' }} submit={null} onSubmit={() => undefined} onClose={sheet.onClose}>
        {books.ready ? <Note>现在定的是哪几家没有读到，改不了。关掉刷新一下再来。</Note> : <p className="type-body text-idpxyz-breadcrumb">正在读渠道、协议和价卡……</p>}
      </FormFrame>
    );
  return <SourcingFields scope={scope} candidate={candidate} names={names} loaded={books} {...sheet} />;
}
type Loaded = ReturnType<typeof useRouteBooks>;
function SourcingFields({ scope: given, candidate, names, loaded, onDirty, onClose, onDone }: { scope: string; candidate?: string; names: LabelNames; loaded: Loaded } & Pick<LabelFormProps, 'onDirty' | 'onClose' | 'onDone'>) {
  // 照打开那一刻的那一份改：同事在这期间登了新的，提交时由修订号认出来，不盖掉。
  const [opened] = useState(() => loaded.sourcings ?? []);
  const { scopes } = useCommercialNameDirectory();
  const { books } = loaded;
  const now = useMemo(() => new Date(), []);
  const heldOf = (scope: string) => opened.find((row) => row.scope === scope);
  const start = (scope: string): ScopeDraft => {
    const draft = draftOfSourcing(scope, heldOf(scope));
    return candidate === '' || !draft.candidates.length ? { ...draft, candidates: [...draft.candidates, emptyCandidate] } : draft;
  };
  const [draft, setDraft] = useState(() => start(given));
  const [touched, setTouched] = useState(false);
  const [pricingTouched, setPricingTouched] = useState(!!draft.pricingScope);
  const write = useShipmentWrite({ unsaved: touched, onDirty, onDone });
  const change = (next: ScopeDraft) => {
    setTouched(true);
    write.edited();
    // 比价的范围照挑好的价卡走，人自己改过的不动。
    setDraft(pricingTouched ? next : { ...next, pricingScope: pricingScopeOf(next.candidates, books) });
  };
  const swap = (at: number, row: CandidateDraft) => change({ ...draft, candidates: draft.candidates.map((each, index) => (index === at ? row : each)) });
  const issues = scopeIssues(draft);
  const say = (issue?: string) => (write.tried ? issue : undefined);
  const channels = useMemo(() => [...new Set(books.channels.map((row) => row.channelProductId))].flatMap((id) => latestOf(books.channels.filter((row) => row.channelProductId === id)) ?? []).filter((row) => Date.parse(row.effectiveStartsAt) <= now.getTime() && (!row.effectiveEndsAt || now.getTime() < Date.parse(row.effectiveEndsAt))), [books.channels]);
  const pricing = useMemo(() => [...new Set(books.cards.filter((card) => card.direction === 'BUY').map((card) => card.scope))].sort(), [books.cards]);
  const held = heldOf(draft.scope);
  const jobs = [sourcingJob(sourcingOf(draft), held?.revision ?? 0, channelSelectionSourcingEndpoint)];
  const focus = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (candidate !== undefined) focus.current?.scrollIntoView({ block: 'center' });
  }, []);
  const aimed = (row: CandidateDraft, at: number) => (candidate ? row.candidate === candidate : candidate === '' && at === draft.candidates.length - 1);
  return (
    <FormFrame icon={RouteIcon} title="定从哪几家渠道里选" intro={draft.scope ? names.scope(draft.scope) : '一个业务范围一份，出面单时照它比价'} write={write} submit={allSettled(jobs, write.results) ? null : '定下来'} onSubmit={() => void write.write(hasIssue(issues), jobs)} onClose={onClose}>
      {loaded.unread.length ? <Note>{loaded.unread.join('、')}没有读到，下面能选的可能不全。</Note> : null}
      {given ? null : (
        <Select
          label="业务范围"
          value={draft.scope}
          options={[...scopes].map(([value, label]) => ({ value, label: heldOf(value) ? `${label}（定过，照它改）` : label }))}
          issue={say(issues.scope)}
          onChange={(scope) => {
            setDraft(start(scope));
            setPricingTouched(!!heldOf(scope));
            setTouched(true);
          }}
        />
      )}
      {draft.scope ? (
        <Slot label="能走哪几家" as="div" issue={say(issues.candidates)}>
          <ul aria-label="能走的渠道" className="space-y-3">
            {draft.candidates.map((row, at) => {
              const choices = choicesFor(row, draft.scope, books, now, names.party);
              const issue = write.tried ? issues.rows[at] : {};
              const options = channels.map((each) => ({ value: each.channelProductId, label: `${each.name} · ${names.party(each.providerPartyId)}` }));
              const gone = row.candidate && !options.some((option) => option.value === row.candidate) ? [{ value: row.candidate, label: `${names.channel(row.candidate)}（停用了）` }] : [];
              return (
                <li key={at} className="rounded-lg border border-idpxyz-border p-3">
                  <div ref={aimed(row, at) ? focus : undefined} className="space-y-3">
                    <span className="flex items-start gap-2">
                      <span className="min-w-0 flex-1">
                        <Select label="渠道" value={row.candidate} options={[...options, ...gone]} issue={issue.candidate} onChange={(next) => swap(at, refill({ ...emptyCandidate, candidate: next }, draft.scope, books, now))} />
                      </span>
                      <button type="button" aria-label={`去掉${row.candidate ? names.channel(row.candidate) : '这一家'}`} title="去掉这一家，以后不参加比价" className="mt-7 shrink-0 rounded p-1 text-idpxyz-breadcrumb hover:bg-idpxyz-hover" onClick={() => change({ ...draft, only: draft.only?.filter((each) => each !== row.candidate) ?? null, candidates: draft.candidates.filter((_, index) => index !== at) })}>
                        <X aria-hidden className="h-4 w-4" />
                      </button>
                    </span>
                    {row.candidate ? (
                      <>
                        <Select label="用哪个账号" value={row.authorization} options={choices.authorizations} issue={issue.authorization} hint={choices.authorizations.length ? undefined : '这个渠道在这个业务范围里没有能用的账号授权，先到「产品与渠道 › 按渠道」登。'} onChange={(authorization) => swap(at, { ...row, authorization })} />
                        <Select label="按哪份供应商协议" value={row.agreement} options={choices.agreements} issue={issue.agreement} hint={choices.agreements.length ? undefined : '渠道的服务方没有在用的供应商协议，先到「供应商与采购」签。'} onChange={(agreement) => swap(at, refill({ ...row, agreement, plan: '' }, draft.scope, books, now))} />
                        <Select label="按哪张采购价卡算成本" value={row.plan} options={choices.plans} issue={issue.plan} hint={row.agreement && !choices.plans.length ? '协议约定的采购价卡一张都没在用，先到「价格表」登。' : undefined} onChange={(plan) => swap(at, { ...row, plan })} />
                      </>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
          <Button type="button" size="sm" variant="outline" className="mt-2 text-idpxyz-text" onClick={() => change({ ...draft, candidates: [...draft.candidates, emptyCandidate] })}>
            <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
            加一家
          </Button>
        </Slot>
      ) : null}
      {draft.scope ? (
        <>
          <Slot label="客户限不限定渠道" as="div" issue={say(issues.only)}>
            <Choice
              label="客户限不限定渠道"
              value={draft.only ? 'only' : 'any'}
              wrong={!!say(issues.only)}
              options={[
                { value: 'any', label: '不限' },
                { value: 'only', label: '只许走勾上的' },
              ]}
              onChange={(next) => change({ ...draft, only: next === 'only' ? draft.candidates.flatMap((row) => row.candidate || []) : null })}
            />
            {draft.only ? (
              <span className="mt-2 block space-y-1">
                {draft.candidates.flatMap((row) =>
                  row.candidate ? (
                    <label key={row.candidate} className="flex items-center gap-2 type-body text-idpxyz-text">
                      <input type="checkbox" checked={draft.only?.includes(row.candidate) ?? false} onChange={(event) => change({ ...draft, only: event.target.checked ? [...(draft.only ?? []), row.candidate] : (draft.only ?? []).filter((each) => each !== row.candidate) })} />
                      {names.channel(row.candidate)}
                    </label>
                  ) : (
                    []
                  ),
                )}
              </span>
            ) : null}
          </Slot>
          <Select
            label="按哪个计价范围比价"
            value={draft.pricingScope}
            options={[...new Set([...pricing, ...(draft.pricingScope ? [draft.pricingScope] : [])])].map((value) => ({ value, label: names.scope(value) }))}
            issue={say(issues.pricingScope)}
            hint="几家的采购价卡登在同一个计价范围里，才放得到一起比。"
            onChange={(pricingScope) => {
              setPricingTouched(true);
              setTouched(true);
              setDraft({ ...draft, pricingScope });
            }}
          />
        </>
      ) : null}
    </FormFrame>
  );
}

// ── 接渠道的接口 ──

const settingPath = /^settings\.(.+)$/;
const shown = labelTransactionEntryForm('channel-endpoint').fields.filter((field) => field.path !== 'channelAccount' && field.path !== 'kind');
const valuesOf = (row: LabelChannelEndpointRow | undefined): Record<string, string> =>
  Object.fromEntries(shown.map((field) => [field.path, String((settingPath.test(field.path) ? row?.settings[settingPath.exec(field.path)![1]] : row?.[field.path as 'endpoint' | 'credentialVar' | 'timeoutMs']) ?? '')]));

export function EndpointForm({ account, onDirty, onClose, onDone }: { account: string } & LabelFormProps) {
  const { rows } = useEndpoints();
  const [held] = useState(() => rows?.find((row) => row.channelAccount === account));
  const [values, setValues] = useState(() => valuesOf(held));
  const [touched, setTouched] = useState(false);
  const write = useShipmentWrite({ unsaved: touched, onDirty, onDone });
  const issueOf = (path: string, required: boolean | undefined): string | undefined => {
    const value = values[path].trim();
    if (!value) return required ? '要填' : undefined;
    if (path === 'endpoint') return /^https:\/\/\S+$/.test(value) ? undefined : '以 https:// 开头';
    if (path === 'timeoutMs') return /^[1-9]\d*$/.test(value) ? undefined : '填正整数';
    return undefined;
  };
  const settings = Object.fromEntries(shown.flatMap((field) => (settingPath.test(field.path) && values[field.path].trim() ? [[settingPath.exec(field.path)![1], values[field.path].trim()]] : [])));
  const jobs = [endpointJob({ channelAccount: account, kind: 'USPS', endpoint: values.endpoint.trim(), credentialVar: values.credentialVar.trim(), timeoutMs: Number(values.timeoutMs), settings })];
  return (
    <FormFrame icon={Plug} title={held ? '改渠道接口' : '接上渠道接口'} intro={`${account} · USPS`} write={write} submit={held ? '换成这样' : '接上'} onSubmit={() => void write.write(shown.some((field) => issueOf(field.path, field.required)), jobs)} onClose={onClose}>
      <Hint>接上以后，这个账号的面单由系统直接去买、去作废。现在随产品的只有 USPS 一家；别家照旧到渠道那边下单、回来录结果。</Hint>
      {shown.map((field) => {
        const issue = write.tried ? issueOf(field.path, field.required) : undefined;
        const set = (value: string) => {
          setTouched(true);
          setValues({ ...values, [field.path]: value });
        };
        return (
          <Slot key={field.path} label={field.label} must={field.required} issue={issue}>
            {field.kind === 'select' ? (
              <select className={inputClass} data-wrong={wrong(issue)} value={values[field.path]} onChange={(event) => set(event.target.value)}>
                <option value="">未选</option>
                {field.options?.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            ) : (
              <input className={inputClass} data-wrong={wrong(issue)} placeholder={field.required ? field.placeholder : '可空'} value={values[field.path]} onChange={(event) => set(event.target.value)} />
            )}
            {field.hint ? <Hint>{field.hint}</Hint> : null}
          </Slot>
        );
      })}
    </FormFrame>
  );
}
