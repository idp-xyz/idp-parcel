// 「列表」：服务产品、渠道产品、产品渠道设置、账号使用授权四本册，各自一笔一行，能筛状态、选列、保存视图。四本册整册已经在手上，检索与
// 翻页都在本页做。右栏归工作台，四种看法点开的是同一份。
import type { ReactNode, RefObject } from 'react';
import { StatusPill } from '../../components/StatusPill';
import { moduleInfoById } from '../../navigation';
import { WorkbenchPageTemplate, type ListCursorPaginationProps, type WorkbenchColumn } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import type { ApiResult } from '../catalogue-api';
import { catalogueDefaultPageSize, cataloguePageSizes } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { formatInstant } from '../moment';
import { entryHint } from '../operator-grants';
import type { ChannelProductRecord, ServiceProductRecord } from './api';
import { accountUseRows, channelPill, channelProductRows, mappingRows, versionKey, versionRows, type ChannelCover } from './channel-cover';
import type { ChannelRegister } from './channel-workspace-address';
import { accountColumns, channelColumns, mappingColumns, type ChannelActs } from './ChannelPanels';
import { DeliveryConditionsCell } from './DeliveryConditionsCell';
import { linkClass } from './party-workspace-parts';
import { labelOf, serviceFormLabels } from './presentation';
import type { NameDirectory } from './ref-links';
import type { VersionStatusFilter } from './version-groups';
import type { DetailColumn } from './VersionDetailPanel';
import { versionPeriodText, versionStanding } from './version-period';
import { VersionStatusChips } from './VersionStatusChips';
import { ListBar } from './WorkspaceFrame';

const books: readonly { id: ChannelRegister; label: string; title: string }[] = [
  { id: 'versions', label: '服务产品', title: '我们对外卖的，一版一行' },
  { id: 'channels', label: '渠道产品', title: '在各家服务方那里买的寄递服务' },
  { id: 'mappings', label: '产品渠道设置', title: '每个产品版本能走哪些渠道，一次设置一行' },
  { id: 'uses', label: '账号授权', title: '我们哪家公司能用谁给的账号，在哪个渠道' },
];

interface BookProps {
  cover: ChannelCover;
  directory: NameDirectory;
  acts: ChannelActs;
  search: string;
  onSearch: (search: string) => void;
  /** 能单独没读到的两本各自的答复。 */
  answers: { mappings: ApiResult<unknown> | null; uses: ApiResult<unknown> | null };
  onRetry: () => void;
  /** 右栏或表单开着。 */
  aside: boolean;
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
  /** 册上一笔都没有时能办的那一件；只能查看的人没有。 */
  first?: { label: string; onClick: () => void };
  bar: (filters?: ReactNode) => (parts: Parameters<typeof ListBar>[0]['parts']) => ReactNode;
}
interface Spec<Row> {
  book: ChannelRegister;
  title: string;
  endpoint: string;
  /** 对得上检索词与筛选的几笔；这一本没读到是 null，那时看 `answer`。 */
  rows: readonly Row[] | null;
  answer?: ApiResult<unknown> | null;
  columns: readonly WorkbenchColumn<Row>[];
  rowKey: (row: Row) => string;
  noMatch: string;
  empty: { title: string; description: string };
  /** 状态胶囊与它此刻的取值。 */
  standing?: { value: VersionStatusFilter; onChange: (next: VersionStatusFilter) => void };
}

/** 筛法一变回第一页；办完一件、行数变少了，停在还有的那一页。 */
function usePages<Row>(rows: readonly Row[], book: ChannelRegister, conditions: string): { rows: Row[]; pagination: ListCursorPaginationProps } {
  const [size, setSize] = useTabViewState<number>(`channel.book.${book}.size`, catalogueDefaultPageSize);
  const [at, setAt] = useTabViewState(`channel.book.${book}.page`, { conditions, page: 1 }, false);
  const last = Math.max(1, Math.ceil(rows.length / size));
  const page = at.conditions === conditions ? Math.min(at.page, last) : 1;
  const turn = (to: number) => setAt({ conditions, page: to });
  const resize = (to: number) => {
    setSize(to);
    turn(1);
  };
  return {
    rows: rows.slice((page - 1) * size, page * size),
    pagination: { mode: 'cursor', page, size, total: rows.length, next: page < last ? String(page + 1) : null, onPrevious: () => turn(page - 1), onNext: () => turn(page + 1), pageSize: { value: size, options: cataloguePageSizes, onChange: resize } },
  };
}

function Book<Row>({ spec: { book, title, endpoint, answer, columns, rowKey, noMatch, empty, standing, ...spec }, acts, search, onSearch, onRetry, aside, selectedKey, onSelect, first, bar }: BookProps & { spec: Spec<Row> }) {
  const { rows, pagination } = usePages(spec.rows ?? [], book, JSON.stringify([search.trim(), standing?.value]));
  return (
    <WorkbenchPageTemplate<Row>
      title={title}
      head={bar(standing && <VersionStatusChips {...standing} />)}
      viewStateKey={'service-products:' + book}
      columns={columns.map((column, i) => ({ ...column, hideWhenDetailOpen: i >= 3 }))}
      {...{ rows, rowKey, aside, selectedKey, onSelect, pagination }}
      noMatchText={noMatch}
      onClearFilters={() => {
        onSearch('');
        standing?.onChange('all');
      }}
      renderDetail={() => null}
      viewState={
        spec.rows && (rows.length || search.trim() || (standing && standing.value !== 'all'))
          ? { kind: 'ready' }
          : spec.rows
            ? { kind: 'empty', title: empty.title, description: empty.description + entryHint(acts.mayWrite, ''), action: first }
            : catalogueViewState(answer ?? null, 0, onRetry, { module: moduleInfoById['service-products'], endpoint: 'GET ' + endpoint, emptyTitle: empty.title, emptyDescription: empty.description })
      }
    />
  );
}

const Named = ({ name, code, note }: { name: string; code: string; note?: string }) => (
  <div className="min-w-40">
    <p className="font-medium text-idpxyz-text">{name}</p>
    {name === code ? null : <p className="mt-0.5 font-mono type-caption text-idpxyz-breadcrumb">{code}</p>}
    {note ? <p className="mt-0.5 type-caption text-idpxyz-breadcrumb">{note}</p> : null}
  </div>
);
const keyed = <Row,>(columns: readonly DetailColumn<Row>[]): WorkbenchColumn<Row>[] => columns.map((c, i) => ({ key: c.id ?? String(i), header: c.header, render: c.render }));

function VersionBook(props: BookProps) {
  const [status, setStatus] = useTabViewState<VersionStatusFilter>('channel.book.status', 'all');
  const { cover, acts, search } = props;
  const lineOf = (row: ServiceProductRecord) => cover.byProduct.get(versionKey(row));
  const columns: WorkbenchColumn<ServiceProductRecord>[] = [
    { key: 'product', header: '服务产品', render: (row) => <Named name={lineOf(row)?.name ?? row.objectId} code={row.objectId} note={'版本 ' + row.version} /> },
    {
      key: 'form',
      header: '服务形态',
      render: (row) => {
        const line = lineOf(row);
        if (row.form) return labelOf(serviceFormLabels, row.form);
        if (!acts.mayWrite || !line || line.stage === 'past') return <span className="text-idpxyz-breadcrumb">还没登</span>;
        return (
          <button
            type="button"
            className={linkClass}
            onClick={(e) => {
              e.stopPropagation();
              acts.fix(line);
            }}
          >
            还没登
          </button>
        );
      },
    },
    { key: 'status', header: '状态', render: (row) => <StatusPill code={versionStanding(row)} /> },
    { key: 'delivery', header: '交付条件', render: (row) => <DeliveryConditionsCell conditions={row.deliveryConditions} /> },
    { key: 'effective', header: '有效期', render: (row) => versionPeriodText(row.effectiveStartsAt, row.effectiveEndsAt, row) },
    { key: 'published', header: '发布时间', render: (row) => formatInstant(row.publishedAt) },
  ];
  return (
    <Book
      {...props}
      spec={{
        book: 'versions',
        title: '服务产品',
        endpoint: '/commercial-service-products',
        rows: versionRows(cover, search).filter((row) => status === 'all' || (row.status === 'EFFECTIVE') === (status === 'in-use')),
        columns,
        rowKey: versionKey,
        noMatch: '没有匹配的产品版本',
        empty: { title: '还没有发布任何服务产品', description: '合同、价格和接单规则都要选到服务产品，先把对外卖的登出来。' },
        standing: { value: status, onChange: setStatus },
      }}
    />
  );
}

function ChannelBook(props: BookProps) {
  const { cover, directory, search } = props;
  const [standing, ...others] = keyed(channelColumns(cover, directory));
  const columns: WorkbenchColumn<ChannelProductRecord>[] = [
    { key: 'channel', header: '渠道产品', render: (row) => <Named name={row.name} code={row.channelProductId} /> },
    standing,
    {
      key: 'readiness',
      header: '能不能出单',
      render: (row) => {
        const line = cover.byChannel.get(row.channelProductId)!;
        const pill = channelPill(line);
        return (
          <span className="flex flex-col items-start gap-0.5">
            <StatusPill label={pill.label} tone={pill.tone} />
            {line.why ? <span className="type-caption text-idpxyz-breadcrumb">{line.why}</span> : null}
          </span>
        );
      },
    },
    ...others,
  ];
  return (
    <Book
      {...props}
      spec={{
        book: 'channels',
        title: '渠道产品',
        endpoint: '/commercial-channel-products',
        rows: channelProductRows(cover, search),
        columns,
        rowKey: (row) => row.channelProductId,
        noMatch: '没有匹配的渠道产品',
        empty: { title: '还没有登记任何渠道产品', description: '在哪家服务方那里买了哪几项寄递服务，登了才能给产品设、给它登账号。' },
      }}
    />
  );
}

function MappingBook(props: BookProps) {
  const { cover, search } = props;
  return (
    <Book
      {...props}
      spec={{
        book: 'mappings',
        title: '产品渠道设置',
        endpoint: '/commercial-product-channel-mappings',
        rows: mappingRows(cover, search),
        answer: props.answers.mappings,
        columns: [
          {
            key: 'product',
            header: '服务产品',
            render: ({ productObjectId: objectId, productVersionLabel: version }) => <Named name={cover.byProduct.get(versionKey({ objectId, version }))?.name ?? objectId} code={objectId} note={'版本 ' + version} />,
          },
          ...keyed(mappingColumns(cover)),
        ],
        rowKey: (row) => row.mappingId,
        noMatch: '没有匹配的产品渠道设置',
        empty: { title: '还没有给任何产品设渠道', description: '设了能走的渠道，下单比价才有得选。' },
      }}
    />
  );
}

function UseBook(props: BookProps) {
  const { cover, directory, search } = props;
  return (
    <Book
      {...props}
      spec={{
        book: 'uses',
        title: '账号使用授权',
        endpoint: '/commercial-channel-account-uses',
        rows: accountUseRows(cover, search),
        answer: props.answers.uses,
        columns: keyed(accountColumns(cover, directory)),
        rowKey: (row) => row.authorizationId,
        noMatch: '没有匹配的账号授权',
        empty: { title: '还没有登记任何账号授权', description: '渠道要有账号能用，下单比价才会选它。' },
      }}
    />
  );
}

const pages: Record<ChannelRegister, (props: BookProps) => ReactNode> = { versions: VersionBook, channels: ChannelBook, mappings: MappingBook, uses: UseBook };

export function ChannelRegisters({ book, onBook, input, ...props }: Omit<BookProps, 'bar'> & { book: ChannelRegister; onBook: (book: ChannelRegister) => void; input: RefObject<HTMLInputElement | null> }) {
  const Page = pages[book];
  return (
    <Page
      key={book}
      {...props}
      bar={(filters) => (parts) => (
        <ListBar parts={parts} input={input}>
          <div role="group" aria-label="看哪一本" className="bp-seg type-body">
            {books.map(({ id, label, title }) => (
              <button key={id} type="button" aria-pressed={book === id} title={title} onClick={() => onBook(id)}>
                {label}
              </button>
            ))}
          </div>
          {filters}
        </ListBar>
      )}
    />
  );
}
