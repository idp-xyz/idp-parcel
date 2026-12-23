import type { ReactNode } from 'react';
import { FileText } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { currencyLabel } from '../refdata-names';
import { dayText, untilText } from './party-network';
import { Logo, Two } from './party-workspace-parts';
import { companyShort, contractWords, customerNote, feePill, lacksTerms, methodName, methodOf, partyShort, waitingWords, type Cover, type CoverContract, type CoverRow, type Fee } from './settlement-cover';
import type { SettlementDrag } from './use-settlement-drag';
import { Pair, Quiet, toneText, WorkspaceTree, type LineLook, type NextStep, type TreeColumn, type TreeStage } from './WorkspaceTree';

type ColumnKey = 'method' | 'company' | 'period' | 'state';
/** 左栏多宽摆几列：怎么结永远在，它自己会写「还没定」。 */
const columnsAt = (width: number): (TreeColumn & { key: ColumnKey })[] => [
  { key: 'method', header: '怎么结', width: 132 },
  ...(width >= 960 ? [{ key: 'company' as const, header: '由哪家公司结', width: 136 }] : []),
  ...(width >= 760 ? [{ key: 'period' as const, header: '有效期', width: 156 }] : []),
  ...(width >= 620 ? [{ key: 'state' as const, header: '状态', width: width >= 1080 ? 250 : 190 }] : []),
];

/** 能拿起来照着定的：定好的一项，或有定好的几项的整份合同。 */
function liftOf(row: CoverRow) {
  if (row.kind === 'customer') return null;
  const feeKey = row.kind === 'fee' ? row.fee.key : undefined;
  return { source: { contractKey: row.contract.key, feeKey }, label: row.kind === 'fee' ? row.fee.chargeScope + (row.fee.term ? '，' + methodName(row.fee.term.record.method) : '') : `${row.contract.objectId} 定的几项` };
}
function dropTone(row: CoverRow, drag: SettlementDrag): string | undefined {
  if (!drag.view) return undefined;
  if (row.kind === 'customer') return 'no';
  const verdict = drag.verdictAt(row.contract.key);
  return verdict ? verdict.tone + (drag.view.over === row.contract.key ? ' over' : '') : undefined;
}

export function SettlementTree({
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
  cover: Cover;
  rows: readonly CoverRow[];
  /** 列出几家客户，收着的也算。 */
  count: number;
  width: number;
  current: string | null;
  selected: string | null;
  mayWrite: boolean;
  drag: SettlementDrag;
  scopeName: (scope: string) => string;
  nextOf: (row: CoverRow) => NextStep | null;
  onPick: (row: CoverRow) => void;
  onToggle: (row: CoverRow) => void;
  onMenu: (row: CoverRow, x: number, y: number) => void;
}) {
  const columns = columnsAt(width);
  const look = (row: CoverRow): LineLook => {
    const lift = mayWrite && drag.lifts(row) ? liftOf(row) : null;
    const held = drag.view?.source;
    return {
      kind: row.kind === 'customer' ? 'group' : row.kind,
      marks: {
        'data-contract': row.kind === 'customer' ? undefined : row.contract.key,
        'data-past': (row.kind === 'contract' ? row.contract.stage === 'past' : row.kind === 'fee' && row.fee.state === 'gone') ? 'true' : undefined,
      },
      selectable: row.kind !== 'customer',
      folds: row.kind === 'contract',
      lift: lift ? { start: (e) => drag.start(e, lift.source, lift.label), held: held?.contractKey === lift.source.contractKey && held.feeKey === lift.source.feeKey } : undefined,
      drop: dropTone(row, drag),
      name: <Name row={row} scopeName={scopeName} />,
      ...(row.kind === 'fee' ? { cell: (column: string) => <FeeCell {...{ cover, columns }} fee={row.fee} contract={row.contract} column={column as ColumnKey} /> } : { words: <Words row={row} /> }),
      next: nextOf(row),
    };
  };
  return (
    <WorkspaceTree
      {...rest}
      label="各客户怎么结"
      className="st-tree"
      heading={
        <>
          客户、合同与费用
          {count ? <span className="whitespace-nowrap text-idpxyz-text">{count} 家</span> : null}
        </>
      }
      {...{ rows, columns, look }}
    />
  );
}

function Name({ row, scopeName }: { row: CoverRow; scopeName: (scope: string) => string }) {
  if (row.kind === 'customer') {
    const { customer } = row;
    return (
      <>
        <Logo of={customer.unit ?? { short: customer.short }} />
        <Two first={<b className="font-semibold">{customer.name}</b>} second={customer.unit ? [customer.id, customer.short !== customer.name ? customer.short : ''].filter(Boolean).join(' · ') : ''} title={customer.name} />
      </>
    );
  }
  if (row.kind === 'contract') {
    const { contract } = row;
    const scope = contract.record ? scopeName(contract.record.scope) : '合同册上查不到';
    return (
      <>
        <span aria-hidden className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-idpxyz-hover text-idpxyz-breadcrumb">
          <FileText className="h-3.5 w-3.5" />
        </span>
        <Two
          first={
            <>
              {contract.objectId} <span className="text-idpxyz-breadcrumb">{contract.version}</span>
            </>
          }
          second={scope}
          title={[contract.objectId, contract.version, scope].filter(Boolean).join(' ')}
        />
      </>
    );
  }
  const { fee } = row;
  const code = fee.term ? `${fee.term.record.objectId} ${fee.term.record.version}` : fee.draft ? `${fee.draft.objectId} ${fee.draft.version}` : '';
  return <Two first={fee.chargeScope} second={code} title={[fee.chargeScope, code].filter(Boolean).join('\n')} />;
}

/** 客户与合同那两行不分列，一句话说到哪了。 */
function Words({ row }: { row: Exclude<CoverRow, { kind: 'fee' }> }) {
  if (row.kind === 'customer') return <Quiet>{customerNote(row.customer)}</Quiet>;
  const { contract } = row;
  const { record } = contract;
  const stage = { now: '', later: '还没开始', past: '已结束', unlisted: '' }[contract.stage];
  const text = [stage, contract.stage === 'past' ? '' : contractWords(contract), record ? `合同${contract.stage === 'later' ? dayText(record.effectiveStartsAt) + ' 起，' : ''}${untilOf(contract)}` : ''].filter(Boolean).join(' · ');
  return (
    <span className={'block truncate ' + (lacksTerms(contract) ? 'text-idpxyz-text' : 'text-idpxyz-breadcrumb')} title={text}>
      {text}
    </span>
  );
}
export const untilOf = (contract: CoverContract) => (Number.isFinite(contract.endsAt) ? untilText(new Date(contract.endsAt).toISOString()) : '长期有效');

function FeeCell({ cover: { book }, contract, fee, column, columns }: { cover: Cover; contract: CoverContract; fee: Fee; column: ColumnKey; columns: readonly TreeColumn[] }): ReactNode {
  const { term, draft, state } = fee;
  const pill = feePill(fee);
  if (column === 'method') {
    const method = methodOf(fee);
    // 状态那一列收起来时，不平常的情形并在这一格里说。
    const said = columns.some((c) => c.key === 'state') || state === 'using' ? '' : pill.label;
    const lacking = !method || state === 'missing';
    return (
      <Pair
        title={fee.why || undefined}
        first={
          <>
            {lacking ? <span className={toneText.warn}>还没定</span> : <span className={state === 'gone' || state === 'over' ? 'text-idpxyz-breadcrumb' : 'st-method'}>{methodName(method)}</span>}
            {said && !lacking ? <span className={toneText[pill.tone]}> · {said}</span> : null}
          </>
        }
        second={fee.currency ? currencyLabel(fee.currency) : ''}
      />
    );
  }
  if (column === 'company') {
    if (!fee.legalEntity) return <Quiet>—</Quiet>;
    return <Pair first={companyShort(book, fee.legalEntity)} second={fee.counterparty !== contract.customerId ? `和 ${partyShort(book, fee.counterparty)} 结` : ''} />;
  }
  if (column === 'period') {
    const from = term?.record.effectiveStartsAt ?? draft?.startsAt;
    if (!from) return <Quiet>—</Quiet>;
    const to = term ? (Number.isFinite(term.endsAt) ? new Date(term.endsAt).toISOString() : undefined) : draft?.endsAt;
    return <Pair first={untilText(to)} second={`${dayText(from)} 起`} />;
  }
  // 在用的那条另有一份新的在审批时，说审批那一份：接下来要办的是它。
  const why = fee.why || waitingWords(fee);
  return (
    <span className="flex min-w-0 flex-col items-start gap-0.5" title={why || undefined}>
      {/* 「还没定」已经写在怎么结那一格，这里只说为什么。 */}
      {state === 'missing' ? null : <StatusPill label={pill.label} tone={pill.tone} />}
      {why ? <span className={state === 'missing' ? 'line-clamp-2 leading-[17px] text-idpxyz-breadcrumb' : 'block max-w-full truncate type-caption leading-4 text-idpxyz-breadcrumb'}>{why}</span> : null}
    </span>
  );
}
