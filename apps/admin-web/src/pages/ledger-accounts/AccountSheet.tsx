import { BookMarked } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { balanceDirectionLabels, ledgerAccountCategoryLabels } from '../../vocabulary/ledger-account-templates';
import { chargeCodeWithCode } from '../../vocabulary/status';
import { Frame, Part, type SheetAction } from '../customs/CustomsSheets';
import { formatInstant } from '../moment';
import { Facts } from '../operations/TransportSheets';
import { linkClass } from '../party/party-workspace-parts';
import { ledgerSideLabels } from '../settlement/ledger-accounts';
import { ledgerBooksHash } from '../ledger-books/ledger-books-address';
import { Note } from '../shipment-request/shipment-fields';
import { toRepick, usesOf, type Account, type BooksRead } from './accounts-words';

// 右栏：一个科目是什么、谁记在它上面、下面有哪些明细。

const Open = ({ row, onOpen }: { row: Account; onOpen: (code: string) => void }) => (
  <button type="button" className={`${linkClass} !whitespace-normal text-left`} onClick={() => onOpen(row.code)}>
    {`${row.code} ${row.name}`}
  </button>
);

export function AccountSheet({ row, rows, booksRead, nameOf, actions, onOpen, onClose }: { row: Account; rows: readonly Account[]; booksRead: BooksRead; nameOf: (entity: string) => string; actions: readonly SheetAction[]; onOpen: (code: string) => void; onClose: () => void }) {
  const { code, name, fullName, category, direction, parent, active, registeredAt, chargeCodes, books, childCount } = row;
  const above = rows.find((each) => each.code === parent);
  const details = rows.filter((each) => each.parent === code);
  return (
    <Frame icon={BookMarked} title={`${code} ${name}`} intro={fullName === name ? ledgerAccountCategoryLabels[category] : fullName} actions={actions} onClose={onClose}>
      {active ? null : <StatusPill label="停用了" tone="muted" />}
      {toRepick(row) ? <Note>{`${active ? '它下面有了明细，凭证只记到明细上' : '它停用了'}。还记在它上面的要改选，不然用到它们的业务出不了凭证。`}</Note> : null}
      <Part title="科目">
        <Facts
          rows={[
            ['类别', ledgerAccountCategoryLabels[category]],
            ['余额方向', balanceDirectionLabels[direction]],
            ['上级', above ? <Open row={above} onOpen={onOpen} /> : ''],
            ['最近登记', registeredAt ? formatInstant(registeredAt, { precision: 'minute' }) : ''],
          ]}
        />
      </Part>
      <Part title="谁记在这里">
        {usesOf(row) ? (
          <ul aria-label="谁记在这里" className="space-y-1.5">
            {chargeCodes.map(({ chargeCode, side }) => (
              <li key={`${side}/${chargeCode}`} className="flex items-start justify-between gap-3">
                <span className="min-w-0 break-words text-idpxyz-textBright">{chargeCodeWithCode(chargeCode)}</span>
                <span className="shrink-0 text-idpxyz-breadcrumb">{ledgerSideLabels[side]}</span>
              </li>
            ))}
            {books.map(({ entity, what }) => (
              <li key={`${entity}/${what}`} className="flex items-start justify-between gap-3">
                <a className={`${linkClass} !whitespace-normal`} href={ledgerBooksHash(entity)}>
                  {`${nameOf(entity)}的账套`}
                </a>
                <span className="text-right text-idpxyz-breadcrumb">{what}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-idpxyz-breadcrumb">{childCount ? '凭证只记在末级科目上，看它的明细。' : booksRead === 'read' ? '还没有费用代码或账套记在这里。' : '还没有费用代码记在这里。'}</p>
        )}
        {booksRead === 'read' ? null : <p className="text-idpxyz-breadcrumb">{booksRead === 'reading' ? '各家公司的账套还在读…' : '各家公司的账套这次没有读到，有没有账套选着它还不知道。'}</p>}
      </Part>
      {details.length ? (
        <Part title={`明细 ${details.length} 个`}>
          <ul aria-label="明细" className="space-y-1.5">
            {details.map((each) => (
              <li key={each.code} className="flex items-start justify-between gap-3">
                <Open row={each} onOpen={onOpen} />
                {each.active ? null : <StatusPill label="停用了" tone="muted" />}
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
    </Frame>
  );
}
