import type { WorkbenchColumn } from '../../templates';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { bookOf, type BookProps } from '../operations/book';
import { Act, Quiet, TwoLines } from '../operations/node-ops-parts';
import { usePaged } from '../operations/use-paged';
import { ReadAgain } from '../shipment-request/label-fields';
import { vouchersHash } from '../vouchers/vouchers-address';
import { ledgerBooksPage, type BookPlace } from './ledger-books-address';
import { fileLabels, fixText, gapNotes, kindsText, toFix, type Company } from './ledger-books-words';

// 账套设置的一张表：一行一家公司，用什么币记账、由这里出哪几种凭证、科目缺不缺。点一行开右栏。

const { Book } = bookOf({ page: ledgerBooksPage, prefix: 'ledger-books', endpoint: 'GET /settlement-ledger-books' });
export const booksHint = '搜公司名称、编号…';
const go = (href: string) => () => {
  window.location.hash = href;
};
/** 会计科目读到没有：还在读和问了没答上来，说法不一样。 */
export type AccountsRead = 'read' | 'reading' | 'missed';

export function BookTable({ rows, read, accounts, onAccounts, place, onAct, onAll, onClear, ...table }: BookProps & {
  rows: readonly Company[];
  read: { answer: ApiResult<unknown> | null; retry: () => void };
  accounts: AccountsRead;
  onAccounts: () => void;
  place: BookPlace;
  /** 只能看的人不给。 */
  onAct?: (kind: 'setup' | 'accounts', row: Company) => void;
  onAll: () => void;
  onClear: () => void;
}) {
  const { rows: page, pagination } = usePaged(rows, 100, JSON.stringify([place, table.search]));
  const { task, set } = place;
  const columns: WorkbenchColumn<Company>[] = [
    { key: 'name', header: '公司主体', render: ({ id, name }) => <TwoLines first={<span className="text-idpxyz-textBright">{name}</span>} second={name === id ? undefined : <span className="font-mono">{id}</span>} /> },
    { key: 'basics', header: '怎么记账', minListWidth: 420, render: ({ book }) => (book ? <span className="whitespace-nowrap">{`${book.bookCurrency} 记账，凭证字「${book.voucherWord}」`}</span> : <Quiet>还没设</Quiet>) },
    { key: 'kinds', header: '由这里出的凭证', minListWidth: 640, render: ({ book }) => (book ? kindsText(book.kinds) : null) },
    {
      key: 'accounts',
      header: '科目',
      minListWidth: 520,
      render: (row) => {
        if (!row.book) return null;
        if (toFix(row)) return <span className="text-idpxyz-danger">{fixText(row)}</span>;
        const notes = gapNotes(row.book);
        if (accounts !== 'read') return <Quiet>{accounts === 'reading' ? '在读…' : '没读到'}</Quiet>;
        return notes.length ? <TwoLines first="常用的选齐了" second={notes.join('；')} title={notes.join('；')} /> : '选齐了';
      },
    },
    {
      key: 'layouts',
      header: '导入文件的版式',
      minListWidth: 900,
      render: ({ book }) => (book?.layouts[0] ? <TwoLines first={book.layouts[0].name} second={[fileLabels[book.layouts[0].file], book.layouts.length > 1 ? `共 ${book.layouts.length} 套，默认用这套` : ''].filter(Boolean).join('，')} /> : null),
    },
    { key: 'at', header: '最近改的', minListWidth: 1060, render: ({ book }) => (book ? <span className="whitespace-nowrap text-idpxyz-breadcrumb">{formatInstant(book.registeredAt, { precision: 'minute' })}</span> : null) },
    ...(onAct
      ? [
          {
            key: 'next',
            header: '怎么办',
            render: (row: Company) =>
              !row.book ? <Act label="设账套" title="设好本位币、科目和导入文件的版式，才编得出凭证" run={() => onAct('setup', row)} /> : toFix(row) && accounts === 'read' ? <Act label="去选科目" title={fixText(row)} run={() => onAct('accounts', row)} /> : <Act label="出凭证" title="看这家公司能出哪些凭证" run={go(vouchersHash({ entity: row.id }))} />,
          },
        ]
      : []),
  ];
  return (
    <Book
      {...table}
      page={{ name: 'companies', conditions: {}, answer: read.answer, retry: read.retry, rows: page, pagination }}
      hint={booksHint}
      keyOf={({ id }) => id}
      columns={columns}
      queue
      narrowed={!!set}
      extra={accounts === 'missed' ? <ReadAgain what="会计科目" retry={onAccounts} /> : null}
      onClear={onClear}
      noMatch={task ? '这一队里没有匹配的' : '没有匹配的公司'}
      empty={
        !task
          ? { title: '还没有公司主体', text: '账套按公司各设各的，先把公司登上。', action: { label: '去公司主体', onClick: go('#/group-legal-entities') } }
          : accounts === 'read'
            ? { title: '没有要补的', text: '设好的账套，要出的凭证用得到的科目都选了，也都还能用。', action: { label: '看全部公司', onClick: onAll } }
            : { title: accounts === 'reading' ? '会计科目还在读' : '会计科目没有读到', text: '读到了才知道选着的科目还能不能用。', action: { label: '看全部公司', onClick: onAll } }
      }
      menuOf={({ id, book }) => ({ copies: [{ label: '公司编号', value: id }], steps: book ? [{ label: '出凭证', run: go(vouchersHash({ entity: id })) }] : [] })}
    />
  );
}
