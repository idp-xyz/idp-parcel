import type { ReactNode } from 'react';
import { ClipboardCheck, FileText, WalletCards } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { accountPill, basisName, contractPill, contractWaiting, customerNote, signedBy, untilOf, waivesControl, type AccountNode, type ContractLine, type CustomerCover, type CustomerRow, type Lifted, type Pill } from './customer-cover';
import { dayText, untilText } from './party-network';
import { Logo, Two } from './party-workspace-parts';
import { companyShort } from './settlement-cover';
import type { CustomerDrag } from './use-customer-drag';
import { Pair, Quiet, WorkspaceTree, type LineLook, type NextStep, type TreeColumn, type TreeStage } from './WorkspaceTree';

type ColumnKey = 'what' | 'period' | 'state';
/** 左栏多宽摆几列：状态永远在，差什么写在那一格。 */
const columnsAt = (width: number): (TreeColumn & { key: ColumnKey })[] => [
  ...(width >= 780 ? [{ key: 'what' as const, header: '公司与约定', width: width >= 1080 ? 210 : 168 }] : []),
  ...(width >= 940 ? [{ key: 'period' as const, header: '有效期', width: 150 }] : []),
  { key: 'state', header: '状态', width: width >= 1080 ? 300 : 220 },
];

/** 能拿起来照着办的：一份发布过的合同，或一个账户登好的接单依据。 */
const liftedOf = (row: CustomerRow): { source: Lifted; label: string } | null =>
  row.kind === 'contract' && row.line.record
    ? { source: { contract: row.line.key }, label: `合同 ${row.line.key}` }
    : row.kind === 'basis'
      ? { source: { basis: row.node.key }, label: `${row.node.key} 的接单依据` }
      : null;
const accountOf = (row: CustomerRow) => (row.kind === 'customer' ? undefined : row.node?.key);

/** 合同要不要在接单前做财务控制，和向客户按什么价收。 */
function controlWords(line: ContractLine): string {
  if (!line.control) return '';
  return waivesControl(line) ? '接单前不做财务控制' : '接单前做财务控制';
}
function priceWords(line: ContractLine): string {
  const arranged = line.record?.sellPriceArrangement;
  if (!arranged) return '';
  return arranged.sources?.length ? `按 ${arranged.sources.map((s) => s.pricingScope).join('、')} 计价` : '不计价';
}

export function CustomerTree({
  cover,
  rows,
  count,
  width,
  mayWrite,
  drag,
  scopeName,
  nextOf,
  ...rest
}: TreeStage & {
  cover: CustomerCover;
  rows: readonly CustomerRow[];
  /** 列出几家客户，收着的也算。 */
  count: number;
  width: number;
  current: string | null;
  selected: string | null;
  mayWrite: boolean;
  drag: CustomerDrag;
  scopeName: (scope: string) => string;
  nextOf: (row: CustomerRow) => NextStep | null;
  onPick: (row: CustomerRow) => void;
  onToggle: (row: CustomerRow) => void;
  onMenu: (row: CustomerRow, x: number, y: number) => void;
}) {
  const columns = columnsAt(width);
  const held = drag.view && JSON.stringify(drag.view.source);
  const look = (row: CustomerRow): LineLook => {
    const lift = mayWrite && drag.able ? liftedOf(row) : null;
    const account = accountOf(row);
    const verdict = drag.view && account ? drag.verdictAt(account) : null;
    return {
      kind: row.kind === 'customer' ? 'group' : row.kind,
      marks: { 'data-account': account, 'data-past': (row.kind === 'account' ? row.node.state === 'stopped' : row.kind === 'contract' && row.line.state === 'gone') ? 'true' : undefined },
      selectable: row.kind !== 'customer',
      folds: row.kind === 'account',
      lift: lift ? { start: (e) => drag.start(e, lift.source, lift.label), held: held === JSON.stringify(lift.source) } : undefined,
      drop: !drag.view ? undefined : row.kind === 'customer' ? 'no' : verdict ? verdict.tone + (drag.view.over === account ? ' over' : '') : undefined,
      name: <Name row={row} scopeName={scopeName} />,
      ...(row.kind === 'customer' ? { words: <Quiet>{customerNote(row.customer)}</Quiet> } : { cell: (column: string) => <Cell {...{ cover, row, scopeName }} column={column as ColumnKey} narrow={columns.length === 1} /> }),
      next: nextOf(row),
    };
  };
  return (
    <WorkspaceTree
      {...rest}
      label="客户、账户与合同"
      className="cc-tree"
      heading={
        <>
          客户、账户与合同
          {count ? <span className="whitespace-nowrap text-idpxyz-text">{count} 家</span> : null}
        </>
      }
      {...{ rows, columns, look }}
    />
  );
}

const Mark = ({ icon: Icon }: { icon: typeof FileText }) => (
  <span aria-hidden className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-idpxyz-hover text-idpxyz-breadcrumb">
    <Icon className="h-3.5 w-3.5" />
  </span>
);
function Name({ row, scopeName }: { row: CustomerRow; scopeName: (scope: string) => string }) {
  if (row.kind === 'customer') {
    const { customer } = row;
    return (
      <>
        {customer.id ? <Logo of={customer.unit ?? { short: customer.short }} /> : <Mark icon={FileText} />}
        <Two first={<b className="font-semibold">{customer.name}</b>} second={[customer.id !== customer.name ? customer.id : '', customer.short !== customer.name ? customer.short : ''].filter(Boolean).join(' · ')} title={customer.name} />
      </>
    );
  }
  if (row.kind === 'account')
    return (
      <>
        <Mark icon={WalletCards} />
        <Two first={row.node.key} second="客户账户" title={row.node.key} />
      </>
    );
  if (row.kind === 'basis')
    return (
      <>
        <Mark icon={ClipboardCheck} />
        <Two first="接单依据" second={`第 ${row.basis.version.version} 版`} />
      </>
    );
  const { line } = row;
  const version = line.record?.version ?? line.draft?.version ?? '';
  const scope = scopeName(line.record?.scope ?? line.draft?.scope ?? '');
  return (
    <>
      <Mark icon={FileText} />
      <Two
        first={
          <>
            {line.key} <span className="text-idpxyz-breadcrumb">{version}</span>
          </>
        }
        second={scope}
        title={[line.key, version, scope].filter(Boolean).join(' ')}
      />
    </>
  );
}

const State = ({ pill, why, title }: { pill?: Pill; why?: string; title?: string }) => (
  <span className="flex min-w-0 flex-col items-start gap-0.5" title={title || why || undefined}>
    {pill ? <StatusPill label={pill.label} tone={pill.tone} /> : null}
    {why ? <span className="block max-w-full truncate type-caption leading-4 text-idpxyz-breadcrumb">{why}</span> : null}
  </span>
);
function Cell({ cover: { book }, row, column, narrow, scopeName }: { cover: CustomerCover; row: Exclude<CustomerRow, { kind: 'customer' }>; column: ColumnKey; narrow: boolean; scopeName: (scope: string) => string }): ReactNode {
  if (row.kind === 'account') return <AccountCell {...{ column, narrow }} node={row.node} by={signedBy(book, row.node)} />;
  if (row.kind === 'basis') {
    const { version, next } = row.basis;
    const needed = version.requiredBases;
    if (column === 'what') return <Pair first={companyShort(book, version.legalEntity)} second={scopeName(version.scope)} />;
    if (column === 'period') return version.effectiveFrom ? <Pair first={`${dayText(version.effectiveFrom)} 起`} /> : <Quiet>一直用着</Quiet>;
    return <State why={[`要找齐 ${needed.length} 种`, next?.effectiveFrom ? `${dayText(next.effectiveFrom)} 起换第 ${next.version} 版` : ''].filter(Boolean).join('，')} title={needed.map(basisName).join('、')} />;
  }
  const { line } = row;
  const { record, draft } = line;
  if (column === 'what') {
    const [control, price] = [controlWords(line), priceWords(line)];
    return control || price ? <Pair first={control || price} second={control ? price : ''} title={[control, price].filter(Boolean).join('\n')} /> : <Quiet>—</Quiet>;
  }
  if (column === 'period') {
    const from = record?.effectiveStartsAt ?? draft?.effectiveStartsAt;
    return from ? <Pair first={record ? untilOf(line) : untilText(draft?.effectiveEndsAt)} second={`${dayText(from)} 起`} /> : <Quiet>—</Quiet>;
  }
  return <State pill={contractPill(line)} why={line.why || contractWaiting(line)} />;
}
function AccountCell({ node, by, column, narrow }: { node: AccountNode; by: string; column: ColumnKey; narrow: boolean }) {
  if (column === 'what') return by ? <Pair first={by} second="接它的单" /> : <Quiet>—</Quiet>;
  if (column === 'period') return node.state === 'stopped' ? <Pair first={node.account.deactivatedAt ? `${dayText(node.account.deactivatedAt)} 停用` : '已停用'} /> : <Pair first={`${dayText(node.account.effectiveFrom)} 起`} />;
  return <State pill={accountPill(node)} why={node.state === 'waiting' ? `${dayText(node.account.effectiveFrom)} 起可以下单` : node.why || (narrow ? by : '')} />;
}
