import { useMemo, useRef, useState, type FormEvent } from 'react';
import { Send } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { currentDisplayTimeZone } from '../moment';
import { DayPair } from '../party/DayPair';
import { liveOf, type Book } from '../party/party-network';
import { inputClass, linkClass, Sheet } from '../party/party-workspace-parts';
import { SearchableSelect } from '../party/PublicationFormFields';
import { Hint, Slot } from '../party/PublicationRun';
import { registrationGroup } from '../party/unsaved-guard';
import { useSheetForm } from '../party/WorkspaceFrame';
import { listQuotationSends, sendQuotation } from './quotation-api';
import { quotationHash } from './quotation-address';
import { quotationReadingLabels, quotationValidityText } from './quotation-reading';
import { Known } from '../shipment-request/sheet-parts';
import { alreadySent, lastOfDays, quotationSendIssues, quotationSendOutcomeLabels, quotationSendPayload, routesOf, type QuotationSendDraft } from './quotation-send';
import { canQuote, type QuotableCard, type QuoteCustomer } from './quote-book';
import { todayIn } from './rate-lines';
import { writeIssue } from './RateForm';

const spans = [7, 15, 30];

/** 这家客户只和我们一家公司合作的，就由那一家报；我们只有一家公司时也一样。说不准的留给人选。 */
export function quotingCompany(book: Book | null, customer: string): string {
  if (!book) return '';
  const open = book.companies.filter((c) => !c.closed && c.entityIds.length);
  const partners = new Set(liveOf(book, customer).map((r) => r.companyId));
  const own = open.filter((c) => partners.has(c.id));
  const only = own.length === 1 ? own[0] : open.length === 1 ? open[0] : undefined;
  return only?.entityIds.length === 1 ? only.entityIds[0] : '';
}

/** 把一张售价卡报给一家客户。报出去的就记下了，不能改；填错了作废再报一条。 */
export function QuoteForm({
  initial: asked,
  book,
  customers,
  cards,
  scopeName,
  onDirty,
  onClose,
  onDone,
}: {
  initial: QuotationSendDraft;
  book: Book | null;
  customers: readonly QuoteCustomer[];
  cards: readonly QuotableCard[];
  scopeName: (scope: string) => string;
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  onDone: (quotationId: string) => void;
}) {
  const { addToast } = useToast();
  const sentBefore = useMemo(() => customers.flatMap(({ quotes }) => quotes.map(({ item }) => item)), [customers]);
  const routeFor = (key: string) => routesOf(sentBefore, cards.find((c) => c.key === key)?.planId ?? '');
  const [initial] = useState(() => (asked.route || !asked.card ? asked : { ...asked, route: routeFor(asked.card).latest }));
  const [draft, setDraft] = useState(initial);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [alarm, setAlarm] = useState('');
  /** 公司是人自己选的：换客户时留着。 */
  const chosen = useRef(false);
  /** 线路是人自己写的：换价卡时留着。 */
  const routed = useRef(asked.route !== '');
  /** 上一次送出去没等到答复，送之前册上已经有的那几条。 */
  const unsure = useRef<ReadonlySet<string> | null>(null);
  const { form, live, point, finish } = useSheetForm(registrationGroup('quotation-send'), { unsaved: JSON.stringify(draft) !== JSON.stringify(initial), running: busy, onDirty });
  const patch = (change: Partial<QuotationSendDraft>) => {
    setAlarm('');
    setDraft((now) => ({ ...now, ...change }));
  };
  const today = todayIn();
  const issues = quotationSendIssues(draft, today);
  const shown = tried ? issues : {};
  const customer = customers.find((c) => c.id === draft.customer);
  const card = cards.find((c) => c.key === draft.card);
  const waiting = customer?.quotes.filter((l) => l.item.planId === card?.planId && ['PENDING', 'NOT_YET_VALID'].includes(l.item.reading)) ?? [];
  const buyers = useMemo(() => customers.filter(canQuote).map((c) => ({ value: c.id, label: c.name })), [customers]);
  const companies = useMemo(() => book?.companies.filter((c) => !c.closed).flatMap((c) => c.entityIds.map((id) => ({ value: id, label: c.name }))) ?? [], [book]);
  const pickCustomer = (id: string) => patch({ customer: id, ...(chosen.current ? {} : { legalEntity: quotingCompany(book, id) }) });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setTried(true);
    if (Object.keys(issues).length || !card) return point();
    const payload = quotationSendPayload(draft, card, currentDisplayTimeZone());
    const known = new Set(customer?.quotes.map((l) => l.item.quotationId));
    const done = (id: string) => {
      addToast({ type: 'success', title: `报给${customer?.name ?? draft.customer}了`, message: '系统不会替你发给客户，打开报价单发过去' });
      finish();
      onDone(id);
    };
    setBusy(true);
    if (unsure.current) {
      const listed = await listQuotationSends({ pageSize: 200, filters: { counterpartyPartyId: [draft.customer], planId: [card.planId] } });
      if (!live.current) return;
      if (listed.kind !== 'outcome') {
        setBusy(false);
        return setAlarm('上一次发没发成还没查到，先不重发。检查网络后再试一次。');
      }
      const sent = alreadySent(payload, listed.body.items, unsure.current);
      if (sent) return done(sent.quotationId);
      unsure.current = null;
    }
    const answer = await sendQuotation(payload);
    if (!live.current) return;
    setBusy(false);
    if (answer.kind === 'transport' || answer.kind === 'noAnswer') {
      unsure.current = known;
      return setAlarm('没有等到答复，发没发成还不确定。再按一次会先查一遍，不会重复发。');
    }
    const issue = writeIssue(answer, ['SENT', 'ALREADY_RECORDED'], quotationSendOutcomeLabels, '发出');
    if (issue || answer.kind !== 'outcome' || !answer.body.quotationId) {
      // 放不进报价单的，服务端说得出是哪一处。
      const where = answer.kind === 'outcome' && answer.body.outcome === 'NOT_REPRESENTABLE' ? (answer.body.conclusion ?? '') : '';
      return setAlarm(issue + where || '没有发出，刷新以后再试。');
    }
    done(answer.body.quotationId);
  };
  return (
    <>
      <Sheet icon={Send} title="给客户报价" intro="报出去就记下了，不能改；填错了作废再报一条" onClose={onClose}>
        <form ref={form} id="quote-form" className="space-y-5 pb-5" noValidate onSubmit={(e) => void submit(e)}>
          <fieldset disabled={busy} className="m-0 min-w-0 space-y-5 border-0 p-0">
            <Slot label="报给哪家客户" must as="div" issue={shown.customer}>
              <span className="block" data-wrong={shown.customer ? '' : undefined}>
                <SearchableSelect ariaLabel="报给哪家客户" options={buyers} value={draft.customer} unknownLabel={customer?.name} onChange={pickCustomer} disabled={busy} />
              </span>
              {!draft.customer ? (
                <Hint>
                  只列已经建好客户关系的。还没有的，先
                  <a className={linkClass} href="#/business-parties">
                    去往来单位登记
                  </a>
                </Hint>
              ) : null}
            </Slot>
            <Slot label="报哪张价" must issue={shown.card}>
              <select className={inputClass} value={draft.card} data-wrong={shown.card ? '' : undefined} onChange={(e) => patch({ card: e.target.value, ...(routed.current ? {} : { route: routeFor(e.target.value).latest }) })}>
                <option value="">未选</option>
                {cards.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.planId} {c.planVersion} · {scopeName(c.scope)}
                    {c.note ? `（${c.note}）` : ''}
                  </option>
                ))}
              </select>
              {card?.note ? <Hint>{card.lane === 'APPROVED_DRAFT' ? '批过了，还没发布：可以先报，客户接受以后再发布' : `这版价格 ${card.note}`}</Hint> : null}
              {card?.rivals.length ? (
                <span role="status" className="mt-1 block type-body text-[color:var(--ds-status-warning-fg)]">
                  同一个业务范围里还有 {card.rivals.join('、')}，两张都在用时一张也选不出来。专给这家客户的价，先单开一个业务范围录价，再来报。
                </span>
              ) : null}
            </Slot>
            {waiting.length ? (
              <div role="status" className="rounded-lg border border-[color:var(--ds-status-warning-border)] px-3 py-2 type-body text-idpxyz-text">
                这张价已经报过，客户还没答复。再报一条，旧的仍然有效；不用了的先作废：
                <ul className="mt-1">
                  {waiting.map(({ item }) => (
                    <li key={item.quotationId}>
                      <a className={linkClass} href={quotationHash(item.quotationId)}>
                        {item.planVersion}，{quotationValidityText(item.validFrom, item.validUntil)}，{quotationReadingLabels[item.reading] ?? item.reading}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <Slot label="由哪家公司报价" must issue={shown.legalEntity}>
              <select
                className={inputClass}
                value={draft.legalEntity}
                data-wrong={shown.legalEntity ? '' : undefined}
                onChange={(e) => {
                  chosen.current = true;
                  patch({ legalEntity: e.target.value });
                }}
              >
                <option value="">未选</option>
                {companies.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </Slot>
            <div>
              <DayPair from={draft.from} to={draft.to} issues={{ from: shown.from, to: shown.to }} hints={{ to: '客户要在这天以前答复' }} onFrom={(from) => patch({ from })} onTo={(to) => patch({ to })} />
              <span role="group" aria-label="有效几天" className="bp-seg mt-2 w-fit type-body">
                {spans.map((days) => {
                  const to = draft.from && lastOfDays(draft.from, days);
                  return (
                    <button key={days} type="button" aria-pressed={!!to && draft.to === to} disabled={!draft.from} onClick={() => patch({ to })}>
                      {days} 天
                    </button>
                  );
                })}
              </span>
            </div>
            <Known
              label="线路"
              must={false}
              value={draft.route}
              known={routesOf(sentBefore, '').known}
              placeholder="如 深圳 → 洛杉矶"
              hint="印在报价单上给客户看；空着就不印。业务范围名称是内部用的，不会印上去"
              onChange={(route) => {
                routed.current = true;
                patch({ route });
              }}
            />
            <Slot label="附加条款">
              <textarea rows={2} className={inputClass.replace('h-8 ', 'py-1.5 leading-5 ')} value={draft.terms} placeholder="如 含税；月结 30 天" onChange={(e) => patch({ terms: e.target.value })} />
              {draft.terms.trim().includes('\n') ? <Hint>换行会合成一行</Hint> : <Hint>印在报价单上，客户看得到</Hint>}
            </Slot>
          </fieldset>
        </form>
      </Sheet>
      <div className="shrink-0 space-y-2 border-t border-idpxyz-border px-5 py-3">
        {alarm ? (
          <p role="alert" className="type-body text-idpxyz-danger">
            {alarm}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button type="submit" form="quote-form" variant="default" size="sm" className={primaryActionClass} disabled={busy}>
            {busy ? '正在记…' : '报给客户'}
          </Button>
        </div>
      </div>
    </>
  );
}
