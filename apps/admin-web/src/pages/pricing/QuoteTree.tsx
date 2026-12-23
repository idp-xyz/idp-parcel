// 「报价发出」左边那一棵：按客户分，一条报价一行，看得到报的哪张价、到哪天、还差哪一步。
import { StatusPill } from '../../components/StatusPill';
import { dayText } from '../party/party-network';
import { Logo, Two } from '../party/party-workspace-parts';
import { Quiet, WorkspaceTree, type LineLook, type NextStep, type TreeColumn, type TreeStage } from '../party/WorkspaceTree';
import { priceWords, type QuoteRow } from './quote-book';
import { quotationValidityText, quoteStandingOf } from './quotation-reading';

const columnsAt = (width: number): TreeColumn[] => [
  { key: 'state', header: '到哪一步', width: width >= 1000 ? 270 : width >= 720 ? 215 : width >= 580 ? 200 : 150 },
  ...(width >= 780 ? [{ key: 'period', header: '有效期', width: 176 }] : []),
  ...(width >= 960 ? [{ key: 'sent', header: '发出', width: 150 }] : []),
];

export function QuoteTree({
  rows,
  count,
  width,
  asOf,
  scopeName,
  person,
  nextOf,
  verdictAt,
  ...rest
}: TreeStage & {
  rows: readonly QuoteRow[];
  count: number;
  width: number;
  asOf: string;
  current: string | null;
  selected: string | null;
  scopeName: (scope: string) => string;
  person: (reference: string) => string;
  nextOf: (row: QuoteRow) => NextStep | null;
  /** 正拖着一张售价卡压在这家客户身上。 */
  verdictAt: (customerKey: string) => string | undefined;
  onPick: (row: QuoteRow) => void;
  onToggle: (row: QuoteRow) => void;
  onMenu: (row: QuoteRow, x: number, y: number) => void;
}) {
  const look = (row: QuoteRow): LineLook => {
    const { customer } = row;
    const base = { marks: { 'data-place': customer.key } as const, selectable: true, next: nextOf(row) };
    if (row.kind === 'customer') {
      return {
        ...base,
        kind: 'customer',
        folds: true,
        drop: verdictAt(customer.key),
        name: (
          <span className="flex min-w-0 items-center gap-2">
            <Logo of={customer.unit ?? { short: customer.name }} />
            <b className="truncate font-semibold text-idpxyz-textBright" title={customer.name}>
              {customer.unit?.short ?? customer.name}
            </b>
          </span>
        ),
        words: <Quiet>{customer.unit?.status === 'REGISTERED' ? `客户资料 ${dayText(customer.unit.row.effectiveFrom)} 起生效` : priceWords(customer)}</Quiet>,
      };
    }
    const { item, scope } = row.line;
    const standing = quoteStandingOf(row.line, asOf);
    return {
      ...base,
      kind: 'agreement',
      name: <Two first={`${item.planId} ${item.planVersion}`} second={scope ? scopeName(scope) : item.quotationId} />,
      cell: (column) => {
        if (column === 'period') return <Quiet>{quotationValidityText(item.validFrom, item.validUntil)}</Quiet>;
        if (column === 'sent') return <Two first={person(item.sender)} second={dayText(item.sentAt)} />;
        return (
          <span className="flex min-w-0 flex-col items-start gap-0.5" title={standing.note || undefined}>
            <StatusPill label={standing.label} tone={standing.tone} />
            {standing.note ? <span className="block max-w-full truncate type-caption leading-4 text-idpxyz-breadcrumb">{standing.note}</span> : null}
          </span>
        );
      },
    };
  };
  return (
    <WorkspaceTree
      {...rest}
      label="各客户的报价"
      nameWidth={230}
      endWidth={104}
      heading={
        <>
          客户和价格
          {count ? <span className="whitespace-nowrap text-idpxyz-text">{count} 条报价</span> : null}
        </>
      }
      rows={rows}
      columns={columnsAt(width)}
      look={look}
    />
  );
}
