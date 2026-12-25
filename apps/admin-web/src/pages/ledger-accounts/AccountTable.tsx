import { useEffect } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import type { WorkbenchColumn } from '../../templates';
import { balanceDirectionLabels, ledgerAccountCategoryLabels } from '../../vocabulary/ledger-account-templates';
import type { ApiResult } from '../catalogue-api';
import { bookOf, type BookProps } from '../operations/book';
import { Act, Quiet, TwoLines } from '../operations/node-ops-parts';
import { usePaged } from '../operations/use-paged';
import { ReadAgain } from '../shipment-request/label-fields';
import { accountsPage, type AccountPlace } from './accounts-address';
import { toRepick, usesOf, usesText, usesTitle, type Account, type BooksRead, type Shown } from './accounts-words';

// 会计科目按上下级摆成一棵树：谁记在上面，记不了的去改选。点一行开右栏。

const { Book } = bookOf({ page: accountsPage, prefix: 'ledger-accounts', endpoint: 'GET /settlement-parameters' });
export const accountsHint = '搜编码、名称…';

export function AccountTable({ rows, read, books, onBooks, folded, onFold, place, narrowed, nameOf, hands, onRepick, onAll, onClear, onTemplate, ...table }: BookProps & {
  rows: readonly Shown[];
  read: { answer: ApiResult<unknown> | null; retry: () => void };
  books: BooksRead;
  /** 账套没读到时再读一次。 */
  onBooks: () => void;
  folded: ReadonlySet<string>;
  onFold: (code: string) => void;
  place: AccountPlace;
  narrowed: boolean;
  nameOf: (entity: string) => string;
  hands: boolean;
  /** 只能看的人不给。 */
  onRepick?: (row: Account) => void;
  onAll: () => void;
  onClear: () => void;
  onTemplate: () => void;
}) {
  const looking = !!table.search.trim() || place.repick;
  const paged = usePaged(rows, 200, `${table.search}/${JSON.stringify(place)}`);
  // 点名打开的那一个不在眼前这一页的，翻过去。
  const at = rows.findIndex(({ code }) => code === table.picked);
  useEffect(() => {
    if (at >= 0) paged.showRow(at);
  }, [table.picked, at >= 0]);
  const columns: WorkbenchColumn<Shown>[] = [
    {
      key: 'account',
      header: '科目',
      render: ({ code, name, level, childCount, active, beside }) => {
        const Icon = folded.has(code) && !looking ? ChevronRight : ChevronDown;
        return (
          <span className="flex min-w-0 items-center gap-1.5" style={{ paddingLeft: level * 20 }}>
            {childCount && !looking ? (
              <button type="button" className="-ml-0.5 shrink-0 rounded text-idpxyz-breadcrumb hover:text-idpxyz-textBright" aria-expanded={!folded.has(code)} aria-label={`${folded.has(code) ? '展开' : '收起'} ${code} 的明细`} onClick={(event) => (event.stopPropagation(), onFold(code))}>
                <Icon aria-hidden className="h-4 w-4" />
              </button>
            ) : (
              <span aria-hidden className="w-3.5 shrink-0" />
            )}
            <span className={`shrink-0 font-mono tabular-nums ${beside || !active ? 'text-idpxyz-breadcrumb' : 'text-idpxyz-textBright'}`}>{code}</span>
            <span className={`min-w-0 break-words ${beside || !active ? 'text-idpxyz-breadcrumb' : 'text-idpxyz-textBright'}`}>{name}</span>
            {active ? null : <StatusPill label="停用了" tone="muted" />}
          </span>
        );
      },
    },
    { key: 'kind', header: '类别', minListWidth: 620, render: ({ category }) => <span className="whitespace-nowrap">{ledgerAccountCategoryLabels[category]}</span> },
    { key: 'direction', header: '余额方向', minListWidth: 740, render: ({ direction }) => balanceDirectionLabels[direction] },
    {
      key: 'uses',
      header: '谁记在这里',
      minListWidth: 460,
      render: (row) => {
        if (!usesOf(row) && books !== 'read') return <Quiet title={books === 'reading' ? '各家公司的账套还在读' : '各家公司的账套没有读到，有没有账套选着它还不知道'}>{books === 'reading' ? '在读…' : '还不知道'}</Quiet>;
        if (!usesOf(row)) return row.childCount ? <Quiet title="凭证只记在末级科目上">记在明细上</Quiet> : <Quiet>还没有</Quiet>;
        return <TwoLines first={<span className="break-words">{usesText(row)}</span>} title={usesTitle(row, nameOf)} second={toRepick(row) ? <span className="text-idpxyz-danger">{row.active ? '下面有了明细，凭证记不到它上面了' : '停用了，凭证记不到它上面了'}</span> : undefined} />;
      },
    },
    ...(onRepick && rows.some(toRepick) ? [{ key: 'next', header: '怎么办', minListWidth: 560, render: (row: Shown) => (toRepick(row) ? <Act label="去改选" title="给记在它上面的改选一个在用的末级科目" run={() => onRepick(row)} /> : null) }] : []),
  ];
  return (
    <Book
      {...table}
      page={{ name: 'tree', conditions: {}, answer: read.answer, retry: read.retry, rows: paged.rows, pagination: paged.pagination }}
      hint={accountsHint}
      keyOf={({ code }) => code}
      columns={columns}
      queue
      extra={books === 'missed' && read.answer?.kind === 'outcome' ? <ReadAgain what="各家公司的账套" retry={onBooks} /> : null}
      narrowed={narrowed}
      onClear={onClear}
      noMatch={place.repick ? '这一队里没有匹配的' : '没有匹配的科目'}
      empty={
        place.repick
          ? { ...(books === 'read' ? { title: '没有要改选的', text: '费用代码与账套选着的，都是在用的末级科目。' } : { title: '费用代码没有要改选的', text: books === 'reading' ? '各家公司的账套还在读，读到了才知道它们有没有要改选的。' : '各家公司的账套没有读到，它们有没有要改选的还不知道。' }), action: { label: '看全部科目', onClick: onAll } }
          : { title: '还没有会计科目', text: hands ? '照公司执行的会计准则从模板里勾一套，再照财务系统改名称、加明细。编码要与财务系统里的一字不差，凭证才导得进去。' : '科目由财务照财务系统登在这里，登了才能给费用代码选。', ...(hands ? { action: { label: '从准则模板采用', onClick: onTemplate } } : {}) }
      }
      menuOf={(row) => ({ copies: [{ label: '编码', value: row.code }, { label: '名称', value: row.name }], steps: [] })}
    />
  );
}
