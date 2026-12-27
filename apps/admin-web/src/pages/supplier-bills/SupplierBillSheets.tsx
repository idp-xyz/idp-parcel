import { useState, type ReactNode } from 'react';
import { Banknote, Coins, Hourglass, ReceiptText } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useAnswer } from '../../query/answers';
import { chargesHash } from '../charges/charges-address';
import { Frame, Part } from '../customs/CustomsSheets';
import { actOf } from '../exceptions/exception-acts';
import { goodsNames, parcelNote } from '../exceptions/exception-words';
import { actionsOf, Do, Small, Waits } from '../exceptions/parts';
import { formatInstant } from '../moment';
import type { NumberOf } from '../operations/node-ops-parts';
import { GoodsList, GoodsName } from '../operations/SegmentSheet';
import { SheetWaiting } from '../operations/SheetWaiting';
import { Facts, Head, useWho } from '../operations/TransportSheets';
import type { TransportNames } from '../operations/use-transport-names';
import { linkClass } from '../party/party-workspace-parts';
import type { AuditedPayableRecord, SupplierBillLineDecisionRecord, SupplierBillLineRecord, SupplierBillReceptionRecord, SupplierCostRecord, UnbilledSupplierRecord } from '../settlement/api';
import { fundsHash } from '../settlement/funds-address';
import { formatMoney } from '../settlement/money';
import { feeItemLabel } from '../settlement/ops-refs';
import { technicalRows } from '../settlement/ops-ui';
import { payableNumberAbsenceNote } from '../settlement/supplier-bills';
import { isCarrierAdjustment } from '../settlement/supplier-cost-adjustments';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { billAlso, billTurn, manualAlso, payableTurn, waitingTurn, type BillAct, type Hands, type ManualAct, type PayableAct, type WaitingAct } from './supplier-bills-acts';
import { billKey, billsHash, supplierBillsPage } from './supplier-bills-address';
import { loadBill, loadCost, loadPayable, loadWaiting } from './supplier-bills-books';
import { billName, supplierName } from './SupplierBillsTables';
import { costChange, costNote, costPill, costReason, costWhere, lineDiff, lineMatched, linePill, payableName, payableNote, payablePill, progressNote, progressPill, verdictText, versionNote, waitingNote } from './supplier-bills-words';

// 供应商账单与应付页的四张右栏：一张账单各行对的是哪票货、和我们算的差多少、审成了什么，一笔应付付了没有，一家供应商还有哪些
// 成本没上账单，一笔人工登记的成本落在哪、在哪张账单上。

interface SheetProps {
  id: string;
  names: TransportNames;
  hands: Hands;
  onClose: () => void;
}
const billsOn = { page: supplierBillsPage, endpoint: 'GET /settlement-statements' } as const;
const costsOn = { page: supplierBillsPage, endpoint: 'GET /settlement-charges' } as const;
const minute = (at: string) => formatInstant(at, { precision: 'minute' });
const day = (at: string) => formatInstant(at, { precision: 'day' });
const Go = ({ href, mono, children }: { href: string; mono?: boolean; children: ReactNode }) => (
  <a className={`${linkClass}${mono ? ' break-all font-mono' : ''}`} href={href}>
    {children}
  </a>
);
const Mono = ({ children }: { children: ReactNode }) => <span className="break-all font-mono">{children}</span>;
const Amount = ({ children }: { children: string }) => <span className="shrink-0 whitespace-nowrap font-mono tabular-nums text-idpxyz-textBright">{children}</span>;

/** 长的先摆这么多行，再要再往下摆。 */
const rowsAtOnce = 20;
function Listed<Row>({ label, rows, unit, children }: { label: string; rows: readonly Row[]; unit: string; children: (row: Row) => ReactNode }) {
  const [shown, setShown] = useState(rowsAtOnce);
  return (
    <ul aria-label={label} className="space-y-3">
      {rows.slice(0, shown).map(children)}
      {rows.length > shown ? (
        <li>
          <Do label={`还有 ${rows.length - shown} ${unit}`} run={() => setShown((now) => now + 100)} />
        </li>
      ) : null}
    </ul>
  );
}
/** 一笔钱落在哪几件上：头一件写出来，几件的说一共几件。 */
const Where = ({ parcels, numberOf, none }: { parcels: readonly string[]; numberOf: NumberOf; none: ReactNode }) =>
  parcels.length ? (
    <>
      <GoodsName object={parcels[0]} numberOf={numberOf} />
      {parcels.length > 1 ? ` 等 ${parcels.length} 件` : ''}
    </>
  ) : (
    <span className="text-idpxyz-textBright">{none}</span>
  );
const costHash = ({ manual, version }: Pick<SupplierCostRecord, 'manual' | 'version'>) => (manual ? billsHash({ show: 'manual', open: version }) : chargesHash({ show: 'costs', open: version }));

// ── 账单 ──

/** 审下来的一段：定了什么、多少、谁几时定的、为什么、形成哪笔应付。 */
function Decision({ decision, currency, who }: { decision: SupplierBillLineDecisionRecord; currency: string; who: ReturnType<typeof useWho> }) {
  const { verdict, amount, basis, auditedAt, operationEvidence, payable, resolvesDispute } = decision;
  return (
    <li>
      {`${resolvesDispute ? '再审后' : ''}${verdictText(verdict)} ${formatMoney(amount, currency)}`}
      {payable ? (
        <>
          {'，应付 '}
          <Go href={billsHash({ show: 'payables', open: payable.payable })} mono>
            {payableName(payable)}
          </Go>
        </>
      ) : null}
      <Small>{[`${minute(auditedAt)}${operationEvidence ? ` ${who(operationEvidence)}` : ''} 定的`, basis].filter(Boolean).join('：')}</Small>
    </li>
  );
}
function Line({ line, currency, numberOf, who }: { line: SupplierBillLineRecord; currency: string; numberOf: NumberOf; who: ReturnType<typeof useWho> }) {
  const { cost, expectedVersion, basis } = line;
  const pill = linePill(line);
  const change = costChange(line, currency);
  const fee = feeItemLabel(line.feeItem);
  return (
    <li className="space-y-1">
      <span className="flex items-start justify-between gap-3">
        <span className="min-w-0">
          <Where parcels={cost?.parcels ?? []} numberOf={numberOf} none={cost ? (cost.scope ?? '不分到货上') : (basis ?? '没有对应的成本')} />
          <Small>
            {expectedVersion ? <Go href={costHash({ manual: cost?.manual ?? false, version: expectedVersion })}>{fee}</Go> : fee}
            {cost ? ` · ${day(cost.occurredAt)}` : ''}
          </Small>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <Amount>{formatMoney(line.claimedAmount, currency)}</Amount>
          <StatusPill label={pill.label} tone={pill.tone} />
        </span>
      </span>
      {lineMatched(line) ? null : <span className="block break-words">{[lineDiff(line, currency), cost && basis ? basis : ''].filter(Boolean).join('：')}</span>}
      {change ? <span className="block break-words text-[color:var(--ds-status-warning-fg)]">{change}</span> : null}
      {line.decisions.length ? (
        <ul className="space-y-1">
          {line.decisions.map((each) => (
            <Decision key={each.decision} decision={each} currency={currency} who={who} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function BillSheet({ id, names, hands, onAct, onClose }: SheetProps & { onAct: (act: BillAct, bill: SupplierBillReceptionRecord) => void }) {
  const { answer, retry } = useAnswer(['settlement', 'supplier-bill', id], () => loadBill(id));
  const found = answer?.kind === 'outcome' ? answer.body : null;
  const numberOf = useParcelNumbers((found?.lines ?? []).flatMap(({ cost }) => cost?.parcels.slice(0, 1) ?? []));
  const who = useWho();
  if (!found) return <SheetWaiting {...billsOn} icon={ReceiptText} id="账单" answer={answer} retry={retry} gone="没有这张账单。" onClose={onClose} />;
  const { bill, sheet, lines } = found;
  const { currency } = bill;
  const turn = billTurn(bill, hands);
  // 对不上的、争着的、成本后来变了的摆在前头：审的人先看这些。
  const odd = lines.filter((line) => !lineMatched(line) || line.openDisputeAmount !== '0' || costChange(line, currency));
  const even = lines.filter((line) => !odd.includes(line));
  const ours = lines.reduce((sum, { expectedAmount }) => sum + BigInt(expectedAmount ?? '0'), 0n);
  const money = (minor: string) => (minor === '0' ? '' : formatMoney(minor, currency));
  const show = (line: SupplierBillLineRecord) => <Line key={line.line} line={line} currency={currency} numberOf={numberOf} who={who} />;
  return (
    <Frame icon={ReceiptText} title={billName(bill)} intro={`${supplierName(bill.supplier, names)}，账期 ${bill.period}${versionNote(bill) ? `，${versionNote(bill)}` : ''}`} actions={actionsOf(turn, billAlso(bill, hands, actOf(turn)), (act) => onAct(act, bill))} onClose={onClose}>
      <Head pill={progressPill(bill)}>{progressNote(bill)}</Head>
      <Waits turn={turn} />
      {bill.replacedBy ? (
        <p>
          {'供应商改过重发了。'}
          <Go href={billsHash({ open: billKey({ claim: bill.claim, claimVersion: bill.replacedBy }) })}>{`看第 ${bill.replacedBy} 版`}</Go>
        </p>
      ) : null}
      {bill.supplementsClaim ? (
        <p>
          {'这一张是追加的，补收的是'}
          <Go href={billsHash({ open: bill.supplementsClaim })}>原来那一张</Go>
          {'。'}
        </p>
      ) : null}
      <Part title="合计">
        <Facts
          rows={[
            [`账单 ${lines.length} 行`, formatMoney(bill.totalClaimedAmount, currency)],
            ['按我们算的', formatMoney(ours.toString(), currency)],
            ['该付', money(bill.payableAmount)],
            ['争着', money(bill.openDisputeAmount)],
            ['拒绝', money(bill.rejectedAmount)],
            ['没审', money(bill.undecidedAmount)],
          ]}
        />
      </Part>
      {odd.length ? (
        <Part title={`要看的（${odd.length} 行）`}>
          <Listed label="要看的各行" rows={odd} unit="行">
            {show}
          </Listed>
        </Part>
      ) : null}
      {even.length ? (
        <Part title={`对上的（${even.length} 行）`}>
          <Listed label="对上的各行" rows={even} unit="行">
            {show}
          </Listed>
        </Part>
      ) : null}
      <Part title="这张账单">
        <Facts
          rows={[
            ['供应商', supplierName(bill.supplier, names)],
            ['开给', names.who(bill.legalEntity)],
            ['谁来审', bill.auditor ? hands.nameOf(bill.auditor) : ''],
            ['升级以后', bill.escalationApprover ? `一行超过 ${sheet.escalationCeiling === undefined ? '升级金额' : formatMoney(sheet.escalationCeiling, currency)} 的由 ${hands.nameOf(bill.escalationApprover)} 再批` : ''],
            ['几时收到的', minute(bill.receivedAt)],
            ['谁登的', bill.operationEvidence ? `${who(bill.operationEvidence)}，${minute(bill.recordedAt)}` : minute(bill.recordedAt)],
          ]}
        />
      </Part>
      <TechnicalDetails
        rows={technicalRows([
          { label: '账单标识', value: bill.claim },
          { label: '版本', value: bill.claimVersion },
          { label: '供应商编号', value: bill.supplier },
          { label: '公司主体编号', value: bill.legalEntity },
          { label: '补的是哪一份', value: bill.supplementsClaim },
          { label: '登记依据', value: sheet.operationEvidence },
          { label: '所对的成本', value: lines.length <= rowsAtOnce ? lines.flatMap(({ line, expectedVersion }) => (expectedVersion ? [`${line}：${expectedVersion}`] : [])).join('；') : '' },
        ])}
      />
    </Frame>
  );
}

// ── 应付 ──

export function PayableSheet({ id, names, hands, onAct, onClose }: SheetProps & { onAct: (act: PayableAct, payable: AuditedPayableRecord) => void }) {
  const { answer, retry } = useAnswer(['settlement', 'audited-payable', id], () => loadPayable(id));
  const row = answer?.kind === 'outcome' ? answer.body : null;
  const parcels = row?.parcels ?? [];
  const numberOf = useParcelNumbers(parcels);
  const who = useWho();
  if (!row) return <SheetWaiting {...billsOn} icon={Banknote} id="应付" answer={answer} retry={retry} gone="没有这笔应付。" onClose={onClose} />;
  const paid = !!row.paidAmount && row.paidAmount !== '0';
  const turn = payableTurn(row, hands);
  return (
    <Frame icon={Banknote} title={payableName(row)} intro={`${supplierName(row.supplier, names)}，账期 ${row.period}`} actions={actionsOf(turn, [], (act) => onAct(act, row))} onClose={onClose}>
      <Head pill={payablePill(row)}>{payableNote(row)}</Head>
      <Waits turn={turn} />
      <Part title="多少钱">
        <Facts
          rows={[
            ['该付', formatMoney(row.amount, row.currency)],
            ['付了', paid ? formatMoney(row.paidAmount, row.currency) : ''],
          ]}
        />
        {paid ? (
          <p>
            <Go href={fundsHash(payableName(row))}>看核了哪几笔钱</Go>
          </p>
        ) : null}
      </Part>
      <Part title="付的是什么">
        <Facts
          rows={[
            ['费用项目', row.feeItem ? feeItemLabel(row.feeItem) : ''],
            [
              '账单',
              <Go key="bill" href={billsHash({ open: row.claim })} mono>
                {row.supplierBillNumber ?? row.claim}
              </Go>,
            ],
          ]}
        />
        {parcels.length ? <GoodsList objects={parcels} numberOf={numberOf} note={parcelNote(numberOf)} /> : <p className="text-idpxyz-breadcrumb">不分到货上。</p>}
      </Part>
      <Part title="谁付给谁">
        <Facts
          rows={[
            ['供应商', supplierName(row.supplier, names)],
            ['我方公司', names.who(row.legalEntity)],
            ['应付账户', <Mono key="account">{row.account}</Mono>],
            ['审核', [row.operationEvidence ? who(row.operationEvidence) : '', minute(row.auditedAt), row.resolvesDispute ? '争议核实后付的' : ''].filter(Boolean).join('，')],
          ]}
        />
      </Part>
      <TechnicalDetails
        rows={technicalRows([
          { label: '应付标识', value: row.payable },
          { label: '没有应付单号', value: payableNumberAbsenceNote(row) },
          { label: '账单标识', value: row.claim },
          { label: '账单行号', value: row.line },
          { label: '所对的成本', value: row.expectedVersion },
          { label: '解除的争议', value: row.resolvesDispute },
        ])}
      />
    </Frame>
  );
}

// ── 等账单 ──

export function WaitingSheet({ id, names, hands, onAct, onClose }: SheetProps & { onAct: (act: WaitingAct, row: UnbilledSupplierRecord) => void }) {
  const { answer, retry } = useAnswer(['settlement', 'unbilled-supplier', id], () => loadWaiting(id));
  const found = answer?.kind === 'outcome' ? answer.body : null;
  const numberOf = useParcelNumbers((found?.costs ?? []).flatMap(({ parcels }) => parcels.slice(0, 1)));
  if (!found) return <SheetWaiting {...costsOn} icon={Hourglass} id="等账单的成本" answer={answer} retry={retry} gone="这一家没有等账单的成本了，可能刚登过账单。" onClose={onClose} />;
  const { row, costs, more } = found;
  const name = supplierName(row.supplier, names);
  const turn = waitingTurn(hands);
  return (
    <Frame icon={Hourglass} title={name} intro="该付给这家、还没收到账单的钱" actions={actionsOf(turn, [], (act) => onAct(act, row))} onClose={onClose}>
      <Waits turn={turn} />
      <Part title="合计">
        <Facts
          rows={[
            [`成本 ${row.costCount} 笔`, formatMoney(row.costAmount, row.currency)],
            ['人工登的', waitingNote(row) ? `${row.manualCount} 笔` : ''],
            ['最早的一笔', minute(row.earliestAt)],
            ['最近的一笔', minute(row.latestAt)],
          ]}
        />
        <p>
          <Go href={billsHash({ keyword: name })}>看这一家以前的账单</Go>
        </p>
      </Part>
      <Part title={`等账单的成本（${row.costCount} 笔）`}>
        <Listed label="等账单的成本" rows={costs} unit="笔">
          {(cost) => (
            <li key={cost.version} className="flex items-start justify-between gap-3">
              <span className="min-w-0">
                <Where parcels={cost.parcels} numberOf={numberOf} none={cost.declaration ? `报关批次 ${cost.declaration}` : '不分到货上'} />
                <Small>
                  <Go href={costHash(cost)}>{feeItemLabel(cost.feeItem)}</Go>
                  {` · ${day(cost.occurredAt)}${cost.manual ? ' · 人工登的' : ''}`}
                </Small>
              </span>
              <Amount>{formatMoney(cost.amount, cost.currency)}</Amount>
            </li>
          )}
        </Listed>
        {more ? <Small>{`只列了最早的 ${costs.length} 笔。`}</Small> : null}
      </Part>
    </Frame>
  );
}

// ── 人工登记的成本 ──

export function ManualSheet({ id, names, hands, onAct, onClose }: SheetProps & { onAct: (act: ManualAct, cost: SupplierCostRecord) => void }) {
  const { answer, retry } = useAnswer(['settlement', 'supplier-cost', id], () => loadCost(id));
  const cost = answer?.kind === 'outcome' ? answer.body : null;
  const parcels = cost?.parcels ?? [];
  const numberOf = useParcelNumbers(parcels);
  const who = useWho();
  if (!cost) return <SheetWaiting {...costsOn} icon={Coins} id="这笔成本" answer={answer} retry={retry} gone="没有这笔成本。" onClose={onClose} />;
  const nameOf = goodsNames(parcels.slice(0, 1), numberOf);
  return (
    <Frame icon={Coins} title={`${feeItemLabel(cost.feeItem)} ${formatMoney(cost.amount, cost.currency)}`} intro={`${costReason(cost)}，人工登的`} actions={actionsOf(null, manualAlso(cost, hands), (act) => onAct(act, cost))} onClose={onClose}>
      <Head pill={costPill(cost)}>{cost.progress === 'WITHDRAWN' ? '' : costNote(cost)}</Head>
      {cost.withdrawnAt ? (
        <Part title="撤下">
          <p className="break-words">{`${minute(cost.withdrawnAt)}${cost.withdrawnBy ? ` ${hands.nameOf(cost.withdrawnBy)}` : ''} 撤下的：${cost.withdrawalReason ?? ''}`}</p>
        </Part>
      ) : null}
      <Part title="什么钱">
        <Facts
          rows={[
            ['供应商', supplierName(cost.supplier, names)],
            ['怎么算的', cost.basis],
            ['凭哪份单据', cost.original],
            // 承运商事后加收的没有发生时刻，读口给的是登记那一刻。
            ...(isCarrierAdjustment(cost.reason) ? [] : [['几时发生的', minute(cost.occurredAt)] as const]),
            ['谁登的', [cost.enteredBy ? hands.nameOf(cost.enteredBy) : '', minute(cost.recordedAt)].filter(Boolean).join('，')],
          ]}
        />
      </Part>
      <Part title="算在哪里">
        {cost.declaration ? <p>{costWhere(cost, nameOf)}</p> : null}
        {parcels.length ? <GoodsList objects={parcels} numberOf={numberOf} note={parcelNote(numberOf)} /> : cost.declaration ? null : <p className="text-idpxyz-breadcrumb">不分到货上，只供核对账单。</p>}
      </Part>
      {cost.bills.length ? (
        <Part title="在哪张账单上">
          <ul aria-label="在哪张账单上" className="space-y-2">
            {cost.bills.map((bill) => (
              <li key={`${bill.claim}/${bill.line}`} className="flex items-start justify-between gap-3">
                <Go href={billsHash({ open: billKey(bill) })} mono>
                  {bill.supplierBillNumber ?? bill.claim}
                </Go>
                <Amount>{formatMoney(bill.claimedAmount, cost.currency)}</Amount>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      <TechnicalDetails
        rows={technicalRows([
          { label: '成本标识', value: cost.version },
          { label: '费用项目', value: cost.feeItem },
          { label: '供应商编号', value: cost.supplier },
        ])}
      />
    </Frame>
  );
}
