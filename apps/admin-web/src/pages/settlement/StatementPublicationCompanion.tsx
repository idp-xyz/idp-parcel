import { useEffect, useMemo, useState } from 'react';
import { Textarea } from '@idpxyz/ui-primitives';
import type { GuidedFormValues } from '../../components/guided-form/guided-forms';
import { listSettlementCharges, registryConditions, type ApiResult, type CustomerChargeListResponseBody, type CustomerChargeRecord } from './api';
import { chargeParcelText } from './charge-confirmation-picker';
import { formatMoney } from './money';
import { feeItemLabel } from './ops-refs';
import { UnbilledCompensations } from './UnbilledCompensations';
import { publicationPatch, publishableChargesOf, type ReceivableAccount } from './statement-publication';
import { useFeeItemNames } from './use-fee-item-names';

// 发布对账单表单下面的那张勾选：已确认的客户费用一页一页读完（设页数上限），按表单上已选的账户与本期最后归属日筛出能进这张单的，
// 默认全勾；勾选一变，费用格与申明总额跟着写回表单。读不到费用册时退回手填费用标识。

const MAX_PAGES = 10;
const confirmedCharges = registryConditions('customer-charge', { filters: { stage: ['CONFIRMED'] }, pageSize: 200 });

type ChargeRead = { kind: 'loading' } | { kind: 'failed' } | { kind: 'loaded'; charges: CustomerChargeRecord[]; more: boolean };

async function readConfirmedCharges(): Promise<ChargeRead> {
  const charges: CustomerChargeRecord[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer: ApiResult<CustomerChargeListResponseBody> = await listSettlementCharges(confirmedCharges, after);
    if (answer.kind !== 'outcome') return page === 0 ? { kind: 'failed' } : { kind: 'loaded', charges, more: true };
    charges.push(...answer.body.charges);
    after = answer.body.page.next;
    if (after === null) return { kind: 'loaded', charges, more: false };
  }
  return { kind: 'loaded', charges, more: true };
}

function nowInstant(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function StatementPublicationCompanion({
  values,
  update,
  accounts,
}: {
  values: GuidedFormValues;
  update: (patch: GuidedFormValues) => void;
  accounts: readonly ReceivableAccount[];
}) {
  // 费用项目按目录上的名称显示：名表读回时重绘。
  useFeeItemNames();
  const account = String(values.account ?? '').trim();
  const last = String(values.lastAttributionDate ?? '').trim();
  const accountCurrency = accounts.find((entry) => entry.account === account)?.currency;
  const currency = accountCurrency ?? String(values.currency ?? '').trim();
  const [read, setRead] = useState<ChargeRead>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    void readConfirmedCharges().then((next) => {
      if (!cancelled) setRead(next);
    });
    // 截单时间默认此刻：手工发单多半就是现在截。
    if (!values.cutOffAt) update({ cutOffAt: nowInstant() });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (accountCurrency && values.currency !== accountCurrency) update({ currency: accountCurrency });
  }, [accountCurrency]);

  const publishable = useMemo(
    () => (read.kind === 'loaded' && account !== '' && last !== '' ? publishableChargesOf(read.charges, account, last) : []),
    [read, account, last],
  );
  const listed = publishable.map((row) => row.charge).join('\u0000');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  // 换了账户、归属日或列表读回来：全勾，费用格与申明总额照全勾写回。账户或日子还没选时不动表单。
  useEffect(() => {
    const all = new Set(publishable.map((row) => row.charge));
    setPicked(all);
    if (read.kind === 'loaded' && account !== '' && last !== '') update(publicationPatch(publishable, all, currency));
  }, [listed, account, last, read.kind]);

  const toggle = (charge: string) => {
    const next = new Set(picked);
    if (next.has(charge)) next.delete(charge);
    else next.add(charge);
    setPicked(next);
    update(publicationPatch(publishable, next, currency));
  };

  if (read.kind === 'failed') {
    const typed = Array.isArray(values.charges) ? values.charges.join('\n') : String(values.charges ?? '');
    return (
      <div className="flex flex-col gap-1.5">
        <p className="type-body text-idpxyz-textMuted">没读出客户费用册，列不出可出账的费用：照费用标识手填，一行一笔；申明总额照元填它们的合计。</p>
        <Textarea rows={3} className="font-mono type-body" value={typed} onChange={(event) => update({ charges: event.target.value })} />
      </div>
    );
  }
  if (account === '' || last === '') {
    return (
      <p className="type-body text-idpxyz-textMuted">选好结算账户与本期最后归属日，这里列出这个账户已确认、还没出过账、归属日不晚于那一天的费用，默认都勾上。</p>
    );
  }
  if (read.kind === 'loading') return <p className="type-body text-idpxyz-textMuted">正在读已确认的客户费用…</p>;

  const total = String(publicationPatch(publishable, picked, currency).declaredTotal ?? '');
  return (
    <section className="flex flex-col gap-1.5">
      <h4 className="type-body font-semibold text-idpxyz-textBright">本期可出账的费用</h4>
      {publishable.length === 0 ? (
        <p className="type-body text-idpxyz-textMuted">
          这个账户没有已确认、还没出过账、归属日不晚于 {last} 的费用。{read.more ? '费用册没读全，可能有没列出来的。' : ''}
        </p>
      ) : (
        <>
          <ul className="flex flex-col gap-1">
            {publishable.map((row) => (
              <li key={row.charge}>
                <label className="flex items-center gap-2 type-body">
                  <input type="checkbox" checked={picked.has(row.charge)} onChange={() => toggle(row.charge)} />
                  <span className="font-mono">{chargeParcelText(row) || row.charge}</span>
                  <span className="text-idpxyz-textMuted">
                    {feeItemLabel(row.feeItem)} · 归属 {row.attributionDate}
                  </span>
                  <span className="ml-auto font-mono text-idpxyz-textBright">{formatMoney(row.settlementAmount, row.settlementCurrency)}</span>
                </label>
              </li>
            ))}
          </ul>
          <p className="type-body text-idpxyz-text">
            勾上 {picked.size} 笔，合计 {total === '' ? '（币种小数位还没读到）' : `${total} ${currency}`}。申明总额已按合计填上，可以改。
            {read.more ? ' 费用册没读全，可能有没列出来的。' : ''}
          </p>
        </>
      )}
      <UnbilledCompensations account={account} currency={currency} carried={values.carryUnbilledAdjustments === true} />
    </section>
  );
}
