// 「收付款核销」右栏里只看的那几张：一笔钱核到了哪、一张单还差多少、一家的钱和单。
import type { ReactNode } from 'react';
import { ArrowDownLeft, ArrowUpRight, Ban, Building2, FileText, Undo2, type LucideIcon } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { Frame, Part, type SheetAction } from '../customs/CustomsSheets';
import { momentText } from '../network/network-fields';
import type { OperatorNames } from '../operator-access/operator-names';
import { DetailRow } from '../party/detail-primitives';
import { linkClass } from '../party/party-workspace-parts';
import { toneText } from '../party/WorkspaceTree';
import { claimNumberedHash, recoveryKeywordHash } from '../claims/claims-address';
import { statementsHash } from '../statements/statements-address';
import { billsHash } from '../supplier-bills/supplier-bills-address';
import type { ExternalFundsFactRecord } from './api';
import { abs, docKey, docState, docWords, kindWords, moneyState, moneyText, refunds, standing, sums, targetTitle, type DocEntry, type FundsBook, type MoneyEntry, type PartyEntry, type Words } from './funds-book';
import { moneyFor } from './funds-draft';
import { formatMoney, technicalRows } from './ops-ui';
import { scopePostingText } from './presentation';
import { operatorWords } from './supplier-bills';

export const moneyIcons: Record<string, LucideIcon> = { RECEIPT_CONFIRMED: ArrowDownLeft, PAYMENT_CONFIRMED: ArrowUpRight, FUNDS_RETURNED: Undo2, PAYMENT_FAILED: Ban };
export const inkOf = ({ tone }: Words) => (tone === 'warn' ? toneText.warn : tone === 'quiet' ? toneText.muted : 'text-idpxyz-text');
const quiet = 'text-idpxyz-breadcrumb';
const Open = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button type="button" className={linkClass + ' !whitespace-normal text-left'} onClick={onClick}>
    {label}
  </button>
);
const Small = ({ label, title, onClick }: { label: string; title: string; onClick: () => void }) => (
  <Button type="button" size="sm" variant="outline" className="h-7 shrink-0" title={title} onClick={onClick}>
    {label}
  </Button>
);
const Line = ({ children, action }: { children: ReactNode; action?: ReactNode }) => (
  <li className="flex items-start justify-between gap-3 rounded-lg border border-idpxyz-border px-3 py-2 type-body">
    <span className="min-w-0 break-words">{children}</span>
    {action}
  </li>
);

export function factTechnical(fact: ExternalFundsFactRecord, operators: OperatorNames) {
  return technicalRows([
    { label: '版本', value: fact.version },
    { label: '更正自', value: fact.corrects },
    { label: '更正时间', value: fact.correctedAt ? momentText(fact.correctedAt) : undefined },
    { label: '登记人', value: fact.operationEvidence ? operatorWords(fact.operationEvidence, operators) : '没记，接口送进来的' },
    { label: '撤销过的金额', value: formatMoney(fact.reversedAmount, fact.currency) },
    { label: '核销笔数', value: String(fact.applicationCount) },
    { label: '入账余额', value: scopePostingText(fact) },
    { label: '映射依据', value: fact.mappings.map((mapping) => `${mapping.mapping}：${mapping.basis}（${momentText(mapping.mappedAt)}）`).join('；') || undefined },
    { label: '核销编号', value: fact.applications.map((each) => each.application).join('；') || undefined },
  ]);
}

export function MoneySheet({ money, book, operators, actions, onOpen, onReverse, onClose }: { money: MoneyEntry; book: FundsBook; operators: OperatorNames; actions: readonly SheetAction[]; onOpen: (key: string) => void; onReverse?: (application: string) => void; onClose: () => void }) {
  const { fact } = money;
  const state = moneyState(money);
  const applied = standing(fact);
  const undone = fact.applications.filter((each) => each.reversedAt);
  const waiting = money.lines.filter((line) => line.kind === 'mapped');
  const target = (kind: string, ref: string) => (book.docs.has(docKey(kind, ref)) ? <Open label={targetTitle(fact, kind, ref)} onClick={() => onOpen(docKey(kind, ref))} /> : targetTitle(fact, kind, ref));
  return (
    <Frame icon={moneyIcons[fact.kind] ?? FileText} title={fact.fact} intro={`${kindWords[fact.kind] ?? fact.kind}，${momentText(fact.occurredAt)}`} {...{ actions, onClose }}>
      <p className={'type-body ' + inkOf(state)}>{state.text}</p>
      <dl className="space-y-2">
        <DetailRow label="金额">{moneyText(BigInt(fact.amount), fact.currency)}</DetailRow>
        <DetailRow label="还没核">{moneyText(money.left, fact.currency)}</DetailRow>
        {money.party ? <DetailRow label="是谁的钱">{book.nameOf(money.party)}</DetailRow> : null}
        <DetailRow label="付款人">{fact.payer ? book.nameOf(fact.payer) : '没写'}</DetailRow>
        <DetailRow label="哪个账户">{fact.source}</DetailRow>
        {fact.correctedAt ? <DetailRow label="更正过">{momentText(fact.correctedAt)}</DetailRow> : null}
      </dl>
      {applied.length ? (
        <Part title="核到了哪里">
          <ul className="space-y-1.5">
            {applied.map((each) => (
              <Line key={each.application} action={onReverse ? <Small label="撤销" title="撤掉这一次核销" onClick={() => onReverse(each.application)} /> : null}>
                {(each.allocations ?? []).map((part) => (
                  <span key={part.mapping + part.direction} className="block text-idpxyz-text">
                    {target(part.targetKind, part.target)}
                    {`　${moneyText(BigInt(part.amount), fact.currency)}${part.direction === 'CREDIT' ? ' 抵回来' : ''}`}
                  </span>
                ))}
                {each.allocations ? null : <span className="block">{moneyText(BigInt(each.appliedAmount), fact.currency)}</span>}
                <span className={'block type-caption leading-5 ' + quiet}>{`${momentText(each.appliedAt)}，${each.basis}`}</span>
              </Line>
            ))}
          </ul>
        </Part>
      ) : null}
      {waiting.length ? (
        <Part title={applied.length ? '还认到了' : '认到了哪里'}>
          <ul className="space-y-1.5">
            {waiting.map((line) =>
              line.kind === 'mapped' ? (
                <Line key={line.key}>
                  <span className="block text-idpxyz-text">{target(line.targetKind, line.target)}</span>
                  <span className={'block type-caption leading-5 ' + quiet}>{`${momentText(line.at)}，${fact.mappings.find((each) => each.mapping === line.mapping)?.basis ?? ''}`}</span>
                </Line>
              ) : null,
            )}
          </ul>
        </Part>
      ) : null}
      {undone.length ? (
        <Part title="撤掉的">
          <ul className="space-y-1.5">
            {undone.map((each) => (
              <Line key={each.application}>
                <span className={'block ' + quiet}>{`${moneyText(BigInt(each.appliedAmount), fact.currency)}，${(each.allocations ?? []).map((part) => targetTitle(fact, part.targetKind, part.target)).join('、')}`}</span>
                <span className={'block type-caption leading-5 ' + quiet}>{`${momentText(each.reversedAt!)} 撤的，${each.reversalBasis ?? ''}`}</span>
              </Line>
            ))}
          </ul>
        </Part>
      ) : null}
      <TechnicalDetails title="技术详情" rows={factTechnical(fact, operators)} />
    </Frame>
  );
}

const homes: Record<DocEntry['kind'], (doc: DocEntry) => { href: string; label: string }> = {
  STATEMENT: (doc) => ({ href: statementsHash({ open: doc.title }), label: '对账单' }),
  PAYABLE: (doc) => ({ href: billsHash({ show: 'payables', keyword: doc.title }), label: '供应商账单与应付' }),
  CUSTOMER_COMPENSATION: (doc) => ({ href: claimNumberedHash(doc.title), label: '索赔与追偿' }),
  RECOVERY_ACKNOWLEDGEMENT: (doc) => ({ href: recoveryKeywordHash(doc.title), label: '索赔与追偿' }),
};
export function DocSheet({ doc, book, actions, onOpen, onUse, onClose }: { doc: DocEntry; book: FundsBook; actions: readonly SheetAction[]; onOpen: (key: string) => void; onUse?: (money: MoneyEntry) => void; onClose: () => void }) {
  const state = docState(doc);
  const usable = moneyFor(doc, book);
  const home = homes[doc.kind](doc);
  const got = doc.kind === 'STATEMENT' || doc.kind === 'RECOVERY_ACKNOWLEDGEMENT' ? '收了' : '付了';
  return (
    <Frame icon={FileText} title={`${docWords[doc.kind]} ${doc.title}`} intro={doc.party ? book.nameOf(doc.party) : doc.note} {...{ actions, onClose }}>
      <p className={'type-body ' + inkOf(state)}>{state.text}</p>
      <dl className="space-y-2">
        <DetailRow label="合计">{moneyText(doc.total, doc.currency)}</DetailRow>
        <DetailRow label={got}>{moneyText(doc.done, doc.currency)}</DetailRow>
        <DetailRow label={doc.left < 0n ? '要退给客户' : '还差'}>{moneyText(abs(doc.left), doc.currency)}</DetailRow>
        <DetailRow label="我方公司">{book.nameOf(doc.entity)}</DetailRow>
        {doc.account ? <DetailRow label="结算账户">{doc.account}</DetailRow> : null}
        {doc.note ? <DetailRow label={doc.kind === 'STATEMENT' ? '账期' : '说明'}>{doc.note}</DetailRow> : null}
      </dl>
      <Part title="能核它的钱">
        {usable.length ? (
          <ul className="space-y-1.5">
            {usable.map((money) => (
              <Line key={money.key} action={onUse ? <Small label="拿这笔核" title={`用 ${money.fact.fact} 核这张单`} onClick={() => onUse(money)} /> : null}>
                <Open label={money.fact.fact} onClick={() => onOpen(money.key)} />
                <span className={'block type-caption leading-5 ' + quiet}>{`${kindWords[money.fact.kind]}，还没核 ${moneyText(money.left, money.fact.currency)}${money.party ? '' : '，还没认是谁的'}`}</span>
              </Line>
            ))}
          </ul>
        ) : (
          <p className={quiet}>还没有。</p>
        )}
      </Part>
      <p className="type-body text-idpxyz-text">
        这张单本身在
        <a className={linkClass + ' mx-0.5'} href={home.href}>
          {home.label}
        </a>
        里看。
      </p>
      <TechnicalDetails title="技术详情" rows={technicalRows([{ label: '编号', value: doc.ref }, { label: '往来单位', value: doc.party }, { label: '公司主体', value: doc.entity }])} />
    </Frame>
  );
}

export function PartySheet({ party, book, actions, onOpen, onClose }: { party: PartyEntry; book: FundsBook; actions: readonly SheetAction[]; onOpen: (key: string) => void; onClose: () => void }) {
  const open = party.money.filter((each) => !each.settled && each.left !== 0n);
  const accounts = book.accounts.filter((each) => party.party && each.party === party.party);
  const unpaid = (kinds: readonly string[]) => sums(party.docs.filter((doc) => doc.left > 0n && kinds.includes(doc.kind)));
  const rows = [
    ['收到、还没核的', sums(open.filter((each) => each.fact.kind === 'RECEIPT_CONFIRMED').map((each) => ({ left: each.left, currency: each.fact.currency })))],
    ['付出、还没核的', sums(open.filter((each) => each.fact.kind === 'PAYMENT_CONFIRMED').map((each) => ({ left: each.left, currency: each.fact.currency })))],
    ['对账单还差', unpaid(['STATEMENT'])],
    ['对账单要退', refunds(party.docs)],
    ['应付还差', unpaid(['PAYABLE'])],
    ['赔付还差', unpaid(['CUSTOMER_COMPENSATION'])],
    ['追偿还差', unpaid(['RECOVERY_ACKNOWLEDGEMENT'])],
  ].filter(([, text]) => text);
  return (
    <Frame icon={Building2} title={party.name} intro={party.party ? '它的钱和没结的单' : '付款人没写，或者不在往来单位里'} {...{ actions, onClose }}>
      {rows.length ? (
        <dl className="space-y-2">
          {rows.map(([label, text]) => (
            <DetailRow key={label} label={label}>
              {text}
            </DetailRow>
          ))}
        </dl>
      ) : (
        <p className={quiet}>都核完了。</p>
      )}
      {accounts.length ? (
        <Part title="结算账户">
          <ul className="space-y-1.5">
            {accounts.map((each) => {
              const kept = open.filter((money) => money.account === each.account);
              return (
                <Line key={each.account}>
                  <span className="block text-idpxyz-text">{each.account}</span>
                  <span className={'block type-caption leading-5 ' + quiet}>{`${book.nameOf(each.entity)}，${each.currency}${kept.length ? `，没核的到账 ${sums(kept.map((money) => ({ left: money.left, currency: money.fact.currency })))}` : ''}`}</span>
                </Line>
              );
            })}
          </ul>
        </Part>
      ) : null}
      {open.length ? (
        <Part title="还没核完的钱">
          <ul className="space-y-1.5">
            {open.map((money) => (
              <Line key={money.key}>
                <Open label={money.fact.fact} onClick={() => onOpen(money.key)} />
                <span className={'block type-caption leading-5 ' + quiet}>{`${kindWords[money.fact.kind]}，还没核 ${moneyText(money.left, money.fact.currency)}`}</span>
              </Line>
            ))}
          </ul>
        </Part>
      ) : null}
    </Frame>
  );
}
