import { useState, type ReactNode } from 'react';
import { ReceiptText, Wallet } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useAnswer } from '../../query/answers';
import { labelFor } from '../../vocabulary/status';
import { chargesHash } from '../charges/charges-address';
import { adjustmentWhy } from '../charges/charges-words';
import { claimNumberedHash } from '../claims/claims-address';
import { Frame, Part } from '../customs/CustomsSheets';
import { actOf } from '../exceptions/exception-acts';
import { goodsName, goodsNames } from '../exceptions/exception-words';
import { actionsOf, Do, Small, Waits } from '../exceptions/parts';
import { formatInstant } from '../moment';
import { GoodsName } from '../operations/SegmentSheet';
import { SheetWaiting } from '../operations/SheetWaiting';
import { Facts, Head } from '../operations/TransportSheets';
import type { TransportNames } from '../operations/use-transport-names';
import { linkClass } from '../party/party-workspace-parts';
import type { CustomerStatementRecord, StatementAdjustmentRecord, StatementDisputeRecord, UnbilledAccountRecord } from '../settlement/api';
import { fundsHash } from '../settlement/funds-address';
import { formatMoney } from '../settlement/money';
import { feeItemLabel } from '../settlement/ops-refs';
import { technicalRows } from '../settlement/ops-ui';
import { parcelNoOf } from '../shipment-request/ref-no';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { accountTurn, statementAlso, statementTurn, type AccountAct, type Hands, type StatementAct } from './statements-acts';
import { statementsHash, statementsPage } from './statements-address';
import { chargesNow, loadStatementWhole, loadUnbilled, loadUnbilledCompensations, type StatementInHand } from './statements-books';
import { customerOf } from './StatementsTables';
import { accepted, voidedChargesText, adjustmentName, attributionText, autoCutText, byItself, byShipment, disputeName, disputeNumberNote, disputePill, laterText, lotText, moneyNote, openDisputesOf, periodText, plusMinus, progressNote, progressOf, progressPill, rowsOf, signedAdjustment, sumOf, unbilledTotal, type StatementRow } from './statements-words';

// 一张对账单、一户没出账的钱的右栏：单上各笔是哪票货的、客户不认哪几笔、出单以后又调整过什么、收了多少。

interface SheetProps {
  id: string;
  names: TransportNames;
  hands: Hands;
  onClose: () => void;
}
const waitingOn = { page: statementsPage, endpoint: 'GET /settlement-statements' } as const;
const minute = (at: string) => formatInstant(at, { precision: 'minute' });
export const dayOf = (at: string) => formatInstant(at, { precision: 'day' });
const Go = ({ href, mono, children }: { href: string; mono?: boolean; children: ReactNode }) => (
  <a className={`${linkClass}${mono ? ' break-all font-mono' : ''}`} href={href}>
    {children}
  </a>
);
const Mono = ({ children }: { children: ReactNode }) => <span className="break-all font-mono">{children}</span>;
const Amount = ({ children }: { children: string }) => <span className="shrink-0 whitespace-nowrap font-mono tabular-nums text-idpxyz-textBright">{children}</span>;

/** 长的先摆这么多行，再要再往下摆。 */
const rowsAtOnce = 20;
function Lines({ label, rows, currency, numberOf, nameOf }: { label: string; rows: readonly StatementRow[]; currency: string; numberOf: ReturnType<typeof useParcelNumbers>; nameOf: (parcel: string) => string }) {
  const [shown, setShown] = useState(rowsAtOnce);
  return (
    <ul aria-label={label} className="space-y-2">
      {rows.slice(0, shown).map(({ key, parcels, what, day, minor, claim, original, charge }) => (
        <li key={key} className="flex items-start justify-between gap-3">
          <span className="min-w-0">
            {parcels.length ? <GoodsName object={parcels[0]} numberOf={numberOf} /> : <span className="text-idpxyz-textBright">不按件收</span>}
            {parcels.length > 1 ? ` 等 ${parcels.length} 件` : ''}
            <Small>
              {parcels.length === 1 && nameOf(parcels[0]) !== goodsName(parcels[0], numberOf) ? `包裹 ${parcelNoOf(parcels[0])} · ` : ''}
              {claim ? <Go href={claimNumberedHash(claim)}>{what}</Go> : charge ? <Go href={chargesHash({ open: charge })}>{what}</Go> : what}
              {day ? ` · ${day}` : ''}
              {original ? (
                <>
                  {' · 费用出在 '}
                  <Go href={statementsHash({ open: original })} mono>
                    {original}
                  </Go>
                </>
              ) : null}
            </Small>
          </span>
          <Amount>{formatMoney(minor.toString(), currency)}</Amount>
        </li>
      ))}
      {rows.length > shown ? (
        <li>
          <Do label={`还有 ${rows.length - shown} 笔`} run={() => setShown((now) => now + 100)} />
        </li>
      ) : null}
    </ul>
  );
}

/** 一笔调整后来去了哪张单。 */
const Later = ({ each, currency }: { each: StatementAdjustmentRecord; currency: string }) => (
  <li>
    <span className="flex items-start justify-between gap-3">
      <span className="font-mono text-idpxyz-textBright">{adjustmentName(each, currency)}</span>
      {each.carriedOn ? (
        <Go href={statementsHash({ open: each.carriedOn })} mono>
          {each.carriedOn}
        </Go>
      ) : (
        <StatusPill label="还没出账" tone="muted" />
      )}
    </span>
    <Small>{[`${each.feeItem ? `${feeItemLabel(each.feeItem)}，` : ''}${adjustmentWhy(each)}`, `${minute(each.formedAt)} 登的`, each.subsequentPeriod ? laterText(each) : ''].filter(Boolean).join('；')}</Small>
  </li>
);

function Dispute({ dispute, inHand, nameOf, onResolve }: { dispute: StatementDisputeRecord; inHand: StatementInHand; nameOf: (parcel: string) => string; onResolve: (() => void) | null }) {
  const { statement, lines } = inHand;
  const line = lines.lines?.find(({ charge }) => charge === dispute.charge);
  const later = (lines.laterAdjustments ?? []).filter(({ charge, formedAt }) => charge === dispute.charge && Date.parse(formedAt) >= Date.parse(dispute.openedAt));
  const pill = disputePill(dispute);
  return (
    <li className="space-y-1">
      <span className="flex items-start justify-between gap-3">
        <span className="min-w-0 break-words text-idpxyz-textBright">
          {`不认 ${formatMoney(dispute.disputedAmount, statement.currency)}`}
          <Small>{[line ? `${lotText(line.parcels ?? [], nameOf)}，${line.feeItem ? feeItemLabel(line.feeItem) : '费用'} ${formatMoney(line.amount, statement.currency)}` : '', `${minute(dispute.openedAt)} 提的`].filter(Boolean).join(' · ')}</Small>
        </span>
        <StatusPill label={pill.label} tone={pill.tone} />
      </span>
      <span className="block break-words">{`理由：${dispute.reason}`}</span>
      {dispute.resolutionRef ? <span className="block break-words">{`核实下来：${dispute.resolutionRef}${dispute.resolvedAt ? `（${minute(dispute.resolvedAt)}）` : ''}`}</span> : null}
      <Small>
        <Mono>{disputeName(dispute)}</Mono>
        {disputeNumberNote(dispute) ? `，${disputeNumberNote(dispute)}` : ''}
      </Small>
      {accepted(dispute) && !later.length ? (
        <span className="block">
          {'认下来的还没登调整，钱没有减。'}
          <Go href={chargesHash({ open: dispute.charge })}>去这笔费用上登调整</Go>
        </span>
      ) : null}
      {onResolve ? (
        <span className="block">
          <Do label="处理这一项" run={onResolve} />
        </span>
      ) : null}
    </li>
  );
}

function Money({ statement, inHand }: { statement: CustomerStatementRecord; inHand: ReturnType<typeof rowsOf> }) {
  const { currency } = statement;
  const show = (minor: bigint) => plusMinus(minor, currency);
  const note = moneyNote(statement);
  return (
    <Part title="合计">
      <Facts
        rows={[
          [`费用 ${inHand.charges.length} 笔`, inHand.charges.length ? formatMoney(sumOf(inHand.charges).toString(), currency) : ''],
          [`调整 ${inHand.adjustments.length} 笔`, inHand.adjustments.length ? show(sumOf(inHand.adjustments)) : ''],
          [`赔付 ${inHand.compensations.length} 笔`, inHand.compensations.length ? show(sumOf(inHand.compensations)) : ''],
          ['单上合计', formatMoney(statement.totalAmount, currency)],
          ['收到', statement.receivedAmount && statement.receivedAmount !== '0' ? formatMoney(statement.receivedAmount, currency) : ''],
        ]}
      />
      {note && progressOf(statement) === 'DISPUTED' && !statement.voidedAt ? <p>{`${note}。`}</p> : null}
      {statement.receivedAmount && statement.receivedAmount !== '0' ? (
        <p>
          <Go href={fundsHash(statement.statementNumber)}>看核了哪几笔钱</Go>
          {statement.voidedAt ? '。单子作废了，这些钱要到那里撤下来，核到别的单上' : ''}
        </p>
      ) : null}
    </Part>
  );
}

export function StatementSheet({ id, names, hands, onAct, onResolve, onAgain, onClose }: SheetProps & { onAct: (act: StatementAct, statement: CustomerStatementRecord) => void; /** 只处理点着的那一项。 */ onResolve: (statement: CustomerStatementRecord, dispute: string) => void; /** 作废以后，照这一户再出一张。 */ onAgain: ((account: string) => void) | null }) {
  const { answer, retry } = useAnswer(['settlement', 'statement', id], () => loadStatementWhole(id));
  const found = answer?.kind === 'outcome' ? answer.body : null;
  const rows = found ? rowsOf(found.lines, dayOf) : { charges: [], adjustments: [], compensations: [] };
  const parcels = [...rows.charges, ...rows.adjustments, ...rows.compensations].flatMap((row) => row.parcels.slice(0, 1));
  const numberOf = useParcelNumbers(parcels);
  const freed = found?.statement.voidedAt ? rows.charges.map(({ charge }) => charge ?? '').filter(Boolean) : [];
  const now = useAnswer(['settlement', 'statement-charges-now', id], () => chargesNow(freed), { enabled: !!freed.length }).answer;
  const whereabouts = now?.kind === 'outcome' ? now.body : null;
  if (!found) return <SheetWaiting {...waitingOn} icon={ReceiptText} id="对账单" answer={answer} retry={retry} gone="没有这张对账单，或者这个客户不在你能看到的范围里。" onClose={onClose} />;
  const { statement, lines } = found;
  const nameOf = goodsNames([...new Set(parcels)], numberOf);
  const turn = statementTurn(statement, hands.may);
  const open = new Set(openDisputesOf(statement).map(({ dispute }) => dispute));
  const mayResolve = actOf(turn) === 'resolve';
  const later = lines.laterAdjustments ?? [];
  const lateCharges = statement.subsequentInclusions.filter(({ kind }) => kind === 'LATE_CHARGE');
  return (
    <Frame icon={ReceiptText} title={statement.statementNumber} intro={`${customerOf(statement, names)}，${periodText(statement.period)}`} actions={actionsOf(turn, statementAlso(statement, hands.may, actOf(turn)), (act) => onAct(act, statement))} onClose={onClose}>
      <Head pill={progressPill(statement)}>{progressNote(statement)}</Head>
      <Waits turn={turn} />
      {statement.voidedAt ? (
        <Part title="作废">
          <p className="break-words">{`${minute(statement.voidedAt)} 作废的：${statement.voidBasis ?? ''}`}</p>
          <p>
            {voidedChargesText(rows.charges.length, whereabouts)}
            {onAgain && (!whereabouts || whereabouts.loose || !rows.charges.length) ? <Do label="再出一张" title="照这一户还没出账的重新出" run={() => onAgain(statement.account)} /> : null}
          </p>
        </Part>
      ) : null}
      <Money statement={statement} inHand={rows} />
      {statement.disputes.length ? (
        <Part title="客户不认的">
          <ul aria-label="客户不认的" className="space-y-4">
            {statement.disputes.map((dispute) => (
              <Dispute key={dispute.dispute} dispute={dispute} inHand={found} nameOf={nameOf} onResolve={mayResolve && open.has(dispute.dispute) && open.size > 1 ? () => onResolve(statement, dispute.dispute) : null} />
            ))}
          </ul>
        </Part>
      ) : null}
      {rows.charges.length ? (
        <Part title={`单上的费用（${rows.charges.length} 笔）`}>
          <Lines label="单上的费用" rows={byShipment(rows.charges, nameOf)} currency={statement.currency} numberOf={numberOf} nameOf={nameOf} />
        </Part>
      ) : null}
      {rows.adjustments.length ? (
        <Part title="带上的调整">
          <Lines label="带上的调整" rows={byShipment(rows.adjustments, nameOf)} currency={statement.currency} numberOf={numberOf} nameOf={nameOf} />
        </Part>
      ) : null}
      {rows.compensations.length ? (
        <Part title="抵掉的赔付">
          <Lines label="抵掉的赔付" rows={byShipment(rows.compensations, nameOf)} currency={statement.currency} numberOf={numberOf} nameOf={nameOf} />
        </Part>
      ) : null}
      {later.length ? (
        <Part title="出单以后又登的调整">
          <ul aria-label="出单以后又登的调整" className="space-y-2.5">
            {later.map((each) => (
              <Later key={each.adjustment} each={each} currency={statement.currency} />
            ))}
          </ul>
          <Small>{statement.voidedAt ? '跟着各自的费用走。' : '这张单的金额不改，后面的单带走。'}</Small>
        </Part>
      ) : null}
      <Part title="这张单">
        <Facts
          rows={[
            ['客户', customerOf(statement, names)],
            ['我方公司', statement.legalEntity ? names.who(statement.legalEntity) : ''],
            ['客户账户', <Mono key="account">{statement.account}</Mono>],
            ['几时出的', `${minute(statement.publishedAt)}，${byItself(statement.period) ? '到点自动出的' : '人出的'}`],
          ]}
        />
      </Part>
      <TechnicalDetails
        rows={technicalRows([
          { label: '对账单号', value: statement.statementNumber },
          { label: '账期', value: statement.period },
          { label: '争议标识', value: statement.disputes.map(({ dispute }) => dispute).join('；') },
          { label: '后到费用', value: lateCharges.map(({ charge, subsequentPeriod }) => `${charge} 登过归到 ${subsequentPeriod}`).join('；') },
          { label: '后续纳入', value: statement.subsequentInclusions.map(({ inclusion, kind }) => `${inclusion}（${labelFor(kind)}）`).join('；') },
          { label: '费用编号', value: rows.charges.length <= rowsAtOnce ? rows.charges.map(({ key }) => key).join('；') : '' },
        ])}
      />
    </Frame>
  );
}

export function AccountSheet({ id, names, hands, onAct, onClose }: SheetProps & { onAct: (act: AccountAct, account: UnbilledAccountRecord) => void }) {
  const { answer, retry } = useAnswer(['settlement', 'unbilled-account', id], () => loadUnbilled(id));
  const found = answer?.kind === 'outcome' ? answer.body : null;
  const extra = useAnswer(['settlement', 'unbilled-compensations', id, found?.account.currency ?? ''], () => loadUnbilledCompensations({ account: id, currency: found?.account.currency ?? '' }), { enabled: !!found?.account.compensationCount }).answer;
  const compensations = extra?.kind === 'outcome' ? extra.body : [];
  const parcelsIn = (found?.charges ?? []).map(({ parcels = [] }) => parcels);
  const numberOf = useParcelNumbers(parcelsIn.flatMap((parcels) => parcels.slice(0, 1)));
  if (!found) return <SheetWaiting {...waitingOn} icon={Wallet} id="待出账" answer={answer} retry={retry} gone="这一户没有等着出账的钱了，或者不在你能看到的范围里。" onClose={onClose} />;
  const { account, charges, more } = found;
  const { currency } = account;
  const loose = charges.flatMap(({ charge, parcels: held = [], feeItem, adjustments }) => adjustments.flatMap((each): StatementRow[] => (each.billedOn ? [] : [{ key: each.adjustment, charge, parcels: held, what: `${feeItemLabel(feeItem)}，${adjustmentWhy(each)}`, day: '', minor: signedAdjustment({ direction: each.direction, amount: each.settlementAmount }) }])));
  const elsewhere = account.adjustmentCount - loose.length;
  const nameOf = goodsNames([...new Set(parcelsIn.flatMap((parcels) => parcels.slice(0, 1)))], numberOf);
  const rows = charges.map((row): StatementRow => ({ key: row.charge, charge: row.charge, parcels: row.parcels ?? [], what: feeItemLabel(row.feeItem), day: row.attributionDate ?? '', minor: BigInt(row.settlementAmount) }));
  const lines = { currency, numberOf, nameOf };
  const { first, second, late } = autoCutText(account, Date.now());
  const turn = accountTurn(account, hands);
  return (
    <Frame icon={Wallet} title={customerOf(account, names)} intro="确认了、还没上对账单的钱" actions={actionsOf(turn, [], (act) => onAct(act, account))} onClose={onClose}>
      <Waits turn={turn} />
      <Part title="合计">
        <Facts
          rows={[
            [`费用 ${account.chargeCount} 笔`, account.chargeCount ? formatMoney(account.chargeAmount, currency) : ''],
            [`调整 ${account.adjustmentCount} 笔`, account.adjustmentCount ? plusMinus(BigInt(account.adjustmentAmount), currency) : ''],
            [`赔付 ${account.compensationCount} 笔`, account.compensationCount ? plusMinus(-BigInt(account.compensationAmount), currency) : ''],
            ['一共', formatMoney(unbilledTotal(account).toString(), currency)],
            ['归属日', attributionText(account).replace(/^归在 /, '')],
          ]}
        />
      </Part>
      <Part title="下一张">
        <p className={late ? 'text-[color:var(--ds-status-warning-fg)]' : undefined}>{[first || (account.nextCutAt ? `${minute(account.nextCutAt)} 自动出` : ''), second].filter(Boolean).join('，')}</p>
        {late ? <p>到点出单由后台做。过了一阵还没有出的，先用「出单」手工出一张，再请系统管理员看后台。</p> : null}
        <p>
          <Go href={statementsHash({ keyword: account.account })}>看这一户以前的对账单</Go>
        </p>
      </Part>
      <Part title="这一户">
        <Facts
          rows={[
            ['我方公司', names.who(account.legalEntity)],
            ['客户账户', <Mono key="account">{account.account}</Mono>],
          ]}
        />
      </Part>
      {rows.length ? (
        <Part title={`没出账的费用（${account.chargeCount} 笔）`}>
          <Lines label="没出账的费用" rows={byShipment(rows, nameOf)} {...lines} />
          {more ? <Small>{`只列了最早算出来的 ${rows.length} 笔。`}</Small> : null}
        </Part>
      ) : null}
      {account.adjustmentCount ? (
        <Part title={`没出账的调整（${account.adjustmentCount} 笔）`}>
          {loose.length ? <Lines label="没出账的调整" rows={byShipment(loose, nameOf)} {...lines} /> : null}
          {elsewhere > 0 ? <Small>{`${loose.length ? '另有' : ''} ${elsewhere} 笔改的是${more ? '没列出来的，或者' : ''}以前单上的费用，出好的单上逐笔列着。`.trim()}</Small> : null}
        </Part>
      ) : null}
      {compensations.length ? (
        <Part title={`没出账的赔付（${account.compensationCount} 笔）`}>
          <ul aria-label="没出账的赔付" className="space-y-2">
            {compensations.map(({ compensation, reference, entryMinor }) => (
              <li key={compensation} className="flex items-start justify-between gap-3">
                <Go href={claimNumberedHash(reference)} mono>
                  {reference}
                </Go>
                <Amount>{formatMoney((-BigInt(entryMinor)).toString(), currency)}</Amount>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
    </Frame>
  );
}
