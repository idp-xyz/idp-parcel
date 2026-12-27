import { useMemo, useRef, useState } from 'react';
import { MessageSquareWarning, Scale, ScanSearch } from 'lucide-react';
import { serverNow } from '../../query/server-clock';
import { wrongIn } from '../claims/claim-issues';
import { goodsNames } from '../exceptions/exception-words';
import { Do, Small } from '../exceptions/parts';
import { FormFrame } from '../network/network-fields';
import type { TransportNames } from '../operations/use-transport-names';
import { supplierBillAuditDecision, supplierBillDisputeDecision } from '../operator-grants';
import { inputClass } from '../party/party-workspace-parts';
import { Slot, Wrong } from '../party/PublicationRun';
import { currencyMinorScale } from '../refdata-names';
import { formatMoney } from '../settlement/money';
import { newAuditDecisionId, type RangedAuditPayload } from '../settlement/supplier-bill-audit';
import { ReadAgain, useOnce } from '../shipment-request/label-fields';
import { card, Loading, Reading, useTouched } from '../shipment-request/sheet-parts';
import { Note, Pick, Results, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { auditPayloads, choicesFor, itemsToAudit, itemsToResolve, judgeOf, needsWhy, noParts, partsOf, plain, powersOn, splitIssue, whyNot, type AuditChoice, type AuditItem, type AuditParts, type TypedParts } from './supplier-bills-audit';
import type { Hands } from './supplier-bills-acts';
import { loadBill, type BillInHand } from './supplier-bills-books';
import { auditJob, auditSummary } from './supplier-bills-run';
import { billName, supplierName } from './SupplierBillsTables';
import { costChange, lineDiff, lineMatched, lineName } from './supplier-bills-words';

// 审一张供应商账单、再审争着的几段、先把不认的挂起来。对上的一次通过；对不上的逐行给几种现成的办法，金额替人算好。

export type AuditMode = 'audit' | 'resolve' | 'dispute';
const approving = { icon: ScanSearch, title: '再批', intro: '只列超过升级金额的行，付了就形成应付，定了不能改', none: '这张账单各行都定过了。' };
const looks = {
  audit: { icon: ScanSearch, title: '审核账单', intro: '通过的形成应付，定了不能改', none: '这张账单各行都定过了。' },
  resolve: { icon: Scale, title: '再审争议', intro: '和供应商核实完了，定争着的钱付还是不付', none: '这张账单上没有争着的了。' },
  dispute: { icon: MessageSquareWarning, title: '挂争议', intro: '不认的先挂起来不付，等和供应商核实', none: '这张账单各行都定过了。' },
} as const;
type AuditProps = SheetForm & { bill: string; mode: AuditMode; hands: Hands; names: TransportNames };

export function AuditForm({ bill, ...props }: AuditProps) {
  const { body, gone, failed, retry } = useOnce(() => loadBill(bill));
  const { icon, title } = looks[props.mode];
  return body ? (
    <AuditBody {...props} inHand={body} />
  ) : (
    <Loading icon={icon} title={title} onClose={props.onClose}>
      {failed ? <ReadAgain what="这张账单" retry={retry} /> : gone ? <p className="type-body text-idpxyz-text">没有这张账单。</p> : <Reading />}
    </Loading>
  );
}

/** 一次先摆这么多行。 */
const rowsAtOnce = 30;
interface Draft {
  /** 对上的那几行里单独拎出来定的。 */
  apart: ReadonlySet<string>;
  /** 对上的那几行一次通过。 */
  together: boolean;
  choices: Readonly<Record<string, AuditChoice>>;
  parts: Readonly<Record<string, TypedParts>>;
  whys: Readonly<Record<string, string>>;
}
function AuditBody({ inHand: { bill, sheet: { escalationCeiling }, lines }, mode, hands, names, ...sheet }: Omit<AuditProps, 'bill'> & { inHand: BillInHand }) {
  const { currency } = bill;
  // 登录的是谁打开以后才认出来：能定什么跟着变，要审的是哪几行按打开时的账单定下。
  const judge = mode !== 'dispute' && hands.may(supplierBillAuditDecision) ? judgeOf(bill, hands.me) : null;
  const { icon, title, intro, none } = mode === 'audit' && judge === 'approver' ? approving : looks[mode];
  const disputes = hands.may(supplierBillDisputeDecision);
  const powersFor = ({ line }: AuditItem) => powersOn(line, judge, disputes);
  const [every] = useState(() => (mode === 'resolve' ? itemsToResolve(lines) : itemsToAudit(lines)));
  // 再批的人只管超过升级金额的那几行，没超过的由审核人定，不摆出来。
  const items = judge === 'approver' ? every.filter(({ line }) => line.mustEscalate) : every;
  const { draft, touched, put } = useTouched<Draft>(() => ({ apart: new Set(), together: true, choices: {}, parts: {}, whys: {} }));
  const [word, setWord] = useState('');
  const [shownRows, setShownRows] = useState(rowsAtOnce);
  const [open, setOpen] = useState(false);
  const ids = useRef(new Map<string, string>());
  const sent = useRef<readonly RangedAuditPayload[]>([]);
  const write = useShipmentWrite({ unsaved: touched.current, unit: '段', domain: 'settlement', onDirty: sheet.onDirty, onDone: (said, results) => sheet.onDone(sent.current.length > 1 ? auditSummary(sent.current, currency) : said, results) });
  const firsts = useMemo(() => [...new Set(items.flatMap(({ line }) => line.cost?.parcels.slice(0, 1) ?? []))], [items]);
  const numberOf = useParcelNumbers(firsts);
  const nameOf = useMemo(() => goodsNames(firsts, numberOf), [firsts, numberOf]);
  const edit = (next: Partial<Draft>) => (write.edited(), put(next));
  const show = (minor: bigint) => formatMoney(minor.toString(), currency);

  const even = mode === 'audit' ? items.filter((item) => powersFor(item).pass && plain(item, currency) && !draft.apart.has(item.key)) : [];
  const grouped = new Set(even.map(({ key }) => key));
  // 对不上的在前，拎出来的跟在后面。
  const others = [...items.filter((item) => !grouped.has(item.key) && !plain(item, currency)), ...items.filter((item) => !grouped.has(item.key) && plain(item, currency))];
  const term = word.trim().toLowerCase();
  const matching = term ? others.filter(({ line }) => lineName(line, nameOf).toLowerCase().includes(term)) : others;
  const scale = currencyMinorScale(currency);
  const read = (item: AuditItem) => {
    const options = choicesFor(item, powersFor(item), currency);
    const typed = draft.choices[item.key];
    // 能定的跟着认出是谁而变：选过的那一样现在没有了，就当没选。
    const choice = options.some(({ value }) => value === typed) ? typed : undefined;
    const parts = choice ? partsOf(choice, item, draft.parts[item.key] ?? noParts, scale) : null;
    // 争议核实下来怎样只有人知道，不替人写。
    const why = draft.whys[item.key] ?? (item.dispute ? '' : whyNot(item, currency));
    return {
      options,
      choice,
      parts,
      why,
      wrongParts: choice === 'split' ? splitIssue(parts, item, currency) : undefined,
      wrongWhy: choice && needsWhy(item, parts) && !why.trim() ? (item.dispute ? '写核实下来是怎么回事' : '写为什么不付') : undefined,
    };
  };
  const reads = new Map(others.map((item) => [item.key, read(item)]));
  const decided = others.filter(({ key }) => reads.get(key)?.choice);
  const bad = decided.filter(({ key }) => reads.get(key)?.wrongParts || reads.get(key)?.wrongWhy);
  const passing = draft.together ? even : [];
  const issues = { some: decided.length || passing.length ? undefined : '一行都还没定', lines: bad.length ? '有几行没填好' : undefined };
  const idOf = (slot: string) => {
    if (!ids.current.has(slot)) ids.current.set(slot, newAuditDecisionId(serverNow(), crypto.randomUUID()));
    return ids.current.get(slot)!;
  };
  const target = { claim: bill.claim, version: bill.claimVersion };
  const send = () => {
    const jobs = wrongIn(issues)
      ? []
      : [
          ...passing.map((item) => ({ item, parts: { pass: item.open, dispute: 0n, reject: 0n } as AuditParts, why: '' })),
          ...decided.map((item) => ({ item, parts: reads.get(item.key)!.parts!, why: reads.get(item.key)!.why })),
        ].flatMap(({ item, parts, why }) => auditPayloads(target, item, parts, why, idOf).map((payload) => ({ payload, name: lineName(item.line, nameOf) })));
    sent.current = jobs.map(({ payload }) => payload);
    void write.write(wrongIn(issues), jobs.map(({ payload, name }) => auditJob(payload, name, currency, hands.nameOf)));
  };
  const totals = decided.reduce(
    (sum, { key }) => {
      const parts = reads.get(key)?.parts;
      return parts ? { pass: sum.pass + parts.pass, dispute: sum.dispute + parts.dispute, reject: sum.reject + parts.reject } : sum;
    },
    { pass: passing.reduce((sum, item) => sum + item.open, 0n), dispute: 0n, reject: 0n },
  );
  const summary = [totals.pass ? `付 ${show(totals.pass)}` : '', totals.dispute ? `争议 ${show(totals.dispute)}` : '', totals.reject ? `拒绝 ${show(totals.reject)}` : ''].filter(Boolean).join('，');
  const left = items.length - decided.length - passing.length;
  const visible = matching.filter(({ key }, index) => index < shownRows || (write.tried && bad.some((item) => item.key === key)));
  const may = !!judge || disputes;
  // 审核人定不了付的那几行，说清楚归谁。
  const above = judge === 'auditor' && escalationCeiling !== undefined ? `超过了升级金额 ${formatMoney(escalationCeiling, currency)}，要付得由${bill.escalationApprover ? ` ${hands.nameOf(bill.escalationApprover)} 再批` : '再批的人定，还没定是谁，到「结算参数 › 供应商」里定'}` : '';
  return (
    <FormFrame icon={icon} title={title} intro={`${billName(bill)}，${supplierName(bill.supplier, names)}；${intro}`} write={write} submit={!items.length || !may ? null : summary || '定下来'} onSubmit={send} onClose={sheet.onClose}>
      {!items.length ? <p className="type-body text-idpxyz-text">{every.length ? '没有超过升级金额的行要你定，剩下的由审核人定。' : none}</p> : null}
      {items.length && !may ? <Note>{mode === 'dispute' ? '你没有挂争议的授予。' : `这家供应商的账单只由登记的审核人定${bill.auditor ? `，现在登记的是 ${hands.nameOf(bill.auditor)}` : ''}${bill.escalationApprover ? `；超过升级金额的由 ${hands.nameOf(bill.escalationApprover)} 再批` : ''}。`}</Note> : null}
      {items.length && may ? (
        <>
          {even.length ? (
            <div className={card}>
              <label className="flex cursor-pointer items-start gap-2 type-body">
                <input type="checkbox" className="mt-1" checked={draft.together} onChange={() => edit({ together: !draft.together })} />
                <span className="min-w-0">
                  <span className="block text-idpxyz-text">{`对上的 ${even.length} 行，一次通过，付 ${show(even.reduce((sum, item) => sum + item.open, 0n))}`}</span>
                  <Small>金额和我们算的一样，所对的成本也没有变过</Small>
                </span>
              </label>
              <Do label={open ? '收起来' : '看是哪几行'} run={() => setOpen(!open)} />
              {open ? (
                <ul aria-label="对上的各行" className="max-h-80 space-y-2 overflow-y-auto pr-1">
                  {even.map((item) => (
                    <li key={item.key} className="flex items-start justify-between gap-3 type-body">
                      <span className="min-w-0 break-words text-idpxyz-text">{lineName(item.line, nameOf)}</span>
                      <span className="flex shrink-0 items-center gap-3">
                        <span className="font-mono text-idpxyz-textBright">{show(item.open)}</span>
                        <Do label="单独定" run={() => edit({ apart: new Set([...draft.apart, item.key]) })} />
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {others.length > rowsAtOnce ? <input className={inputClass} aria-label="在各行里找" placeholder="在各行里找：运单号、费用名称" value={word} onChange={(event) => (setWord(event.target.value), setShownRows(rowsAtOnce))} /> : null}
          {visible.map((item) => (
            <Item
              key={item.key}
              item={item}
              currency={currency}
              name={lineName(item.line, nameOf)}
              {...reads.get(item.key)!}
              typed={draft.parts[item.key] ?? noParts}
              tried={write.tried}
              split={disputes && !item.dispute}
              above={item.line.mustEscalate ? above : ''}
              onChoice={(choice) => edit({ choices: { ...draft.choices, [item.key]: choice } })}
              onParts={(parts) => edit({ parts: { ...draft.parts, [item.key]: parts } })}
              onWhy={(why) => edit({ whys: { ...draft.whys, [item.key]: why } })}
              onClear={() => edit({ choices: Object.fromEntries(Object.entries(draft.choices).filter(([key]) => key !== item.key)) })}
            />
          ))}
          {matching.length > visible.length ? <Do label={`还有 ${matching.length - visible.length} 行`} run={() => setShownRows((now) => now + 100)} /> : null}
          {term && !matching.length ? <p className="type-body text-idpxyz-breadcrumb">没有找到，换个号试试。</p> : null}
          <p className="type-body text-idpxyz-textBright" data-wrong={write.tried && issues.some ? '' : undefined}>
            {summary ? `这次定 ${decided.length + passing.length} 行：${summary}${left ? `；还有 ${left} 行没定，以后再来` : ''}` : `还有 ${left} 行没定`}
          </p>
          {write.tried && issues.some ? <Wrong>{issues.some}</Wrong> : null}
          <Results results={write.results.filter(({ done }) => !done).length ? write.results.filter(({ done }) => !done) : []} />
        </>
      ) : null}
    </FormFrame>
  );
}

const partWords = [
  { key: 'pass', label: '付' },
  { key: 'dispute', label: '争议' },
  { key: 'reject', label: '拒绝' },
] as const;
interface ItemProps {
  item: AuditItem;
  currency: string;
  name: string;
  options: ReturnType<typeof choicesFor>;
  choice: AuditChoice | undefined;
  parts: AuditParts | null;
  typed: TypedParts;
  why: string;
  wrongParts?: string;
  wrongWhy?: string;
  tried: boolean;
  /** 分的时候给不给「争议」一格：再审的、没有争议授予的没有。 */
  split: boolean;
  /** 这一行付不付不归登录的人定时，归谁。 */
  above: string;
  onChoice: (choice: AuditChoice) => void;
  onParts: (parts: TypedParts) => void;
  onWhy: (why: string) => void;
  onClear: () => void;
}
function Item({ item, currency, name, options, choice, parts, typed, why, wrongParts, wrongWhy, tried, split, above, onChoice, onParts, onWhy, onClear }: ItemProps) {
  const { line, dispute, open } = item;
  const show = (minor: bigint) => formatMoney(minor.toString(), currency);
  const change = costChange(line, currency);
  const claimed = BigInt(line.claimedAmount);
  const facts = [
    lineMatched(line) ? '' : lineDiff(line, currency),
    // 没有对应成本的一行，名称里就是账单上写的那一句，不再说一遍。
    line.cost && line.basis && line.classification === 'DUPLICATE_BILLING' ? line.basis : '',
    change,
    above,
    dispute ? `争着的 ${show(open)}${dispute.basis && dispute.basis !== whyNot(item, currency) ? `，当时说：${dispute.basis}` : ''}` : open < claimed ? `其中 ${show(claimed - open)} 定过了，还剩 ${show(open)}` : '',
  ].filter(Boolean);
  return (
    <section aria-label={name} className={card}>
      <p className="flex items-start justify-between gap-3 type-body">
        <span className="min-w-0 break-words text-idpxyz-textBright">{name}</span>
        <span className="shrink-0 whitespace-nowrap font-mono text-idpxyz-textBright">{formatMoney(line.claimedAmount, currency)}</span>
      </p>
      {facts.length ? <p className="break-words type-body text-idpxyz-text">{`${facts.join('；')}。`}</p> : null}
      <Pick label="怎么定" options={options} chosen={choice ? [choice] : []} onChange={([next]) => onChoice(next as AuditChoice)} />
      {choice ? <Do label="这一行先不定" run={onClear} /> : null}
      {choice === 'split' ? (
        <Slot label={`怎么分（${currency}）`} must as="div" issue={tried ? wrongParts : undefined}>
          <span className="flex gap-2" data-wrong={tried && wrongParts ? '' : undefined}>
            {partWords
              .filter(({ key }) => key !== 'dispute' || split)
              .map(({ key, label }) => (
                <label key={key} className="min-w-0 flex-1 type-body text-idpxyz-text">
                  {label}
                  <input className={inputClass + ' font-mono'} inputMode="decimal" aria-label={`${name}：${label}多少`} value={typed[key]} onChange={(event) => onParts({ ...typed, [key]: event.target.value })} />
                </label>
              ))}
          </span>
        </Slot>
      ) : null}
      {choice && needsWhy(item, parts) ? (
        <Slot label={dispute ? '核实下来是怎么回事' : '为什么'} must issue={tried ? wrongWhy : undefined}>
          <textarea rows={2} className={inputClass.replace('h-8 ', 'py-1.5 leading-5 ')} value={why} data-wrong={tried && wrongWhy ? '' : undefined} onChange={(event) => onWhy(event.target.value)} />
        </Slot>
      ) : null}
    </section>
  );
}
