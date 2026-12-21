import { ListPageTemplate, type ListColumn } from '../../templates';
import { CodeRef } from '../../components/CodeRef';
import { shortPrincipalRef } from '../../components/principal-ref';
import { moduleInfoById } from '../../navigation';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { useRegisterRead } from '../use-register-read';
import { listLabelChannelEndpoints, type LabelChannelEndpointRow } from './api';

const info = moduleInfoById['label-transactions'];

const columns: ListColumn<LabelChannelEndpointRow>[] = [
  { id: 'account', header: '渠道账号', className: 'w-[260px]', render: (row) => <CodeRef value={row.channelAccount} title="渠道账号" /> },
  { id: 'kind', header: '连接器', className: 'w-[90px]', render: (row) => row.kind },
  { id: 'endpoint', header: '渠道接口地址', render: (row) => <span className="font-mono type-caption text-idpxyz-text break-all">{row.endpoint}</span> },
  {
    id: 'credential',
    header: '凭据变量名',
    // 这里只有名字。值由部署方配在服务器上，库里、仓里、答复里都没有；连接器调用时名下没有值，那一步答「渠道还没配好」。
    render: (row) => <span className="font-mono type-caption text-idpxyz-text break-all">{row.credentialVar}</span>,
  },
  { id: 'timeout', header: '最多等', className: 'w-[90px]', align: 'right', render: (row) => `${row.timeoutMs} ms` },
  {
    id: 'settings',
    header: '固定取值',
    render: (row) => {
      const keys = Object.keys(row.settings ?? {}).sort();
      if (keys.length === 0) return <span className="type-caption text-idpxyz-textMuted">—</span>;
      return (
        <div className="flex flex-col gap-0.5 type-caption">
          {keys.map((key) => (
            <span key={key}>
              <span className="text-idpxyz-textMuted">{key}</span> <span className="font-mono text-idpxyz-text">{row.settings[key]}</span>
            </span>
          ))}
        </div>
      );
    },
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

/** 「渠道端点」签：哪些渠道账号接了连接器、接到哪里。每个账号只列最新一次登记；登记在「经办」签的「登记渠道端点」。 */
export function LabelChannelEndpointsView() {
  const { answer, reload } = useRegisterRead('shipment-request', listLabelChannelEndpoints);
  const rows = answer?.kind === 'outcome' ? answer.body.rows : [];

  return (
    <ListPageTemplate<LabelChannelEndpointRow>
      title="渠道端点"
      description="登了渠道端点的渠道账号，面单交易与交接清单可以由系统发往渠道；没登的照旧手工经办。凭据只登变量名，值由部署方配在服务器上。"
      filterSummary={answer?.kind === 'outcome' ? `${rows.length} 个渠道账号` : undefined}
      columns={columns}
      rows={rows}
      rowKey={(row) => row.channelAccount}
      viewState={catalogueViewState(answer, rows.length, reload, {
        module: info,
        endpoint: 'GET /label-channel-endpoints',
        emptyTitle: '还没有渠道账号接连接器',
        emptyDescription: '没有登记过渠道端点，面单交易都走手工经办；要接连接器，在「经办」签选「登记渠道端点」。',
      })}
    />
  );
}
