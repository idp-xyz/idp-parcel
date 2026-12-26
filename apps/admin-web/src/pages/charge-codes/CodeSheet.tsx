import type { ReactNode } from 'react';
import { Tags } from 'lucide-react';
import { chargeCodeLibraryEntry } from '../../vocabulary/charge-code-library';
import { Frame, Part, type SheetAction } from '../customs/CustomsSheets';
import { feeItemHash } from '../fee-items/fee-items-address';
import { accountHash } from '../ledger-accounts/accounts-address';
import { formatInstant } from '../moment';
import { Quiet } from '../operations/node-ops-parts';
import { Facts } from '../operations/TransportSheets';
import { linkClass } from '../party/party-workspace-parts';
import { feeItemWithCode } from '../settlement/fee-item-names';
import { ledgerSideLabels, type LedgerSide } from '../settlement/ledger-accounts';
import { Note } from '../shipment-request/shipment-fields';
import { accountText, gapText, kindLabel, nameOf, sideInUse, sides, usedCount, type Code } from './charge-codes-words';
import type { TermsRead } from './CodeTable';

// 右栏：一个费用代码是什么、归在哪项、收付各记哪个科目、用在几处。

const sideHint: Readonly<Record<LedgerSide, string>> = { INCOME: '现在没有收客户的在用它', COST: '现在没有付供应商的在用它' };

export function CodeSheet({ row, terms, actions, onClose }: { row: Code; terms: TermsRead; actions: readonly SheetAction[]; onClose: () => void }) {
  const { code, name, builtIn, item, basis, accounts, sells, buys, plans, kind, registeredAt } = row;
  const known = chargeCodeLibraryEntry(code);
  const unknown = <Quiet>{terms === 'reading' ? '在读…' : '这次没有读到'}</Quiet>;
  const account = (side: LedgerSide): ReactNode => {
    const on = accounts[side];
    if (!on) return <Quiet title={sideInUse(row, side) ? undefined : sideHint[side]}>没选</Quiet>;
    return (
      <span className="block">
        <a className={`${linkClass} !whitespace-normal`} href={accountHash(on.account)}>
          {accountText(on)}
        </a>
        {on.bad ? <span className="block text-idpxyz-danger">{`${on.bad}，要改选`}</span> : null}
      </span>
    );
  };
  return (
    <Frame icon={Tags} title={nameOf(row)} intro={name ? <span className="font-mono">{code}</span> : '还没起名，各页显示代码'} actions={actions} onClose={onClose}>
      {row.gaps.length ? <Note>{gapText(row)}</Note> : null}
      <Part title="归在哪项费用">
        <Facts
          rows={[
            [
              '费用项目',
              terms !== 'read' ? (
                unknown
              ) : item ? (
                <a className={`${linkClass} !whitespace-normal`} href={feeItemHash(item)}>
                  {feeItemWithCode(item)}
                </a>
              ) : (
                <Quiet>没归类</Quiet>
              ),
            ],
            ['依据', basis ?? ''],
          ]}
        />
      </Part>
      <Part title="记哪个会计科目">
        <Facts rows={sides.map((side) => [ledgerSideLabels[side], terms === 'read' ? account(side) : unknown] as const)} />
      </Part>
      <Part title="用在哪">
        {usedCount(row) ? (
          <Facts
            rows={[
              ['客户价格表', sells ? `${sells} 张` : ''],
              ['供应商价格表', buys ? `${buys} 张` : ''],
              ['仓储计费方案', plans ? `${plans} 个` : ''],
            ]}
          />
        ) : (
          <p className="text-idpxyz-breadcrumb">现在没有在用的价格表或仓储方案用它。</p>
        )}
      </Part>
      <Part title="这是什么费用">
        <Facts
          rows={[
            ['类别', kindLabel(kind)],
            ['英文叫法', known?.term ?? ''],
            ['怎么收', known?.note ?? (builtIn ? '价格表设了总价下限或上限时，系统自己补这一行，不用登也不能选进价格表' : '')],
          ]}
        />
      </Part>
      {registeredAt ? <p className="type-caption text-idpxyz-breadcrumb">{`最近登记 ${formatInstant(registeredAt, { precision: 'minute' })}`}</p> : null}
    </Frame>
  );
}
