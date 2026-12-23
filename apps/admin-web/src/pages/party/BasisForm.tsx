import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ClipboardCheck } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import type { ApiResult } from '../catalogue-api';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { EnabledCurrencyPicker } from '../reference-data/EnabledCurrencyPicker';
import { currencyLabel } from '../refdata-names';
import { commercialPolicyConditions, commercialPolicyLoaders, listCommercialPolicyPage, registerResolutionKey, type CreditPolicyRecord, type SettlementPolicyRecord } from './api';
import { basisMoved, basisStart, chosenSettlement, contractFor, creditChoices, settleChoices, settleWords, type BasisSource } from './basis-start';
import { accountOptions, Choice } from './ContractFields';
import type { CustomerCover } from './customer-cover';
import { fieldProblemText } from './field-problem-text';
import { inputClass, linkClass, outline, Sheet } from './party-workspace-parts';
import { policiesHash } from './commercial-policies-address';
import { unanswered } from './publication-run';
import { SearchableSelect } from './PublicationFormFields';
import { Footer, Hint, Slot, Wrong } from './PublicationRun';
import { ChargeScopeInput } from './ReferenceSuggestions';
import { SuggestedInput } from './reference-inputs';
import { latestResolutionKey, requiredBaseOptions, resolutionKeyDraftOf, resolutionKeyGaps, resolutionKeyPayload, resolutionKeyVersionLabel, withRequiredBase, type RequiredBase, type ResolutionKeyDraft } from './resolution-key-form';
import { ScopePicker } from './ScopePicker';
import { companyShort, partyShort } from './settlement-cover';
import { registrationGroup } from './unsaved-guard';
import { useKept } from './use-party-network';
import { readWholeRegister } from './whole-register';
import { useSheetForm } from './WorkspaceFrame';

const everySettlement = (): Promise<ApiResult<SettlementPolicyRecord[]>> =>
  readWholeRegister((after) => listCommercialPolicyPage(commercialPolicyConditions('SETTLEMENT_POLICY', { pageSize: 200 }), after), (body) => (body.kind === 'SETTLEMENT_POLICY' ? body.policies : []));
const noSettlement: SettlementPolicyRecord[] = [];
const noCredit: CreditPolicyRecord[] = [];

/** 勾上以后接单时会去找什么。 */
const baseHints: Record<RequiredBase, string> = {
  SERVICE_PRODUCT: '委托上选的产品要在用',
  CUSTOMER_CONTRACT: '这个账户在这个范围里的合同',
  ACCEPTANCE_RULE_PACKAGE: '接单前要查哪几样',
  PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY: '先冻结预付款，或先查额度',
  SETTLEMENT_POLICY: '预付还是账期',
  CREDIT_POLICY: '账期客户能欠多少',
  AUTHORIZATION_RULE: '谁能取消、谁能放行',
  CUSTOMER_SERVICE_RULE: '索赔期限与赔付',
  SUPPLIER_AGREEMENT: '用哪份供应商协议',
};

export interface BasisSaved {
  accountId: string;
  version: number;
  /** 内容和最新一版一样，没有多出一版。 */
  same: boolean;
}

/**
 * 登接单依据：接这个账户的委托时，按哪家公司、哪个范围去找合同与规则，要找齐哪几种。登过的改就是在最新一版上登新的一版。公司、
 * 费用与币种从合同上定好的结法里挑，挑不着的才自己写。
 */
export function BasisForm({
  cover,
  start,
  onDirty,
  onClose,
  onDone,
  onRefresh,
}: {
  cover: CustomerCover;
  start: BasisSource;
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  onDone: (saved: BasisSaved) => void;
  /** 同事刚登过：重读那一册。 */
  onRefresh: () => void;
}) {
  const settlements = useKept(everySettlement);
  const policies = settlements.body ?? noSettlement;
  const credits = useKept(commercialPolicyLoaders.CREDIT_POLICY);
  // 怎么结那一册读到之前先不摆：公司、费用、币种要照它带，先摆出来填到一半会被换掉。
  if (settlements.answer === null) return <Waiting onClose={onClose} />;
  return (
    <BasisFields
      {...{ cover, start, onDirty, onClose, onDone, onRefresh, policies }}
      credits={credits.body?.kind === 'CREDIT_POLICY' ? credits.body.policies : noCredit}
      unread={{ settlement: settlements.body ? undefined : settlements.query.retry, credit: credits.body ? undefined : credits.answer ? credits.query.retry : 'reading' }}
    />
  );
}
const Waiting = ({ onClose }: { onClose: () => void }) => (
  <Sheet icon={ClipboardCheck} title="登接单依据" intro="接这个账户的委托时，按哪家公司、哪个范围去找合同与规则" onClose={onClose}>
    <p className="type-body text-idpxyz-breadcrumb">正在读合同与结算政策…</p>
  </Sheet>
);

const Unread = ({ what, onRetry }: { what: string; onRetry: (() => void) | 'reading' }) =>
  onRetry === 'reading' ? (
    <p className="type-body text-idpxyz-breadcrumb">正在读{what}…</p>
  ) : (
    <p role="alert" className="type-body text-idpxyz-danger">
      {what}这会儿没读到，不知道定过哪几项。
      <button type="button" className={linkClass + ' ml-1'} onClick={onRetry}>
        再读一次
      </button>
    </p>
  );

function BasisFields({
  cover,
  start,
  policies,
  credits,
  unread,
  onDirty,
  onClose,
  onDone,
  onRefresh,
}: Parameters<typeof BasisForm>[0] & {
  policies: readonly SettlementPolicyRecord[];
  credits: readonly CreditPolicyRecord[];
  /** 没读到的那一册怎么重读；没读到和册上没有是两回事，说成没有会让人去重复建一条。 */
  unread: { settlement?: () => void; credit?: (() => void) | 'reading' };
}) {
  const zone = currentDisplayTimeZone();
  const [opened, setOpened] = useState<ResolutionKeyDraft>(() => basisStart(cover, start, policies));
  const [draft, setDraft] = useState(opened);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [alarm, setAlarm] = useState('');
  const [written, setWritten] = useState({ settlement: false, credit: false });
  const { form, live, point, finish } = useSheetForm(registrationGroup('resolution-key'), { unsaved: JSON.stringify(draft) !== JSON.stringify(opened), running: busy, onDirty });
  const patch = (change: Partial<ResolutionKeyDraft>) => {
    setAlarm('');
    setDraft((now) => ({ ...now, ...change }));
  };

  const account = cover.accounts.get(draft.customerAccountId);
  const latest = account?.basis ? latestResolutionKey(account.basis.record) : null;
  const amending = draft.baseVersion > 0;
  /** 填到一半时同事先登了一版：在旧的一版上改会被拒，内容换不换由人点。 */
  const overtaken = latest && latest.version > draft.baseVersion ? latest.version : null;
  const gaps = tried ? resolutionKeyGaps(draft, zone) : [];
  const problems: Record<string, string[]> = {};
  for (const gap of gaps) (problems[gap.path] ??= []).push(gap.text.replace(/。$/, ''));
  const issue = (path: string) => problems[path]?.[0];

  const line = account && contractFor(account, draft.scope);
  const choices = useMemo(() => settleChoices(cover, line, policies), [cover, line, policies]);
  const settles = draft.requiredBases.includes('SETTLEMENT_POLICY');
  const chosen = chosenSettlement(choices, draft);
  const blankTerms = !draft.chargeScope && !draft.currency;
  /** 合同上定好的里面挑得到就只给挑；挑不到、或人要自己写，才摆出那几格。 */
  const byHand = settles && (written.settlement || !choices.length || (!chosen && !blankTerms));
  const lends = draft.requiredBases.includes('CREDIT_POLICY');
  const levels = useMemo(() => creditChoices(cover.book.now, draft, credits), [cover, draft.scope, draft.legalEntity, credits]);
  const level = levels.find((l) => l.level === draft.creditLevel && l.chargeType === draft.creditChargeType);
  const levelByHand = lends && (written.credit || !levels.length || (!level && !!(draft.creditLevel || draft.creditChargeType)));
  // 换了账户、换了范围或公司，原来挑的那一条就不在候选里了：没有手写过的跟着清掉，免得留着一格对不上的值。
  const last = useRef({ choices, levels });
  useEffect(() => {
    const before = last.current;
    last.current = { choices, levels };
    setDraft((now) => {
      const lost = !written.settlement && chosenSettlement(before.choices, now) && !chosenSettlement(choices, now);
      const only = choices.length === 1 ? choices[0] : undefined;
      const { key: _, method: __, ...terms } = only ?? { key: '', method: '', legalEntity: now.legalEntity, counterparty: now.counterparty, chargeScope: '', currency: '' };
      const gone = !written.credit && before.levels.some((l) => l.level === now.creditLevel && l.chargeType === now.creditChargeType) && !levels.some((l) => l.level === now.creditLevel && l.chargeType === now.creditChargeType);
      return lost || gone ? { ...now, ...(lost ? terms : {}), ...(gone ? { creditLevel: '', creditChargeType: '' } : {}) } : now;
    });
  }, [choices, levels]);

  /** 勾上「结算政策」时，合同上只定了一项就直接选中它；没定的，和谁结先放客户自己。 */
  const tick = (base: RequiredBase, checked: boolean) => {
    setAlarm('');
    setDraft((now) => {
      const next = withRequiredBase(now, base, checked);
      if (base !== 'SETTLEMENT_POLICY' || !checked || now.chargeScope || now.currency) return next;
      const only = choices.length === 1 ? choices[0] : undefined;
      if (only) return { ...next, legalEntity: only.legalEntity, counterparty: only.counterparty, chargeScope: only.chargeScope, currency: only.currency };
      return { ...next, counterparty: now.counterparty || (cover.accounts.get(now.customerAccountId)?.customerId ?? '') };
    });
  };
  const change = (accountId: string) => {
    const next = basisStart(cover, { ...start, accountId }, policies);
    // 登过的从它最新一版改起。
    const kept = next.baseVersion || amending ? next : basisMoved(draft, basisStart(cover, { ...start, accountId: draft.customerAccountId }, policies), next, !written.settlement && !!chosen);
    setDraft(kept);
    if (next.baseVersion) setOpened(next);
    setTried(false);
    setAlarm('');
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setTried(true);
    setAlarm('');
    const payload = resolutionKeyPayload(draft, zone);
    if (!payload) return point();
    setBusy(true);
    const answer = await registerResolutionKey(payload);
    if (!live.current) return;
    setBusy(false);
    if (answer.kind !== 'outcome') return setAlarm(unanswered(answer, '保存'));
    const { outcome, cause } = answer.body;
    if (outcome === 'SAVED' || outcome === 'ALREADY_REGISTERED') {
      finish();
      return onDone({ accountId: draft.customerAccountId, version: draft.baseVersion + Number(outcome === 'SAVED'), same: outcome !== 'SAVED' });
    }
    if (outcome === 'CONTENT_CONFLICT') {
      onRefresh();
      return setAlarm('没有保存：同事刚登过一版，照最新的重新改');
    }
    setAlarm(cause ? fieldProblemText(cause).text : '没能保存，请核对内容再试');
  };

  const companies = [...cover.book.companies].filter((c) => !c.closed || c.entityIds.includes(draft.legalEntity)).flatMap((c) => c.entityIds.map((id) => ({ value: id, label: `${c.short} · ${id}` })));
  const parties = cover.book.units.map((u) => ({ value: u.id, label: `${u.short} · ${u.id}` }));
  const customer = account?.customerId ?? '';
  return (
    <Sheet
      icon={ClipboardCheck}
      title={amending ? '改接单依据' : '登接单依据'}
      intro={amending ? `${draft.customerAccountId} · 照${resolutionKeyVersionLabel(draft.baseVersion)}改，旧版都留着` : '接这个账户的委托时，按哪家公司、哪个范围去找合同与规则'}
      onClose={onClose}
    >
      <form ref={form} className="space-y-5" noValidate onSubmit={(e) => void submit(e)}>
        <fieldset disabled={busy} className="m-0 min-w-0 space-y-5 border-0 p-0">
          <div data-wrong={issue('customerAccountId') ? '' : undefined}>
            <Slot label="客户账户" must issue={issue('customerAccountId')} as="div">
              <SearchableSelect ariaLabel="客户账户" options={accountOptions(cover)} value={draft.customerAccountId} disabled={busy} unknownNote="账户册里没有这个编号" onChange={change} />
              {overtaken !== null ? (
                <Wrong>
                  同事刚登到{resolutionKeyVersionLabel(overtaken)}，你填的还是在它之前的内容。
                  <button
                    type="button"
                    className={linkClass + ' ml-1'}
                    onClick={() => {
                      const next = resolutionKeyDraftOf(account!.basis!.record);
                      setDraft(next);
                      setOpened(next);
                      setAlarm('');
                    }}
                  >
                    换成{resolutionKeyVersionLabel(overtaken)}的内容
                  </button>
                </Wrong>
              ) : null}
              {account && account.basis === undefined ? <Wrong>这会儿读不到已登的接单依据，看不出这个账户登过没有；登过的在这里改不了。</Wrong> : null}
            </Slot>
          </div>
          <div data-wrong={issue('scope') ? '' : undefined}>
            <ScopePicker label="业务范围" must path="scope" problems={problems} value={draft.scope} locked={busy} note={line ? `${line.key} 就签在这个范围` : '合同、规则签在哪个范围，这里就选哪个'} onChange={(scope) => patch({ scope })} />
          </div>
          <div data-wrong={issue('legalEntity') ? '' : undefined}>
            <Slot label="我们哪家公司接" must issue={issue('legalEntity')} as="div">
              <SearchableSelect ariaLabel="我们哪家公司接" options={companies} value={draft.legalEntity} disabled={busy} unknownNote="公司主体里没有这个编号" onChange={(legalEntity) => patch({ legalEntity })} />
              <Hint>和客户签合同、承担服务责任的那一家。</Hint>
            </Slot>
          </div>

          <div role="group" aria-label="接单要找齐哪几种" data-wrong={issue('requiredBases') ? '' : undefined}>
            <span className="mb-1 block type-body text-idpxyz-text">
              接单要找齐哪几种<span className="ml-0.5 text-idpxyz-danger">*</span>
            </span>
            <ul className="rounded-lg border border-idpxyz-border">
              {requiredBaseOptions.map((option) => (
                <li key={option.value} className="sw-list-item !px-3 !py-1.5">
                  <label className="flex min-w-0 flex-1 items-center gap-2 type-value text-idpxyz-text">
                    <input type="checkbox" checked={draft.requiredBases.includes(option.value)} onChange={(e) => tick(option.value, e.target.checked)} />
                    <span className="shrink-0">{option.label}</span>
                    <span className="ml-auto truncate type-body text-idpxyz-breadcrumb">{baseHints[option.value]}</span>
                  </label>
                </li>
              ))}
            </ul>
            {issue('requiredBases') ? <Wrong>{issue('requiredBases')}</Wrong> : <Hint>勾的每一种都要正好有一份在用；没有、或同时有两份，委托都接不下来。</Hint>}
          </div>

          {settles ? (
            <section className="space-y-2" aria-label="按哪一项怎么结">
              <h3 className="type-value font-medium text-idpxyz-text">按哪一项怎么结</h3>
              {choices.length ? (
                <ul className="rounded-lg border border-idpxyz-border" data-wrong={!byHand && (issue('chargeScope') || issue('currency')) ? '' : undefined}>
                  {choices.map((c) => (
                    <li key={c.key} className="sw-list-item !px-3 !py-1.5">
                      <label className="flex min-w-0 flex-1 items-center gap-2 type-value text-idpxyz-text">
                        <input
                          type="radio"
                          name="basis-settlement"
                          checked={!byHand && chosen?.key === c.key}
                          onChange={() => {
                            setWritten((w) => ({ ...w, settlement: false }));
                            patch({ legalEntity: c.legalEntity, counterparty: c.counterparty, chargeScope: c.chargeScope, currency: c.currency });
                          }}
                        />
                        <span className="min-w-0">
                          <span className="block truncate">{settleWords(c)}</span>
                          <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">
                            {currencyLabel(c.currency)} · {companyShort(cover.book, c.legalEntity)} 和 {partyShort(cover.book, c.counterparty)} 结 · {c.key.replace('@', ' ')}
                          </span>
                        </span>
                      </label>
                    </li>
                  ))}
                  <li className="sw-list-item !px-3 !py-1.5">
                    <label className="flex items-center gap-2 type-value text-idpxyz-text">
                      <input type="radio" name="basis-settlement" checked={byHand} onChange={() => setWritten((w) => ({ ...w, settlement: true }))} />
                      都不是，自己写
                    </label>
                  </li>
                </ul>
              ) : unread.settlement ? (
                <Unread what="结算政策" onRetry={unread.settlement} />
              ) : (
                <p className="type-body text-idpxyz-text">
                  {line ? `${line.key} 还没定怎么结，先定了再登，这几格就不用自己写。` : '这个范围里还没有合同，找不到怎么结。'}
                  {line ? (
                    <a className={linkClass + ' ml-1'} href={policiesHash('#/commercial-policies', { tab: 'registers', register: 'SETTLEMENT_POLICY' })}>
                      去定怎么结
                    </a>
                  ) : null}
                </p>
              )}
              {!byHand && issue('chargeScope') ? <Wrong>选一项</Wrong> : null}
              {byHand ? (
                <div className="space-y-3">
                  <div data-wrong={issue('counterparty') ? '' : undefined}>
                    <Slot label="和谁结" must issue={issue('counterparty')} as="div">
                      <SearchableSelect ariaLabel="和谁结" options={parties} value={draft.counterparty} disabled={busy} unknownNote="往来单位里没有这个编号" onChange={(counterparty) => patch({ counterparty })} />
                      {customer && draft.counterparty !== customer ? (
                        <button type="button" className={linkClass + ' mt-1'} onClick={() => patch({ counterparty: customer })}>
                          和客户自己结
                        </button>
                      ) : null}
                    </Slot>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <ChargeScopeInput label="费用 *" path="chargeScope" problems={problems} value={draft.chargeScope} locked={busy} onChange={(chargeScope) => patch({ chargeScope })} />
                    <Slot label="币种" must issue={issue('currency')} as="div">
                      <EnabledCurrencyPicker value={draft.currency} disabled={busy} ariaLabel="接单依据结算币种" onChange={(currency) => patch({ currency })} />
                    </Slot>
                  </div>
                  <Hint>这几格和结算政策上写的一样，接单时才找得到。</Hint>
                </div>
              ) : null}
            </section>
          ) : null}

          {lends ? (
            <section className="space-y-2" aria-label="用哪一级额度">
              <h3 className="type-value font-medium text-idpxyz-text">用哪一级额度</h3>
              {levels.length ? (
                <ul className="rounded-lg border border-idpxyz-border" data-wrong={!levelByHand && issue('creditLevel') ? '' : undefined}>
                  {levels.map((l) => (
                    <li key={l.key} className="sw-list-item !px-3 !py-1.5">
                      <label className="flex items-center gap-2 type-value text-idpxyz-text">
                        <input
                          type="radio"
                          name="basis-credit"
                          checked={!levelByHand && level?.key === l.key}
                          onChange={() => {
                            setWritten((w) => ({ ...w, credit: false }));
                            patch({ creditLevel: l.level, creditChargeType: l.chargeType });
                          }}
                        />
                        {l.level} · {l.chargeType}
                      </label>
                    </li>
                  ))}
                  <li className="sw-list-item !px-3 !py-1.5">
                    <label className="flex items-center gap-2 type-value text-idpxyz-text">
                      <input type="radio" name="basis-credit" checked={levelByHand} onChange={() => setWritten((w) => ({ ...w, credit: true }))} />
                      都不是，自己写
                    </label>
                  </li>
                </ul>
              ) : unread.credit ? (
                <Unread what="信用政策" onRetry={unread.credit} />
              ) : (
                <p className="type-body text-idpxyz-text">这家公司在这个范围里还没有信用政策，先照要写的填上，以后政策照它发布。</p>
              )}
              {!levelByHand && issue('creditLevel') ? <Wrong>选一级</Wrong> : null}
              {levelByHand ? (
                <div className="grid grid-cols-2 gap-3">
                  <SuggestedInput label="额度等级 *" path="creditLevel" problems={problems} value={draft.creditLevel} locked={busy} onChange={(creditLevel) => patch({ creditLevel })} options={[]} hint="和信用政策上写的一样。" />
                  <SuggestedInput label="管哪类费用 *" path="creditChargeType" problems={problems} value={draft.creditChargeType} locked={busy} onChange={(creditChargeType) => patch({ creditChargeType })} options={[]} hint="和信用政策上写的一样。" />
                </div>
              ) : null}
            </section>
          ) : null}

          {amending ? (
            <Slot label="新的一版从什么时候起用" must as="div" issue={issue('startsAt')}>
              <Choice
                label="新的一版从什么时候起用"
                value={draft.starts}
                options={[
                  { value: 'now', label: '从现在起' },
                  { value: 'at', label: '指定时间' },
                ]}
                locked={busy}
                onChange={(starts) => patch({ starts, startsAt: starts === 'at' && !draft.startsAt ? wallTimeOf(new Date(), zone) : draft.startsAt })}
              />
              {draft.starts === 'at' ? (
                <input type="datetime-local" step={1} aria-label="起用时间" className={inputClass + ' mt-2 font-mono'} data-wrong={issue('startsAt') ? '' : undefined} value={draft.startsAt} onChange={(e) => patch({ startsAt: e.target.value })} />
              ) : null}
              <Hint>
                {draft.starts === 'at' ? '填以后的时间，到时自动换；填以前的，用来更正登错的。' : ''}已经接下的委托不变；还没接下的，看它是起用前还是起用后提交的。
              </Hint>
            </Slot>
          ) : null}
        </fieldset>
        <Footer>
          {alarm ? (
            <span role="alert" className="min-w-0 flex-1 type-body text-idpxyz-danger">
              {alarm}
            </span>
          ) : null}
          <Button type="button" variant="outline" className={outline} onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="default" className={primaryActionClass + ' type-body'} disabled={busy}>
            {busy ? '正在保存…' : amending ? `保存为${resolutionKeyVersionLabel(draft.baseVersion + 1)}` : '保存'}
          </Button>
        </Footer>
      </form>
    </Sheet>
  );
}
