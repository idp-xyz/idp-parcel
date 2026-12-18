import { useCallback, useEffect, useMemo, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { Button, Dialog, DialogContent, Input } from '@idpxyz/ui-primitives';
import { moduleInfoById } from '../../navigation';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { useNavigationStanding } from '../use-navigation-standing';
import { useUnsavedGuard } from '../party/unsaved-guard';
import { approvalKindFromHash, approvalRulesHash } from './approval-address';
import { listOperators } from './api';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { currentDisplayTimeZone, formatInstant } from '../moment';
import { faceLabel } from './presentation';
import { History, People, person, type NameOf } from './ApprovalFacts';
import {
  describe,
  eligibility,
  kinds,
  mode,
  plan,
  policy,
  read,
  roster,
  startDraft,
  status,
  verbs,
  weakening,
  type Action,
  type Change,
  type Draft,
  type Kind,
  type Snapshot,
} from './approval-model';
import { useApprovalPolicies } from './use-approval-policies';

const panel = 'rounded border border-idpxyz-border bg-idpxyz-bg p-4';
const muted = 'text-idpxyz-textMuted';
const option = 'flex cursor-pointer items-start gap-2 rounded border p-3';
const selected = 'border-idpxyz-accent bg-[color:var(--ds-status-info-bg-subtle)]';
const idle = 'border-idpxyz-border hover:border-idpxyz-accent';
type Drafts = Partial<Record<Kind, Draft>>;

const info = moduleInfoById['approval-rules'];

export function ApprovalRulesPage() {
  const { navigation } = useNavigationStanding();
  if (navigation.administer === false) {
    return (
      <section className="space-y-3 p-4 type-body text-idpxyz-text">
        <h1 className="type-title font-semibold">{info.title}</h1>
        <p role="alert">当前账号没有「用户及权限管理」权限，无法查看或修改审批规则。</p>
        <a className="text-idpxyz-accent underline" href="#/workbench">
          返回工作台
        </a>
      </section>
    );
  }
  return <ApprovalRulesView />;
}

// 现有人员随规则一起返回。仅在历史经办人已不在名单时，沿用操作者目录的姓名补充显示。
function useHistoricalNames(data?: Snapshot) {
  const [names, setNames] = useState(new Map<string, string>());
  const actors = useMemo(() => new Set(data?.access.map((entry) => entry.actor)), [data]);
  const missing = useMemo(
    () =>
      data &&
      kinds.some((k) =>
        data.rules[k].some(
          (v) => (v.registeredBy && !actors.has(v.registeredBy)) || v.events.some((event) => !actors.has(event.actor)),
        ),
      ),
    [actors, data],
  );
  useEffect(() => {
    if (!missing) return;
    let cancelled = false;
    void listOperators().then((result) => {
      if (cancelled || result.kind !== 'outcome') return;
      const named = new Map<string, string>();
      for (const operator of result.body.operators) {
        if (operator.name) named.set(`${operator.issuer}#${operator.subject}`, operator.name);
      }
      setNames(named);
    });
    return () => {
      cancelled = true;
    };
  }, [missing]);
  return (actor: string) => (actors.has(actor) ? undefined : names.get(actor));
}

function ApprovalRulesView() {
  const [kind, setKind] = useState(() => approvalKindFromHash(window.location.hash));
  useOwnAddressChange(() => setKind(approvalKindFromHash(window.location.hash)));
  const [drafts, setDrafts] = useState<Drafts>({});
  const [preview, setPreview] = useState<Change>();
  const [reason, setReason] = useState('');
  const reset = useCallback((change: Pick<Change, 'items' | 'action'>) => {
    if (change.action !== 'SUBMIT') return;
    setDrafts((old) => {
      const copy = { ...old };
      for (const item of change.items) delete copy[item.kind];
      return copy;
    });
  }, []);
  const { data, activeTab, now, busy, notice, problem, retry, refresh, save, clearNotice } = useApprovalPolicies(reset);
  const nameOf = useHistoricalNames(data);
  // 浏览器前进、后退也可能切换业务。确认框只属于打开它的规则，不能浮在另一个页面上。
  useEffect(() => {
    if (!activeTab || (preview && preview.items[0].kind !== kind)) setPreview(undefined);
  }, [activeTab, kind, preview]);
  useUnsavedGuard('approval-rules', !!retry || busy || Object.keys(drafts).length > 0 || !!(preview && reason));
  const locked = busy || !!retry;
  const message = (problem || notice) && (
    <div role="status" className={panel + ' flex flex-wrap items-center gap-2'}>
      <div className="flex-1">
        <p>{notice}</p>
        <p className="text-idpxyz-danger">{problem}</p>
      </div>
      {!busy && (problem || retry) && (
        <Button variant="outline" onClick={() => void refresh()}>
          刷新核对
        </Button>
      )}
      {retry && !busy && (
        <Button className={primaryActionClass} onClick={() => void save(retry)}>
          重试原请求
        </Button>
      )}
    </div>
  );
  if (!data)
    return (
      <section className="space-y-3 p-4 type-body text-idpxyz-text">
        <h1 className="type-title font-semibold">{info.title}</h1>
        {message || '正在读取审批规则…'}
      </section>
    );

  const rows = data.rules[kind];
  const { current, pending, latest } = status(rows, now);
  const draft = drafts[kind] ?? startDraft(rows, now);
  const edit = (patch: Partial<Draft>) => {
    clearNotice();
    setDrafts({ ...drafts, [kind]: { ...draft, ...patch } });
  };
  const planned = plan(data, now, kind, draft);
  const people = roster(data.access, now);
  const active = kinds.filter((k) => status(data.rules[k], now).current);
  const registered = kinds.filter((k) => {
    const s = status(data.rules[k], now);
    return s.current || s.pending;
  });
  const open = (action: Action) => {
    const change = action === 'SUBMIT' ? planned.body : { action, items: [{ kind, version: latest }], reason: '' };
    setReason(change.reason);
    setPreview({ ...change, requestId: crypto.randomUUID() });
  };
  const updatePending = pending?.state === 'PENDING';
  const self = pending?.registeredBy === data.actor;
  const pendingTime = pending ? Date.parse(pending.effectiveAt) : now;
  return (
    <div data-approval-view className="min-h-0 flex-1 overflow-auto p-3 type-body text-idpxyz-text sm:p-4">
      <div className="mx-auto flex max-w-5xl flex-col gap-3">
        <header className="flex flex-wrap items-center gap-3">
          <div className="mr-auto">
            <h1 className="type-title font-semibold text-idpxyz-textBright">{info.title}</h1>
            <p className={'mt-1 ' + muted}>{info.summary}</p>
          </div>
          <a href="#/operator-access" className="inline-flex items-center gap-1.5 text-idpxyz-accent hover:underline">
            <KeyRound className="h-4 w-4" aria-hidden />
            配置权限
          </a>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void refresh()}>
            刷新
          </Button>
        </header>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <strong className="text-idpxyz-textBright">
            已登记 {registered.length} / {kinds.length}
          </strong>
          <span className={muted}>
            生效中 {active.length} 项{registered.length < kinds.length && ' · 未登记的业务暂时无法审批'}
          </span>
        </div>
        <div role="group" aria-label="选择业务" className="grid gap-2 sm:grid-cols-3">
          {kinds.map((k) => {
            const { current: v, pending: next } = status(data.rules[k], now);
            const check = eligibility(people, k, v?.distinct, v?.required === read, v);
            return (
              <button
                type="button"
                key={k}
                aria-pressed={kind === k}
                className={option + ' flex-col text-left ' + (kind === k ? selected : idle)}
                onClick={() => {
                  window.location.hash = approvalRulesHash(k);
                }}
              >
                <span className="flex w-full flex-wrap items-center justify-between gap-2">
                  <strong className="text-idpxyz-textBright">{policy[k].title}</strong>
                  <StatusPill label={v ? '生效中' : next ? '待生效' : '未登记'} tone={v ? 'good' : next ? 'info' : 'muted'} />
                </span>
                <span className={muted}>
                  {v ? mode(v.distinct) : '待配置'} · {check.issue || '候选 ' + check.approvers.length + ' 人'}
                </span>
                {!!next && v && <span>{next.state === 'PENDING' ? '新版待复核' : '新版待生效'}</span>}
                {drafts[k] && <span className="text-idpxyz-accent">有未保存的修改</span>}
              </button>
            );
          })}
        </div>
        {message}
        <section className={panel + ' space-y-3'} aria-label={policy[kind].title + '审批规则'}>
          <header>
            <h2 className="type-value font-semibold text-idpxyz-textBright">
              {policy[kind].title} · {current ? '第 ' + current.version + ' 版生效中' : '未生效'}
            </h2>
            <p className={'mt-1 ' + muted}>{policy[kind].scope}</p>
          </header>
          {current && (
            <div className="space-y-2">
              <p>
                现行规则　{describe(kind, current)}　{formatInstant(current.effectiveAt)} 生效
              </p>
              {!current.events.length && <p>旧版使用业务配置管理权限。保存新版后将改用独立审批权限，请提前配置人员。</p>}
              <People
                data={data}
                nameOf={nameOf}
                kind={kind}
                at={now}
                distinct={current.distinct}
                requireRead={current.required === read}
                existing={current}
              />
            </div>
          )}
          {pending ? (
            <div className="space-y-3 border-t border-idpxyz-border pt-3">
              <strong>
                第 {pending.version} 版 · {updatePending ? '待另一位管理员复核' : '待生效'}
              </strong>
              <p>
                {describe(kind, pending)}　{pendingTime > now ? formatInstant(pending.effectiveAt) + ' 起' : '复核通过后立即生效'}
              </p>
              <p className="break-all">
                {person(data, nameOf, pending.registeredBy)} 提交于 {formatInstant(pending.registeredAt)}　
                {pending.events[0]?.reason}
              </p>
              <People
                data={data}
                nameOf={nameOf}
                kind={kind}
                at={Math.max(now, pendingTime)}
                scheduled
                distinct={pending.distinct}
                requireRead={pending.required === read}
              />
              {updatePending && self && <p>你提交了本次变更，不能自行复核。复核前沿用现行规则。</p>}
              <div className="flex flex-wrap gap-2">
                {updatePending && !self && (
                  <>
                    <Button className={primaryActionClass} disabled={locked} onClick={() => open('APPROVE')}>
                      通过复核
                    </Button>
                    <Button variant="outline" disabled={locked} onClick={() => open('REJECT')}>
                      驳回
                    </Button>
                  </>
                )}
                <Button variant="outline" disabled={locked} onClick={() => open('CANCEL')}>
                  撤回变更
                </Button>
              </div>
            </div>
          ) : (
            <fieldset disabled={locked} className="min-w-0 space-y-3">
              <legend className="pb-2 font-semibold">{current ? '修改规则' : '审批方式'}</legend>
              <div className="grid gap-2 lg:grid-cols-2">
                {[true, false].map((distinct) => (
                  <label key={String(distinct)} className={option + ' ' + (draft.distinct === distinct ? selected : idle)}>
                    <input
                      type="radio"
                      className="mt-1"
                      name="approval-mode"
                      checked={draft.distinct === distinct}
                      onChange={() => edit({ distinct })}
                    />
                    <span>
                      <strong>
                        {mode(distinct)}
                        {distinct && '（推荐）'}
                      </strong>
                      <span className={'mt-1 block ' + muted}>
                        {distinct ? '录入人与审批人必须是不同账号。' : '录入人也可审批，仍须手动批准，不会自动通过。'}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <span>审批人必须持有「{faceLabel(policy[kind].face)}」</span>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={draft.requireRead} onChange={(e) => edit({ requireRead: e.target.checked })} />
                  额外要求「数据查看」
                </label>
              </div>
              {(!current || drafts[kind]) && (
                <People
                  data={data}
                  nameOf={nameOf}
                  kind={kind}
                  at={planned.at}
                  scheduled={planned.at > now}
                  distinct={draft.distinct}
                  requireRead={draft.requireRead}
                />
              )}
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <span className="font-medium">同时应用到</span>
                {kinds
                  .filter((k) => k !== kind)
                  .map((k) => {
                    const s = status(data.rules[k], now);
                    const checked = draft.others[k] !== undefined;
                    const conflict = s.pending ? '有待处理变更' : drafts[k] ? '有未保存修改' : '';
                    return (
                      <label key={k} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!checked && !!conflict}
                          onChange={(e) => edit({ others: { ...draft.others, [k]: e.target.checked ? s.latest : undefined } })}
                        />
                        {policy[k].title}
                        {conflict && '（' + conflict + '）'}
                      </label>
                    );
                  })}
              </div>
              <div className="grid items-start gap-3 lg:grid-cols-2">
                <label className="space-y-1">
                  <span>变更原因（必填）</span>
                  <Input
                    value={draft.reason}
                    maxLength={500}
                    placeholder="例如，首次启用双人审批"
                    onChange={(e) => edit({ reason: e.target.value })}
                  />
                </label>
                <div className="space-y-1">
                  <p>
                    {planned.body.items.some((i) =>
                      weakening(status(data.rules[i.kind], now).current, !!i.distinct, !!i.requireRead),
                    )
                      ? '生效时间（降低要求须先复核）'
                      : '生效时间'}
                  </p>
                  <div className="flex min-h-8 flex-wrap items-center gap-4">
                    {[false, true].map((scheduled) => (
                      <label key={String(scheduled)} className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="effective"
                          checked={draft.scheduled === scheduled}
                          onChange={() => edit({ scheduled })}
                        />
                        {scheduled ? '指定时间' : '立即生效'}
                      </label>
                    ))}
                  </div>
                  {draft.scheduled && (
                    <label className={muted}>
                      {currentDisplayTimeZone()}
                      <Input type="datetime-local" value={draft.wall} onChange={(e) => edit({ wall: e.target.value })} />
                    </label>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3 border-t border-idpxyz-border pt-3">
                <span className={'min-w-0 flex-1 ' + muted}>
                  {planned.body.items.some((i) => i.kind !== kind && !!drafts[i.kind])
                    ? '请取消勾选有未保存修改的业务，或先处理它的草稿。'
                    : planned.problem || '保存前将逐项核对人员、变更内容和生效条件。'}
                </span>
                {drafts[kind] && (
                  <Button variant="outline" onClick={() => reset({ action: 'SUBMIT', items: [{ kind, version: latest }] })}>
                    重置
                  </Button>
                )}
                <Button
                  className={primaryActionClass}
                  disabled={!!planned.problem || !!problem || planned.body.items.some((i) => i.kind !== kind && !!drafts[i.kind])}
                  onClick={() => open('SUBMIT')}
                >
                  预览并保存{planned.body.items.length > 1 ? '（' + planned.body.items.length + ' 项）' : ''}
                </Button>
              </div>
            </fieldset>
          )}
        </section>
        <History key={kind} data={data} nameOf={nameOf} kind={kind} now={now} />
        <p className={muted}>待办单据按审批时生效的规则执行。已完成的审批保留原结果。降低审批要求须经另一位权限管理员复核。</p>
      </div>
      {preview && (
        <Confirm
          data={data}
          change={preview}
          now={now}
          nameOf={nameOf}
          reason={reason}
          setReason={setReason}
          close={() => setPreview(undefined)}
          submit={() => {
            setPreview(undefined);
            void save({ ...preview, reason: reason.trim() });
          }}
        />
      )}
    </div>
  );
}

function Confirm({
  data,
  change,
  now,
  nameOf,
  reason,
  setReason,
  close,
  submit,
}: {
  data: Snapshot;
  change: Change;
  now: number;
  nameOf: NameOf;
  reason: string;
  setReason: (v: string) => void;
  close: () => void;
  submit: () => void;
}) {
  const create = change.action === 'SUBMIT';
  const title = create ? '确认保存审批规则' : '确认' + verbs[change.action];
  const stale =
    change.items.some((item) => {
      const { latest, pending } = status(data.rules[item.kind], now);
      return (
        item.version !== latest || (create ? !!pending : !pending || (change.action !== 'CANCEL' && pending.state !== 'PENDING'))
      );
    }) ||
    (!!change.effectiveAt && Date.parse(change.effectiveAt) <= now);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent size="md" className="w-[min(94vw,38rem)] max-w-[94vw] p-5" aria-label={title}>
        <div className="flex max-h-[76vh] flex-col gap-3 type-body">
          <h2 className="type-title font-semibold">{title}</h2>
          <div className="min-h-0 space-y-3 overflow-auto pr-1">
            {change.items.map((item) => {
              const { kind } = item;
              const { current, pending } = status(data.rules[kind], now);
              const distinct = item.distinct ?? pending?.distinct ?? false;
              const requireRead = item.requireRead ?? pending?.required === read;
              const review = create && weakening(current, distinct, requireRead);
              const at = Math.max(now, Date.parse(change.effectiveAt ?? pending?.effectiveAt ?? data.now));
              const admins = eligibility(roster(data.access, now), kind, distinct, requireRead).admins;
              return (
                <section key={kind} className="space-y-2 break-words">
                  <strong>
                    {policy[kind].title} · 第 {item.version + (create ? 1 : 0)} 版
                  </strong>
                  <p className={muted}>现行　{describe(kind, current)}</p>
                  <p>
                    变更　{mode(distinct)} · {faceLabel(policy[kind].face)}
                    {requireRead && ' · 数据查看'}
                  </p>
                  {change.action === 'CANCEL' || change.action === 'REJECT' ? (
                    <p>该版不会生效，现行规则保持不变。</p>
                  ) : (
                    <>
                      {!distinct && <p>录入人可以自行审批，仍需手动批准。</p>}
                      {review && (
                        <p className="font-medium">
                          审批要求降低，须由另一位权限管理员复核。
                          {!admins.some((a) => a !== data.actor) && '当前没有其他权限管理员，变更将保持待复核状态。'}
                        </p>
                      )}
                      <p>
                        {at > now
                          ? '计划于 ' +
                            formatInstant(new Date(at).toISOString()) +
                            ' 生效' +
                            (review ? '，逾期从复核通过时起执行' : '')
                          : review
                            ? '复核通过后生效'
                            : '确认后立即生效'}
                      </p>
                      <People
                        nameOf={nameOf}
                        data={data}
                        at={at}
                        kind={kind}
                        distinct={distinct}
                        requireRead={requireRead}
                        scheduled={at > now}
                      />
                    </>
                  )}
                </section>
              );
            })}
            <p className={muted}>新规则适用于生效时仍待审批的单据，已完成的审批不受影响。</p>
            {create ? (
              <p className="break-all">变更原因　{reason}</p>
            ) : (
              <label>
                {verbs[change.action]}原因（必填）
                <Input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
              </label>
            )}
            {stale && <p role="alert">规则或生效时间有变化，请返回核对。</p>}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={close}>
              {create ? '返回编辑' : '取消'}
            </Button>
            <Button className={primaryActionClass} disabled={stale || !reason.trim()} onClick={submit}>
              {create ? '确认保存' : title}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
