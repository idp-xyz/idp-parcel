import { useEffect } from 'react';
import type { WorkbenchColumn } from '../../templates';
import type { ApiResult } from '../catalogue-api';
import { bookOf, tickColumn, type BookProps, type Ticks } from '../operations/book';
import { Act, Quiet, TwoLines } from '../operations/node-ops-parts';
import { usePaged } from '../operations/use-paged';
import { feeItemLabel } from '../settlement/fee-item-names';
import type { LedgerSide } from '../settlement/ledger-accounts';
import { ReadAgain } from '../shipment-request/label-fields';
import { chargeCodesPage, type CodePlace } from './charge-codes-address';
import { accountText, gapText, kindLabel, missingSides, usedText, type Code } from './charge-codes-words';

// 费用代码的一张表：叫什么、归在哪项、收付各记哪个科目、用在几处。点一行开右栏，勾几行一起办。

const { Book } = bookOf({ page: chargeCodesPage, prefix: 'charge-codes', endpoint: 'GET /pricing-charge-codes' });
export const codesHint = '搜名称、代码、英文叫法…';
/** 归类与科目在结算的册上：读到了、还在读、没读到。 */
export type TermsRead = 'read' | 'reading' | 'missed';

function AccountCell({ row, side }: { row: Code; side: LedgerSide }) {
  const on = row.accounts[side];
  if (!on) return missingSides(row).includes(side) && row.gaps.includes('accounts') ? <span className="text-idpxyz-danger">没选</span> : <Quiet>没选</Quiet>;
  return <TwoLines first={<span className="font-mono tabular-nums">{on.account}</span>} second={on.bad ? <span className="text-idpxyz-danger">{on.bad}</span> : on.name} title={accountText(on)} />;
}

export function CodeTable({ rows, read, terms, onTerms, place, narrowed, unknown: blind, hands, ticks, onAct, onAll, onClear, onLibrary, ...table }: BookProps & {
  rows: readonly Code[];
  read: { answer: ApiResult<unknown> | null; retry: () => void };
  terms: TermsRead;
  /** 归类与科目没读到时再读一次。 */
  onTerms: () => void;
  place: CodePlace;
  narrowed: boolean;
  /** 照归类或科目筛着，那一册却没读到：筛不出来，不是没有。 */
  unknown: boolean;
  hands: boolean;
  /** 只能看的人、归类与科目没读到时都不给勾。 */
  ticks?: Ticks<Code>;
  onAct?: (kind: 'sort' | 'accounts' | 'rename', row: Code) => void;
  onAll: () => void;
  onClear: () => void;
  onLibrary: () => void;
}) {
  const paged = usePaged(rows, 100, `${table.search}/${JSON.stringify(place)}`);
  // 点名打开的那一个不在眼前这一页的，翻过去。
  const at = rows.findIndex(({ code }) => code === table.picked);
  useEffect(() => {
    if (at >= 0) paged.showRow(at);
  }, [table.picked, at >= 0]);
  const unknown = <Quiet title={terms === 'reading' ? undefined : '归类和科目这次没有读到'}>{terms === 'reading' ? '在读…' : '不知道'}</Quiet>;
  const unread = terms === 'reading' ? '归类和科目还在读' : '归类和科目没有读到';
  const next = (row: Code) =>
    !onAct ? null : row.gaps.includes('sort') ? (
      <Act label="去归类" title={gapText(row)} run={() => onAct('sort', row)} />
    ) : row.gaps.length ? (
      <Act label={row.gaps.includes('repick') ? '去改选' : '去选科目'} title={gapText(row)} run={() => onAct('accounts', row)} />
    ) : row.name ? null : (
      <Act label="起名" title="各页现在只能显示代码" run={() => onAct('rename', row)} />
    );
  const columns: WorkbenchColumn<Code>[] = [
    ...(ticks ? [tickColumn<Code>({ ...ticks, rows: paged.rows, keyOf: ({ code }) => code, able: () => true, unit: '个' })] : []),
    { key: 'code', header: '费用代码', render: ({ code, name }) => <TwoLines first={<span className={`text-idpxyz-textBright${name ? '' : ' font-mono'}`}>{name || code}</span>} second={name ? <span className="font-mono">{code}</span> : '还没起名'} /> },
    { key: 'kind', header: '类别', minListWidth: 1080, render: ({ kind }) => <span className="whitespace-nowrap">{kindLabel(kind)}</span> },
    {
      key: 'item',
      header: '归在哪项',
      minListWidth: 420,
      render: ({ item, basis, gaps }) => (terms !== 'read' ? unknown : item ? <span title={basis ? `依据 ${basis}` : undefined}>{feeItemLabel(item)}</span> : gaps.includes('sort') ? <span className="text-idpxyz-danger">没归类</span> : <Quiet>没归类</Quiet>),
    },
    { key: 'income', header: '收入科目', minListWidth: 640, render: (row) => (terms === 'read' ? <AccountCell row={row} side="INCOME" /> : unknown) },
    { key: 'cost', header: '成本科目', minListWidth: 760, render: (row) => (terms === 'read' ? <AccountCell row={row} side="COST" /> : unknown) },
    { key: 'used', header: '用在哪', minListWidth: 900, render: (row) => usedText(row) || <Quiet>没在用</Quiet> },
    ...(onAct && rows.some((row) => row.gaps.length || !row.name) ? [{ key: 'next', header: '怎么办', minListWidth: 480, render: next }] : []),
  ];
  return (
    <Book
      {...table}
      page={{ name: 'codes', conditions: {}, answer: read.answer, retry: read.retry, rows: paged.rows, pagination: paged.pagination }}
      hint={codesHint}
      keyOf={({ code }) => code}
      columns={columns}
      queue
      extra={terms === 'missed' && read.answer?.kind === 'outcome' ? <ReadAgain what="归类和科目" retry={onTerms} /> : null}
      narrowed={narrowed}
      onClear={onClear}
      noMatch={terms !== 'read' && (place.task || blind) ? `${unread}，读到了才知道有没有` : place.task ? '这一队里没有匹配的' : '没有匹配的费用代码'}
      empty={
        place.task || blind
          ? { ...(terms === 'read' && place.task ? empties[place.task] : { title: unread, text: place.task ? '读到了才知道有没有要办的。' : '读到了才知道有哪几个。' }), action: { label: '看全部费用代码', onClick: onAll } }
          : { title: '还没有费用代码', text: hands ? '从行业参考库里勾本公司要收、要付的，名称可以先改；参考库里没有的自己登。' : '费用代码由财务登在这里，登了价格表和仓储方案才能选。', ...(hands ? { action: { label: '从参考库加', onClick: onLibrary } } : {}) }
      }
      menuOf={(row) => ({ copies: [{ label: '代码', value: row.code }, ...(row.name ? [{ label: '名称', value: row.name }] : [])], steps: [] })}
    />
  );
}
const empties = {
  sort: { title: '没有要归类的', text: '在用的费用代码都归进费用项目了。' },
  repick: { title: '没有要改选科目的', text: '费用代码选着的，都是在用的末级科目。' },
  accounts: { title: '没有缺科目的', text: '在用的费用代码，收付两头要的科目都选了。' },
} as const;
