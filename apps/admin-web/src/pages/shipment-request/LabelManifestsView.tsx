import { ListPageTemplate, type ListColumn } from '../../templates';
import { StatusPill } from '../../components/StatusPill';
import { CodeRef } from '../../components/CodeRef';
import { shortPrincipalRef } from '../../components/principal-ref';
import { moduleInfoById } from '../../navigation';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { useRegisterRead } from '../use-register-read';
import { listLabelManifests, type LabelManifestRow } from './api';
import { openLabelDocument } from './label-document-open';

const info = moduleInfoById['label-transactions'];

/**
 * 渠道那边答了什么。受理的给清单号，有清单文件的能打开；拒绝的给原因；还没答或没答清楚的不画成任何一种结果——
 * 「结果待确认」不是失败，重发会让渠道那边多出一张清单。
 */
function channelAnswerCell(row: LabelManifestRow) {
  if (row.state === 'ACCEPTED') {
    return (
      <div className="flex flex-col gap-0.5">
        {row.channelReference ? <CodeRef value={row.channelReference} title="渠道清单号" /> : null}
        {row.documentDigest ? (
          <button
            type="button"
            className="self-start type-caption text-idpxyz-accent underline-offset-2 hover:underline"
            onClick={() => void openLabelDocument(row.documentDigest ?? '')}
          >
            打开清单文件{row.documentFormat ? `（${row.documentFormat}）` : ''}
          </button>
        ) : (
          <span className="type-caption text-idpxyz-textMuted">没有存清单文件</span>
        )}
      </div>
    );
  }
  if (row.state === 'REJECTED') return <span className="type-caption text-idpxyz-text">{row.rejectionReason || '渠道没给原因'}</span>;
  if (row.state === 'RESULT_UNCERTAIN') return <span className="type-caption text-idpxyz-textMuted">到渠道门户核对后录入结果，不要重发</span>;
  return <span className="type-caption text-idpxyz-textMuted">—</span>;
}

/** 结果是怎么来的：手工录入的带录入人与所凭原件；连接器答的两格都空。 */
function resultSourceCell(row: LabelManifestRow) {
  if (!row.settledAt) return <span className="type-caption text-idpxyz-textMuted">—</span>;
  return (
    <div className="flex flex-col gap-0.5 type-caption">
      {/* 录入人的引用带着发行方整段地址，显短名、全文放进 title。 */}
      <span className="text-idpxyz-text" title={row.enteredBy || undefined}>
        {row.enteredBy ? `手工录入 · ${shortPrincipalRef(row.enteredBy)}` : '连接器'}
      </span>
      {row.original ? <span className="text-idpxyz-textMuted">原件 {row.original}</span> : null}
      <span className="text-idpxyz-textMuted">{formatInstant(row.settledAt)}</span>
    </div>
  );
}

const columns: ListColumn<LabelManifestRow>[] = [
  { id: 'manifest', header: '清单', className: 'w-[220px]', render: (row) => <CodeRef value={row.manifest} title="清单" /> },
  {
    id: 'channel',
    header: '渠道账号',
    render: (row) => (
      <div className="flex flex-col gap-0.5">
        <span className="whitespace-nowrap font-mono type-caption text-idpxyz-text">{row.channelAccount}</span>
        <span className="whitespace-nowrap type-caption text-idpxyz-textMuted">{row.serviceProvider}</span>
      </div>
    ),
  },
  { id: 'state', header: '状态', className: 'w-[120px]', render: (row) => <StatusPill code={row.state} /> },
  {
    id: 'handover',
    header: '交接',
    className: 'w-[120px]',
    render: (row) => (
      <div className="flex flex-col gap-0.5 type-caption">
        <span className="whitespace-nowrap text-idpxyz-text">{row.handoverDate}</span>
        <span className="text-idpxyz-textMuted">邮编 {row.entryPostalCode}</span>
      </div>
    ),
  },
  {
    id: 'entries',
    header: '面单',
    render: (row) => (
      <div className="flex flex-col gap-0.5 type-caption">
        <span className="text-idpxyz-text">{row.entries.length} 张</span>
        <span className="font-mono text-idpxyz-textMuted">
          {row.entries
            .slice(0, 3)
            .map((entry) => entry.identifier)
            .join('、')}
          {row.entries.length > 3 ? ' …' : ''}
        </span>
      </div>
    ),
  },
  { id: 'channel-answer', header: '渠道答复', render: (row) => channelAnswerCell(row) },
  { id: 'result-source', header: '结果来源', className: 'w-[190px]', render: (row) => resultSourceCell(row) },
  { id: 'established', header: '建立时间', className: 'w-[170px]', render: (row) => <span className="type-body">{formatInstant(row.establishedAt)}</span> },
];

/** 「交接清单」签：近的这些清单各到了哪一步。建立、发往渠道在「清单经办」签，照回执录入结果在「录入清单结果」签。 */
export function LabelManifestsView() {
  const { answer, reload } = useRegisterRead('shipment-request', listLabelManifests);
  const rows = answer?.kind === 'outcome' ? answer.body.rows : [];

  return (
    <ListPageTemplate<LabelManifestRow>
      title="渠道交接清单"
      description="交货前把一批买到的面单汇成一张清单交给渠道。清单受理不等于承运商已收寄：承运方扫了清单，仍要凭清单号走收寄判断。"
      filterSummary={answer?.kind === 'outcome' ? `近 ${rows.length} 张，从新到旧` : undefined}
      columns={columns}
      rows={rows}
      rowKey={(row) => row.manifest}
      viewState={catalogueViewState(answer, rows.length, reload, {
        module: info,
        endpoint: 'GET /label-manifests',
        emptyTitle: '还没有交接清单',
        emptyDescription: '还没有人建立过交接清单；面单买到之后，在「清单经办」签把要一起交货的那几张汇成一张。',
      })}
    />
  );
}
