import { ListPageTemplate, type ListColumn } from '../../templates';
import { CodeRef } from '../../components/CodeRef';
import { moduleInfoById } from '../../navigation';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { useRegisterRead } from '../use-register-read';
import { listTrackingSourceEndpoints, secondsInWords, type TrackingSourceEndpointRecord } from './tracking-source-endpoints';

const info = moduleInfoById['effective-time-judgment'];

const columns: ListColumn<TrackingSourceEndpointRecord>[] = [
  { id: 'source', header: '轨迹来源', className: 'w-[220px]', render: (row) => <CodeRef value={row.source} title="轨迹来源" /> },
  { id: 'kind', header: '连接器', className: 'w-[90px]', render: (row) => row.kind },
  { id: 'endpoint', header: '接口地址', render: (row) => <span className="font-mono type-caption text-idpxyz-text break-all">{row.endpoint}</span> },
  {
    id: 'credential',
    header: '凭据变量名',
    // 只有名字：值由部署方配在服务器上，库里、仓里、答复里都没有。
    render: (row) => <span className="font-mono type-caption text-idpxyz-text break-all">{row.credentialVar}</span>,
  },
  { id: 'assigner', header: '替谁的凭证问', render: (row) => <span className="font-mono type-caption text-idpxyz-text">{row.assigner}</span> },
  {
    id: 'pull',
    header: '怎么问',
    render: (row) => (
      <div className="flex flex-col gap-0.5 type-caption">
        <span className="text-idpxyz-text">
          每 {secondsInWords(row.pullIntervalSeconds)} 问一次，问 {secondsInWords(row.pullWindowSeconds)} 为止
        </span>
        <span className="text-idpxyz-textMuted">
          一拍最多 {row.maxSubjectsPerBeat} 份 · 一次最多等 {row.timeoutMs} ms
        </span>
      </div>
    ),
  },
  {
    id: 'revision',
    header: '修订',
    className: 'w-[180px]',
    render: (row) => (
      <div className="flex flex-col gap-0.5 type-caption">
        <span className="text-idpxyz-text">第 {row.revision} 次登记</span>
        <span className="text-idpxyz-textMuted">{formatInstant(row.registeredAt)}</span>
      </div>
    ),
  },
];

/** 「轨迹源端点」签：哪些轨迹源由系统去拉。每个源只列最新一次登记。 */
export function TrackingSourceEndpointsView() {
  const { answer, reload } = useRegisterRead('operations', listTrackingSourceEndpoints);
  const rows = answer?.kind === 'outcome' ? answer.body.endpoints : [];

  return (
    <ListPageTemplate<TrackingSourceEndpointRecord>
      title="轨迹源端点"
      description="登了端点的轨迹源由系统按节拍去问；没登的照旧在「录入轨迹」签手工录入或导入。拉回来的轨迹与录入的一样，要经过时间确认才进物流动态。"
      filterSummary={answer?.kind === 'outcome' ? `${rows.length} 个轨迹源` : undefined}
      columns={columns}
      rows={rows}
      rowKey={(row) => row.source}
      viewState={catalogueViewState(answer, rows.length, reload, {
        module: info,
        endpoint: 'GET /transport-fulfillment-tracking-source-endpoints',
        emptyTitle: '还没有轨迹源接连接器',
        emptyDescription: '没有登记过轨迹源端点，轨迹都靠手工录入或导入；要让系统去拉，在「登记轨迹源端点」签登记。',
      })}
    />
  );
}
