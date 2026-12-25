import { useRef, useState } from 'react';
import { Ban, MessageSquareWarning, ReceiptText, Scale } from 'lucide-react';
import { InstantInput } from '../../components/guided-form/InstantInput';
import { instantNowText } from '../../components/guided-form/instant-input';
import { serverNow } from '../../query/server-clock';
import { labelFor } from '../../vocabulary/status';
import { amountIssue } from '../charges/charges-words';
import { AmountSlot } from '../claims/claim-fields';
import { wrongIn } from '../claims/claim-issues';
import { majorInputOf, minorFromInput } from '../claims/entered-loss';
import { goodsNames } from '../exceptions/exception-words';
import { Small } from '../exceptions/parts';
import { currentDisplayTimeZone, formatInstant, wallTimeOf } from '../moment';
import { FormFrame } from '../network/network-fields';
import type { TransportNames } from '../operations/use-transport-names';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { Hint, Slot } from '../party/PublicationRun';
import { fundsHash } from '../settlement/funds-address';
import { formatMoney } from '../settlement/money';
import { feeItemLabel } from '../settlement/ops-refs';
import { ReadAgain, useOnce } from '../shipment-request/label-fields';
import { Loading, Reading, useTouched } from '../shipment-request/sheet-parts';
import { Note, Pick, Results, useShipmentWrite, Words, type SheetForm } from '../shipment-request/shipment-fields';
import { parcelNoOf } from '../shipment-request/ref-no';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { loadStatementWhole, loadUnbilled, loadUnbilledCompensations, type StatementInHand, type UnbilledInHand } from './statements-books';
import { disputeId, disputeJobs, issueJob, openedAtIssue, resolutionJobs, voidJob, wordsIssue } from './statements-run';
import { customerOf } from './StatementsTables';
import { disputeName, lotText, moneyNote, openDisputesOf, periodText, plusMinus, previewOf, resolutions, splitByDay, type Resolution } from './statements-words';

// 对账单页的四张表单：出单、作废、登记客户的争议、处理争议。

export type StatementFormProps = SheetForm & { names: TransportNames };
const useJobs = (sheet: SheetForm, unsaved: boolean, unit: string) => useShipmentWrite({ unsaved, unit, domain: 'settlement', onDirty: sheet.onDirty, onDone: sheet.onDone });
const Plain = ({ children }: { children: string }) => <p className="type-body text-idpxyz-text">{children}</p>;

// ── 出单 ──

export function IssueForm({ account, ...sheet }: StatementFormProps & { account: string }) {
  const { body, gone, failed, retry } = useOnce(() => loadUnbilled(account));
  return body ? (
    <IssueBody {...sheet} inHand={body} />
  ) : (
    <Loading icon={ReceiptText} title="出对账单" onClose={sheet.onClose}>
      {failed ? <ReadAgain what="这一户没出账的钱" retry={retry} /> : gone ? <Plain>这一户没有要出的钱了，可能刚出过一张。</Plain> : <Reading />}
    </Loading>
  );
}
const today = () => wallTimeOf(serverNow(), currentDisplayTimeZone()).slice(0, 10);
function IssueBody({ inHand: { account, charges, more }, ...sheet }: StatementFormProps & { inHand: UnbilledInHand }) {
  const { currency } = account;
  const { draft, touched, put } = useTouched(() => ({ day: today(), dropped: new Set<string>() as ReadonlySet<string> }));
  const periods = useRef(new Map<string, string>());
  const write = useJobs(sheet, touched.current, '张');
  const parcels = charges.map(({ parcels: held = [] }) => held);
  const firsts = [...new Set(parcels.flatMap((held) => held.slice(0, 1)))];
  const numberOf = useParcelNumbers(firsts);
  const nameOf = goodsNames(firsts, numberOf);
  const compensations = useOnce(() => loadUnbilledCompensations(account)).body ?? [];
  const { within, later } = splitByDay(charges, draft.day || today());
  const chosen = within.filter(({ charge }) => !draft.dropped.has(charge));
  const preview = previewOf(account, charges, new Set(chosen.map(({ charge }) => charge)));
  const show = (minor: bigint) => formatMoney(minor.toString(), currency);
  const nothing = !chosen.length && !preview.adjustmentCount && !account.compensationCount;
  const future = draft.day > today();
  const issues = { day: draft.day ? undefined : '选截到哪天', charges: nothing ? '至少勾一笔' : undefined };
  const shown = write.tried ? issues : ({} as Partial<typeof issues>);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const send = () => void write.write(wrongIn(issues), [issueJob({ account: account.account, currency, day: draft.day, charges: chosen.map(({ charge }) => charge), chargesMinor: preview.charges, seen: more ? undefined : { account, total: preview.total } }, periods.current)]);
  return (
    <FormFrame icon={ReceiptText} title="出对账单" intro={`${customerOf(account, sheet.names)}，${account.account}`} write={{ ...write, doing: '正在出单…' }} submit={more ? '出单' : `出单 ${show(preview.total)}`} onSubmit={send} onClose={sheet.onClose}>
      <Slot label="截到哪天" must issue={shown.day}>
        <input type="date" max="9999-12-30" className={inputClass} value={draft.day} data-wrong={shown.day ? '' : undefined} onChange={(event) => edit({ day: event.target.value })} />
        <Hint>{later.length ? `归在这天以后的 ${later.length} 笔留给下一张` : '归在这天和以前的都能出'}</Hint>
      </Slot>
      {future ? <Note>截到的那天还没有到：以后再确认的费用，归在这几天的要另出一张。</Note> : null}
      {more ? <Note>{`这一户没出账的有 ${account.chargeCount} 笔，一张先带最早算出来的 ${charges.length} 笔；出好以后再出一张。`}</Note> : null}
      {within.length ? (
        <Pick
          label="带上哪几笔费用"
          many
          charges
          unit="笔"
          issue={shown.charges}
          chosen={chosen.map(({ charge }) => charge)}
          onChange={(next) => edit({ dropped: new Set(within.flatMap(({ charge }) => (next.includes(charge) ? [] : [charge]))) })}
          options={within.map(({ charge, parcels: held = [], feeItem, settlementAmount, attributionDate }) => ({
            value: charge,
            first: `${lotText(held, nameOf)}，${feeItemLabel(feeItem)}`,
            second: `${formatMoney(settlementAmount, currency)} · ${attributionDate ? `归在 ${attributionDate}` : '还没定归哪天，出单时当场定'}`,
            numbers: held.flatMap((parcel) => [parcelNoOf(parcel), numberOf(parcel).documentNumber ?? '']).filter(Boolean),
          }))}
        />
      ) : (
        <Plain>{more ? '先带的这些里没有归在这天以前的，只出调整和赔付。' : '这一天以前没有要出的费用，只出调整和赔付。'}</Plain>
      )}
      {more ? (
        account.adjustmentCount || account.compensationCount ? (
          <Plain>还没上单的赔付、这些费用和以前各单上的调整一起带上，多少以出好的单为准。</Plain>
        ) : null
      ) : preview.adjustmentCount || account.compensationCount ? (
        <div className="space-y-1.5 type-body text-idpxyz-text">
          <p>还没上单的调整和赔付一起带上：</p>
          <ul aria-label="一起带上的" className="space-y-1">
            {preview.adjustmentCount ? (
              <li className="flex justify-between gap-3">
                <span>{`调整 ${preview.adjustmentCount} 笔`}</span>
                <span className="font-mono">{plusMinus(preview.adjustments, currency)}</span>
              </li>
            ) : null}
            {account.compensationCount ? (
              <li className="flex justify-between gap-3">
                <span className="min-w-0">
                  {`赔付 ${account.compensationCount} 笔`}
                  {compensations.length ? <Small>{`${compensations.slice(0, 5).map(({ reference }) => reference).join('、')}${compensations.length > 5 ? ' 等' : ''}`}</Small> : null}
                </span>
                <span className="font-mono">{plusMinus(preview.compensations, currency)}</span>
              </li>
            ) : null}
          </ul>
        </div>
      ) : null}
      {more ? null : <p className="type-body text-idpxyz-textBright">{`单上合计 ${show(preview.total)}${preview.total < 0n ? '，是要退给客户的' : ''}`}</p>}
      <Hint>单子出了，金额就定了；出错的只能作废重出。系统不会替你发给客户。</Hint>
    </FormFrame>
  );
}

// ── 作废 ──

export function VoidForm({ statement, ...sheet }: StatementFormProps & { statement: string }) {
  const { body, gone, failed, retry } = useOnce(() => loadStatementWhole(statement));
  return body ? (
    <VoidBody {...sheet} inHand={body} />
  ) : (
    <Loading icon={Ban} title="作废对账单" onClose={sheet.onClose}>
      {failed ? <ReadAgain what="这张对账单" retry={retry} /> : gone ? <Plain>没有这张对账单，或者这个客户不在你能看到的范围里。</Plain> : <Reading />}
    </Loading>
  );
}
function VoidBody({ inHand: { statement }, ...sheet }: StatementFormProps & { inHand: StatementInHand }) {
  const { draft, touched, put } = useTouched(() => ({ basis: '' }));
  const write = useJobs(sheet, touched.current, '张');
  const issue = wordsIssue(draft.basis, '写为什么作废');
  const received = !!statement.receivedAmount && statement.receivedAmount !== '0';
  const open = openDisputesOf(statement).length;
  return (
    <FormFrame
      icon={Ban}
      title="作废对账单"
      intro="原来的单留着，上面的费用回到没出账，可以再出一张"
      write={{ ...write, doing: '正在作废…' }}
      submit={statement.voidedAt ? null : `作废 ${statement.statementNumber}`}
      onSubmit={() => void write.write(!!issue, [voidJob(statement.statementNumber, draft.basis)])}
      onClose={sheet.onClose}
    >
      <Plain>{`${customerOf(statement, sheet.names)}，${periodText(statement.period)}，${formatMoney(statement.totalAmount, statement.currency)}`}</Plain>
      {statement.voidedAt ? <Note>这张单已经作废过了。</Note> : null}
      {received ? (
        <Note>
          {`这张单上${moneyNote(statement) || '钱已经收齐'}。作废以后这些钱还挂在它上面，先到`}
          <a className={linkClass} href={fundsHash(statement.statementNumber)}>
            收付款核销
          </a>
          撤下来，再来作废。
        </Note>
      ) : null}
      {open ? <Note>{`还有 ${open} 项争议没处理完：作废以后照样要处理。`}</Note> : null}
      {statement.voidedAt ? null : <Words label="为什么作废" value={draft.basis} issue={write.tried ? issue : undefined} hint="作废以后撤不回来；这句话留在单子上" onChange={(basis) => (write.edited(), put({ basis }))} />}
    </FormFrame>
  );
}

// ── 登记争议 ──

export function DisputeForm({ statement, ...sheet }: StatementFormProps & { statement: string }) {
  const { body, gone, failed, retry } = useOnce(() => loadStatementWhole(statement));
  return body ? (
    <DisputeBody {...sheet} inHand={body} />
  ) : (
    <Loading icon={MessageSquareWarning} title="登记争议" onClose={sheet.onClose}>
      {failed ? <ReadAgain what="这张对账单" retry={retry} /> : gone ? <Plain>没有这张对账单，或者这个客户不在你能看到的范围里。</Plain> : <Reading />}
    </Loading>
  );
}
/** 单上的费用多过这么多，先搜再勾；摆出来的至多一屏。 */
const listAtOnce = 30;
function DisputeBody({ inHand: { statement, lines }, ...sheet }: StatementFormProps & { inHand: StatementInHand }) {
  const { currency } = statement;
  const charges = lines.lines ?? [];
  const { draft, touched, put } = useTouched(() => ({ chosen: charges.length === 1 ? [charges[0].charge] : ([] as string[]), amounts: {} as Readonly<Record<string, string>>, reason: '', openedAt: instantNowText(serverNow()) }));
  const [word, setWord] = useState('');
  const ids = useRef(new Map<string, string>());
  const write = useJobs(sheet, touched.current, '项');
  const firsts = [...new Set(charges.flatMap(({ parcels = [] }) => parcels.slice(0, 1)))];
  const numberOf = useParcelNumbers(firsts);
  const nameOf = goodsNames(firsts, numberOf);
  const named = charges.map((line) => ({ ...line, name: `${lotText(line.parcels ?? [], nameOf)}，${line.feeItem ? feeItemLabel(line.feeItem) : '费用'}` }));
  const term = word.trim().toLowerCase();
  const matched = term ? named.filter(({ name, parcels = [] }) => name.toLowerCase().includes(term) || parcels.some((parcel) => parcelNoOf(parcel).toLowerCase().includes(term))) : named;
  const picked = named.filter(({ charge }) => draft.chosen.includes(charge));
  const listed = [...picked, ...matched.filter(({ charge }) => !draft.chosen.includes(charge)).slice(0, listAtOnce)];
  const already = (charge: string) => statement.disputes.filter((each) => each.charge === charge);
  const amountOf = ({ charge, amount }: { charge: string; amount: string }) => draft.amounts[charge] ?? majorInputOf(amount, currency);
  const amountWrong = (line: { charge: string; amount: string }) => {
    const minor = minorFromInput(amountOf(line), currency);
    return minor === null || minor <= 0n ? amountIssue(currency) : minor > BigInt(line.amount) ? `不能超过这笔费用的 ${formatMoney(line.amount, currency)}` : undefined;
  };
  const issues = {
    charges: picked.length ? undefined : '勾客户不认的那几笔',
    reason: wordsIssue(draft.reason, '写客户怎么说的'),
    openedAt: openedAtIssue(draft.openedAt, statement, serverNow().getTime()),
    amounts: picked.some((line) => amountWrong(line)) ? '金额没填对' : undefined,
  };
  const shown = write.tried ? issues : ({} as Partial<typeof issues>);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const idFor = (charge: string) => {
    if (!ids.current.has(charge)) ids.current.set(charge, disputeId(serverNow(), crypto.randomUUID()));
    return ids.current.get(charge)!;
  };
  const send = () =>
    void write.write(
      wrongIn(issues),
      disputeJobs(picked.map((line) => ({ dispute: idFor(line.charge), statement: statement.statementNumber, charge: line.charge, disputedAmount: (minorFromInput(amountOf(line), currency) ?? 0n).toString(), reason: draft.reason.trim(), openedAt: draft.openedAt, name: line.name }))),
    );
  return (
    <FormFrame icon={MessageSquareWarning} title="登记争议" intro={`客户不认 ${statement.statementNumber} 上的哪几笔；单上的金额不改，等核实`} write={write} submit={picked.length > 1 ? `登记 ${picked.length} 项` : '登记争议'} onSubmit={send} onClose={sheet.onClose}>
      {charges.length > listAtOnce ? (
        <Slot label="先搜出来再勾">
          <input className={inputClass} placeholder="运单号、包裹号、费用名称" value={word} onChange={(event) => setWord(event.target.value)} />
          <Hint>{matched.length > listAtOnce ? `单上有 ${charges.length} 笔，对得上的 ${matched.length} 笔，先摆 ${listAtOnce} 笔` : `对得上的 ${matched.length} 笔`}</Hint>
        </Slot>
      ) : null}
      <Pick
        label="客户不认哪几笔"
        many
        charges
        unit="笔"
        issue={shown.charges}
        chosen={draft.chosen}
        onChange={(chosen) => edit({ chosen })}
        options={listed.map(({ charge, name, amount, attributionDate }) => {
          const before = already(charge);
          return { value: charge, first: name, second: [formatMoney(amount, currency), attributionDate ? `归在 ${attributionDate}` : '', before.length ? `提过 ${before.map((each) => `${disputeName(each)}${each.resolution ? `（${labelFor(each.resolution, 'dispute')}）` : '（没处理）'}`).join('、')}` : ''].filter(Boolean).join(' · ') };
        })}
      />
      {picked.map((line) => (
        <AmountSlot key={line.charge} label={picked.length > 1 ? `${line.name}：不认多少（${currency}）` : `不认多少（${currency}）`} value={amountOf(line)} issue={write.tried ? amountWrong(line) : undefined} onChange={(amount) => edit({ amounts: { ...draft.amounts, [line.charge]: amount } })} />
      ))}
      <Words label="客户怎么说的" value={draft.reason} issue={shown.reason} hint={picked.length > 1 ? '这几笔都记这一句；说法不一样的分开登' : undefined} onChange={(reason) => edit({ reason })} />
      <Slot label="客户几时提的" must as="div" issue={shown.openedAt}>
        <span role="group" aria-label="客户几时提的" className="block" data-wrong={shown.openedAt ? '' : undefined}>
          <InstantInput value={draft.openedAt} onChange={(openedAt) => edit({ openedAt })} reportIncomplete />
        </span>
      </Slot>
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 处理争议 ──

export function ResolveForm({ statement, dispute, ...sheet }: StatementFormProps & { statement: string; /** 点着哪一项的「处理」进来的；空着是没处理完的都摆出来。 */ dispute?: string }) {
  const { body, gone, failed, retry } = useOnce(() => loadStatementWhole(statement));
  return body ? (
    <ResolveBody {...sheet} inHand={body} dispute={dispute} />
  ) : (
    <Loading icon={Scale} title="处理争议" onClose={sheet.onClose}>
      {failed ? <ReadAgain what="这张对账单" retry={retry} /> : gone ? <Plain>没有这张对账单，或者这个客户不在你能看到的范围里。</Plain> : <Reading />}
    </Loading>
  );
}
function ResolveBody({ inHand: { statement, lines }, dispute, ...sheet }: StatementFormProps & { inHand: StatementInHand; dispute?: string }) {
  // 打开时定下是哪几项：办成了几项、还有没办成的时候，办成的那几项不从表单里消失。
  const [open] = useState(() => openDisputesOf(statement));
  const { draft, touched, put } = useTouched(() => ({ chosen: dispute ? [dispute] : open.length === 1 ? [open[0].dispute] : ([] as string[]), resolution: '' as Resolution | '', basis: '' }));
  const write = useJobs(sheet, touched.current, '项');
  const lineOf = new Map((lines.lines ?? []).map((line) => [line.charge, line]));
  const firsts = [...new Set(open.flatMap(({ charge }) => lineOf.get(charge)?.parcels?.slice(0, 1) ?? []))];
  const nameOf = goodsNames(firsts, useParcelNumbers(firsts));
  const nameFor = (charge: string) => {
    const line = lineOf.get(charge);
    return line ? `${lotText(line.parcels ?? [], nameOf)}，${line.feeItem ? feeItemLabel(line.feeItem) : '费用'} ${formatMoney(line.amount, statement.currency)}` : charge;
  };
  const issues = {
    chosen: draft.chosen.length ? undefined : '勾这次处理哪几项',
    resolution: draft.resolution ? undefined : '选核实下来怎么定',
    basis: wordsIssue(draft.basis, '写核实了什么'),
  };
  const shown = write.tried ? issues : ({} as Partial<typeof issues>);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const send = () => void write.write(wrongIn(issues), draft.resolution ? resolutionJobs(open.flatMap((each) => (draft.chosen.includes(each.dispute) ? [{ dispute: each.dispute, name: nameFor(each.charge) }] : [])), draft.resolution, draft.basis) : []);
  return (
    <FormFrame icon={Scale} title="处理争议" intro={`${statement.statementNumber}，${customerOf(statement, sheet.names)}`} write={write} submit={!open.length ? null : draft.chosen.length > 1 ? `处理 ${draft.chosen.length} 项` : '处理好了'} onSubmit={send} onClose={sheet.onClose}>
      {open.length ? (
        <>
          <Pick
            label="处理哪几项"
            many
            unit="项"
            issue={shown.chosen}
            chosen={draft.chosen}
            onChange={(chosen) => edit({ chosen })}
            options={open.map((each) => ({
              value: each.dispute,
              first: `${nameFor(each.charge)}，不认 ${formatMoney(each.disputedAmount, statement.currency)}`,
              second: [`理由：${each.reason}`, `${formatInstant(each.openedAt, { precision: 'minute' })} 提的`, each.resolutionRef ? `查到哪了：${each.resolutionRef}` : ''].filter(Boolean).join(' · '),
            }))}
          />
          <Pick label="核实下来怎么定" issue={shown.resolution} chosen={draft.resolution ? [draft.resolution] : []} options={resolutions} onChange={([resolution]) => edit({ resolution: resolution as Resolution })} />
          <Words label="核实了什么" value={draft.basis} issue={shown.basis} placeholder={draft.resolution === 'PENDING_REVIEW' ? '查到哪了，还差什么' : undefined} hint={draft.resolution === 'PENDING_REVIEW' ? undefined : '定了就不能再改；这句话留在单子上'} onChange={(basis) => edit({ basis })} />
          <Results results={write.results} />
        </>
      ) : (
        <Plain>这张单上没有要处理的争议了。</Plain>
      )}
    </FormFrame>
  );
}
