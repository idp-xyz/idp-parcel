import { useEffect, useMemo, useState } from 'react';
import { ListPageTemplate, type ListColumn } from '../../templates';
import { CodeRef } from '../../components/CodeRef';
import { shortPrincipalRef } from '../../components/principal-ref';
import { StatusPill } from '../../components/StatusPill';
import { moduleInfoById } from '../../navigation';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { useRegisterRead } from '../use-register-read';
import { listChannelSelectionSourcings, type ChannelSelectionSourcingRecord } from './api';
import { constraintLabels } from './sourcing-entry';
import { agreementPin, buyPlanPin, loadClosedPins, type PinCell } from './sourcing-pins';

const info = moduleInfoById['channel-selection-decisions'];

interface ClosedPins {
  agreements: ReadonlySet<string>;
  plans: ReadonlySet<string>;
}

const noClosedPins: ClosedPins = { agreements: new Set(), plans: new Set() };

const columnsWith = (closed: ClosedPins): ListColumn<ChannelSelectionSourcingRecord>[] => [
  { id: 'scope', header: '商业范围', className: 'w-[200px]', render: (row) => <CodeRef value={row.scope} title="商业范围" /> },
  {
    id: 'constraint',
    header: '客户渠道约束',
    render: (row) => (
      <div className="flex flex-col gap-0.5">
        <StatusPill label={constraintLabels[row.constraint] ?? row.constraint} tone={row.constraint === 'CONSTRAINED' ? 'warn' : 'muted'} />
        {row.allowedChannels.map((channel) => (
          <span key={channel} className="font-mono type-caption text-idpxyz-text">
            {channel}
          </span>
        ))}
      </div>
    ),
  },
  {
    id: 'candidates',
    header: '候选的取数',
    render: (row) =>
      row.candidates.length === 0 ? (
        <span className="type-caption text-idpxyz-textMuted">一个候选都没登，这个范围此刻无人参选</span>
      ) : (
        <div className="flex flex-col gap-1 type-caption">
          {row.candidates.map((candidate) => (
            <div key={candidate.candidate} className="flex flex-col">
              <span className="font-mono text-idpxyz-text">{candidate.candidate}</span>
              <span className="text-idpxyz-textMuted">
                授权 <span className="font-mono">{candidate.authorization}</span>
              </span>
              <PinLine label="协议" cell={agreementPin(candidate, closed.agreements)} />
              <PinLine label="价卡" cell={buyPlanPin(candidate, closed.plans)} />
            </div>
          ))}
        </div>
      ),
  },
  {
    id: 'pricing',
    header: '计价范围',
    render: (row) => <span className="font-mono type-caption text-idpxyz-text">{row.pricingScope}</span>,
  },
  {
    id: 'revision',
    header: '修订',
    className: 'w-[200px]',
    render: (row) => (
      <div className="flex flex-col gap-0.5 type-caption">
        <span className="text-idpxyz-text">第 {row.revision} 次登记</span>
        <span className="text-idpxyz-textMuted" title={row.registeredBy}>
          {shortPrincipalRef(row.registeredBy)}
        </span>
        <span className="text-idpxyz-textMuted">{formatInstant(row.registeredAt)}</span>
      </div>
    ),
  },
];

/** 一格协议或价卡：锁定着已不在用的那一版时标警示色，那个候选要么不参加比价，要么带着待判断参选。 */
function PinLine({ label, cell }: { label: string; cell: PinCell }) {
  return (
    <span className={cell.stale ? 'text-idpxyz-danger' : 'text-idpxyz-textMuted'}>
      {label} <span className="font-mono">{cell.text}</span>
    </span>
  );
}

/** 「取数登记」签：各商业范围此刻按哪一份取数择优。每个范围只列最新一次登记。 */
export function ChannelSelectionSourcingsView() {
  const { answer, reload } = useRegisterRead('channel-selection', listChannelSelectionSourcings);
  const rows = useMemo(() => (answer?.kind === 'outcome' ? answer.body.rows : []), [answer]);
  // 锁定着的协议与价卡此刻还在不在用：另查一次，查到之前不标。
  const [closed, setClosed] = useState<ClosedPins>(noClosedPins);
  useEffect(() => {
    let live = true;
    setClosed(noClosedPins);
    if (rows.length === 0) return;
    void loadClosedPins(rows, new Date()).then((found) => {
      if (live) setClosed(found);
    });
    return () => {
      live = false;
    };
  }, [rows]);
  const columns = useMemo(() => columnsWith(closed), [closed]);

  return (
    <ListPageTemplate<ChannelSelectionSourcingRecord>
      title="渠道择优取数"
      description="系统给一票货比渠道时，客户有没有渠道约束、各候选凭哪条账号使用授权、哪份供应商协议、哪张采购价卡，都从这里取。协议与价卡没填版本的随换版走，填了版本的锁定那一版。没登进来的候选不参选；整个范围没登过，择优如实答停下。"
      filterSummary={answer?.kind === 'outcome' ? `${rows.length} 个商业范围` : undefined}
      columns={columns}
      rows={rows}
      rowKey={(row) => row.scope}
      viewState={catalogueViewState(answer, rows.length, reload, {
        module: info,
        endpoint: 'GET /channel-selection-sourcings',
        emptyTitle: '还没有商业范围登过取数',
        emptyDescription: '没登过取数的商业范围，按映射择优建立面单交易会答「择优停下」；在「登记取数」签登记，或在面单页手工指名渠道。',
      })}
    />
  );
}
