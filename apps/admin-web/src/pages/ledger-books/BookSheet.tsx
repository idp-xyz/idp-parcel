import { useState, type ReactNode } from 'react';
import { BookCopy } from 'lucide-react';
import { Frame, type SheetAction } from '../customs/CustomsSheets';
import { zoneWords } from '../document-numbering/rows';
import { accountHash } from '../ledger-accounts/accounts-address';
import { formatInstant } from '../moment';
import { Quiet } from '../operations/node-ops-parts';
import { Facts } from '../operations/TransportSheets';
import { linkClass } from '../party/party-workspace-parts';
import { currencyLabel } from '../refdata-names';
import { feeItemWithCode } from '../settlement/fee-item-names';
import { layoutFieldLabels, type VoucherLayout } from '../../vocabulary/voucher-layouts';
import type { LedgerAccountRow } from '../settlement/ledger-accounts';
import { Note } from '../shipment-request/shipment-fields';
import type { AccountsRead } from './BookTable';
import { accountText, accountTrouble, fileLabels, fixText, gapNotes, missingRoles, monthName, postingRoles, rolesFor, toFix, voucherKinds, type Company } from './ledger-books-words';

// 右栏：一家公司的账套现在怎么设的。每一段各改各的。

export type BookPart = 'basics' | 'kinds' | 'accounts' | 'rates';

function Section({ title, act, children }: { title: string; act?: { label: string; name: string; run: () => void }; children: ReactNode }) {
  return (
    <section className="space-y-2" aria-label={title}>
      <h3 className="flex items-baseline justify-between gap-3 type-value font-semibold text-idpxyz-textBright">
        {title}
        {act ? (
          <button type="button" className={`${linkClass} type-body font-normal`} aria-label={act.name} onClick={act.run}>
            {act.label}
          </button>
        ) : null}
      </h3>
      {children}
    </section>
  );
}

const dateWords: Readonly<Record<VoucherLayout['dateFormat'], string>> = { 'YYYY-MM-DD': '2026-12-05', 'YYYY/M/D': '2026/12/5', YYYYMMDD: '20261205' };
/** 一套版式的全部内容：只能看的人对着财务系统的模板核，也要看得到每一列。 */
const LayoutFacts = ({ layout: { name, file, encoding, separator, preamble, headerless, sheet, dateFormat, entryFromZero, currencyWords, columns } }: { layout: VoucherLayout }) => (
  <div role="group" aria-label={`版式「${name}」的内容`} className="mt-1.5 space-y-2 rounded-lg border border-idpxyz-border px-3 py-2.5">
    <Facts
      rows={[
        ...(file === 'XLSX' ? [['工作表名', sheet || '凭证'] as const] : [['文件编码', encoding ?? '—'] as const, ['第一行先写', preamble || '没有'] as const, ['表头那一行', headerless ? '不写' : '写'] as const]),
        ...(file === 'TXT' ? [['两格之间', separator === 'TAB' ? '制表符' : '逗号'] as const] : []),
        ['日期写成', dateWords[dateFormat]],
        ['分录号从', entryFromZero ? '0 起' : '1 起'],
        ['币种写成', currencyWords?.length ? currencyWords.map(({ currency, word }) => `${currency} 写「${word}」`).join('，') : '三位代码'],
      ]}
    />
    <ol aria-label={`版式「${name}」的列`} className="space-y-1">
      {columns.map(({ header, field, constant }, at) => (
        <li key={at} className="grid grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1fr)] gap-x-2">
          <span className="text-right tabular-nums text-idpxyz-breadcrumb">{at + 1}</span>
          <span className="break-words text-idpxyz-textBright">{header || '—'}</span>
          <span className="break-words">{field === 'CONSTANT' ? `每行都写「${constant ?? ''}」` : layoutFieldLabels[field]}</span>
        </li>
      ))}
    </ol>
  </div>
);

export function BookSheet({ row, accounts, read, actions, onEdit, onLayout, onDrop, onClose }: {
  row: Company;
  accounts: readonly LedgerAccountRow[];
  read: AccountsRead;
  actions: readonly SheetAction[];
  /** 只能看的人不给。 */
  onEdit?: (part: BookPart) => void;
  onLayout?: (at: number | null) => void;
  onDrop?: (at: number) => void;
  onClose: () => void;
}) {
  const { id, name, book } = row;
  const [shown, setShown] = useState('');
  const intro = name === id ? '' : <span className="font-mono">{id}</span>;
  if (!book)
    return (
      <Frame icon={BookCopy} title={name} intro={intro} actions={actions} onClose={onClose}>
        <p>这家公司还没有账套设置，它的费用、应付和收付款编不出记账凭证。</p>
        <p className="text-idpxyz-breadcrumb">照它在用友、金蝶等财务系统里的那套账设：用什么币、哪几种凭证由这里出、记哪些科目、导入文件排成什么样。不从这里出凭证的公司不用设。</p>
      </Frame>
    );
  const edit = (part: BookPart, what: string, word = '改') => (onEdit ? { label: word, name: `${word}${what}`, run: () => onEdit(part) } : undefined);
  const account = (code: string): ReactNode => {
    const trouble = read === 'read' ? accountTrouble(accounts, code) : undefined;
    return (
      <span className="block">
        <a className={`${linkClass} !whitespace-normal`} href={accountHash(code)}>
          {accountText(accounts, code)}
        </a>
        {trouble ? <span className="block text-idpxyz-danger">{`${trouble}，要改选`}</span> : null}
      </span>
    );
  };
  const chosen = book.kinds.map(({ kind }) => kind);
  const used = rolesFor(chosen).map(({ role }) => role);
  const others = voucherKinds.filter(({ kind }) => !chosen.includes(kind)).map(({ label }) => label);
  const lacks = missingRoles(book).map(({ role }) => role);
  return (
    <Frame icon={BookCopy} title={name} intro={intro} actions={actions} onClose={onClose}>
      {toFix(row) ? <Note>{`${fixText(row)}。用到它们的业务出不了凭证。`}</Note> : null}
      <Section title="怎么记账" act={edit('basics', '记账口径')}>
        <Facts
          rows={[
            ['本位币', currencyLabel(book.bookCurrency)],
            ['时区', <span title={book.timezone}>{zoneWords(book.timezone)}</span>],
            ['凭证字', book.voucherWord],
            ['往来单位编码', book.externalSystem ? `用「${book.externalSystem}」里的` : '用这里的编号'],
          ]}
        />
      </Section>
      <Section title="由这里出的凭证" act={edit('kinds', '出哪几种凭证')}>
        <Facts rows={voucherKinds.flatMap(({ kind, label }) => { const from = book.kinds.find((each) => each.kind === kind)?.from; return from ? [[label, `从 ${monthName(from)}起`] as const] : []; })} />
        {others.length ? <p className="text-idpxyz-breadcrumb">{`${others.join('、')}不由这里出，在财务系统里记。`}</p> : null}
      </Section>
      <Section title="往来与银行记哪个科目" act={read === 'read' ? edit('accounts', '科目') : undefined}>
        <Facts
          rows={postingRoles
            .filter(({ role }) => used.includes(role) || book.postings.some((posting) => posting.role === role))
            .map(({ role, label, unset }) => {
              const mine = book.postings.filter((posting) => posting.role === role);
              return [
                label,
                <span key={role} className="block space-y-1">
                  {mine.map((posting) => (
                    <span key={`${posting.currency ?? ''}|${posting.fundsSource ?? ''}`} className="block">
                      {posting.currency || posting.fundsSource ? <span className="block type-caption text-idpxyz-breadcrumb">{[posting.fundsSource, posting.currency].filter(Boolean).join('、')}</span> : null}
                      {account(posting.account)}
                    </span>
                  ))}
                  {mine.length ? null : unset ? <Quiet>{unset}</Quiet> : lacks.includes(role) ? <span className="text-idpxyz-danger">没选</span> : <Quiet>没选</Quiet>}
                </span>,
              ] as const;
            })}
        />
        {gapNotes(book).map((note) => (
          <p key={note} className="text-idpxyz-breadcrumb">{`${note}。`}</p>
        ))}
        <p className="text-idpxyz-breadcrumb">
          收入和成本的科目在
          <a className={`${linkClass} mx-1`} href="#/charge-codes">
            费用代码
          </a>
          上选。
        </p>
        {read === 'missed' ? <p className="text-idpxyz-breadcrumb">会计科目这次没有读到，选着的还能不能用不知道。</p> : null}
      </Section>
      {book.feeItemCosts.length || chosen.includes('PAYABLE') ? (
        <Section title="人工登记的成本记哪个科目" act={read === 'read' ? edit('accounts', '人工登记的成本记哪个科目') : undefined}>
          {book.feeItemCosts.length ? <Facts rows={book.feeItemCosts.map(({ feeItem, account: code }) => [feeItemWithCode(feeItem), account(code)] as const)} /> : <p className="text-idpxyz-breadcrumb">还没有。凭供应商单据人工登记的成本没有费用代码，有这种成本时按费用项目选。</p>}
        </Section>
      ) : null}
      <Section title="外币用哪条汇率" act={edit('rates', '外币汇率')}>
        {book.rates.length ? (
          <Facts
            rows={book.rates.map(({ currency, series }) => [
              currencyLabel(currency),
              <a key={series} className={`${linkClass} !whitespace-normal`} href={`#/reference-series?q=${encodeURIComponent(series)}`}>
                {series}
              </a>,
            ] as const)}
          />
        ) : (
          <p className="text-idpxyz-breadcrumb">{`还没有。有不是 ${book.bookCurrency} 的业务时要选，不然那几条出不了凭证。`}</p>
        )}
      </Section>
      <Section title="导入文件的版式" act={onLayout && book.layouts.length < 10 ? { label: '加一套', name: '加一套版式', run: () => onLayout(null) } : undefined}>
        <ul aria-label="导入文件的版式" className="space-y-1.5">
          {book.layouts.map((layout, at) => {
            const { name: title, file, columns } = layout;
            return (
              <li key={title}>
                <div className="flex items-start justify-between gap-3">
                  <span className="min-w-0 break-words text-idpxyz-textBright">
                    {title}
                    <span className="block type-caption text-idpxyz-breadcrumb">{[fileLabels[file], `${columns.length} 列`, at === 0 && book.layouts.length > 1 ? '下载时默认用它' : ''].filter(Boolean).join('，')}</span>
                  </span>
                  <span className="flex shrink-0 gap-3">
                    {onLayout ? (
                      <button type="button" className={linkClass} aria-label={`改版式「${title}」`} onClick={() => onLayout(at)}>
                        改
                      </button>
                    ) : (
                      <button type="button" className={linkClass} aria-label={shown === title ? `收起版式「${title}」` : `看版式「${title}」的各列`} aria-expanded={shown === title} onClick={() => setShown(shown === title ? '' : title)}>
                        {shown === title ? '收起' : '看'}
                      </button>
                    )}
                    {onDrop && book.layouts.length > 1 ? (
                      <button type="button" className={linkClass} aria-label={`删掉版式「${title}」`} onClick={() => onDrop(at)}>
                        删掉
                      </button>
                    ) : null}
                  </span>
                </div>
                {shown === title ? <LayoutFacts layout={layout} /> : null}
              </li>
            );
          })}
        </ul>
      </Section>
      <p className="type-caption text-idpxyz-breadcrumb">{`第 ${book.revision} 版，${formatInstant(book.registeredAt, { precision: 'minute' })} 登记。改了以后，已经出的凭证不变；下载时的文件照改后的版式排。`}</p>
    </Frame>
  );
}
