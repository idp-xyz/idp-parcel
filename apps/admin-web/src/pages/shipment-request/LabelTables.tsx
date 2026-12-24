import type { MouseEvent, ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { StatusPill } from '../../components/StatusPill';
import { moduleInfoById } from '../../navigation';
import { useAnswer } from '../../query/answers';
import { WorkbenchPageTemplate, type WorkbenchColumn, type WorkbenchHeadParts } from '../../templates';
import { objectNouns } from '../../vocabulary/objects';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { listTiedChannelSelectionDecisions, tiedChannelSelectionConditions, type ChannelSelectionDecisionRecord, type TiedChannelSelectionView } from '../channel-selection/api';
import { conclusionLabels, tieStandingWords, unselectedStandingWords, wordOf } from '../channel-selection/channel-selection-decisions';
import { formatInstant } from '../moment';
import { channelViewHash } from '../party/channel-workspace-address';
import { linkClass } from '../party/party-workspace-parts';
import { countryLabel } from '../refdata-names';
import { useRefdataNames } from '../use-refdata-names';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { listLabelTransactions, type LabelManifestRow, type UnlabelledShipmentRow } from './api';
import { pastFirstPage } from './cursor-pager';
import { labelPage } from './label-address';
import { awaitingSince, awaitsResult, formOf, labelActions, labelOperation, labelTieRuling, manifestActions, manifestOpen, manifestPill, mayStep, stands, stoppingOf, tiedDecisionOf, transactionPill, transactionsOf, whysOf, whyText, type LabelForm, type LabelPicked, type LabelTransaction } from './label-book';
import { awaitingConditions, countOffChannel, listShipmentsToLabel } from './label-queues';
import { parcelNoOf, shipmentDisplayNoOf, shipmentNoOf } from './ref-no';
import { blindNote, Customer, Numbered, RowMenu, useBackWhenEmptied } from './ShipmentTables';
import { waitedText } from './shipment-tasks';
import { useCustomerNames } from './use-customer-names';
import { useManifests, type LabelNames } from './use-label-books';

// 面单页的几张表：要出面单的票、几家一样便宜等人定的、全部面单（点了「等渠道结果」只剩那一队）、历次比价。都由服务端翻页。

export interface LabelTableProps {
  search: string;
  onSearch: (search: string) => void;
  picked: LabelPicked | null;
  onPick: (picked: LabelPicked | null) => void;
  onForm: (form: LabelForm, from: LabelPicked) => void;
  aside: boolean;
  blind: boolean;
  names: LabelNames;
  may: (decision: string) => boolean;
  head: (parts: WorkbenchHeadParts) => ReactNode;
  onMenu: (event: MouseEvent, picked: LabelPicked, row: MenuRow) => void;
}
/** 右键要用到的：这一行是哪一票，能做哪几样。 */
export interface MenuRow {
  forms: readonly { label: string; form: LabelForm }[];
  shipment?: string;
  number?: string;
  copies?: readonly { what: string; value: string }[];
}
const module = moduleInfoById[labelPage];
export const labelSearchHint = '搜运单号、包裹号、面单号…';

const Act = ({ label, title, run }: { label: string; title: string; run: () => void }) => (
  <Button
    type="button"
    size="sm"
    variant="outline"
    className="whitespace-nowrap text-idpxyz-text"
    title={title}
    onClick={(event) => {
      event.stopPropagation();
      run();
    }}
  >
    {label}
  </Button>
);
const Quiet = ({ children, title }: { children: ReactNode; title?: string }) => (
  <span className="text-idpxyz-breadcrumb" title={title}>
    {children}
  </span>
);
const Since = ({ at, now }: { at: string; now: number }) => (
  <time className="whitespace-nowrap" dateTime={at} title={formatInstant(at)}>
    {waitedText(at, now)}
  </time>
);
const Dual = ({ first, second, mono }: { first: string; second?: string; mono?: boolean }) => (
  <div className="min-w-[7rem] max-w-[16rem]">
    <span className="block truncate text-idpxyz-textBright" title={first}>
      {first}
    </span>
    {second ? (
      <span className={`block truncate type-caption leading-4 text-idpxyz-breadcrumb ${mono ? 'font-mono' : ''}`} title={second}>
        {second}
      </span>
    ) : null}
  </div>
);

const issueForm = (rows: readonly UnlabelledShipmentRow[]): LabelForm => ({ kind: 'issue', shipments: rows.map((row) => row.shipmentRequestId), rows });
/** 一次出多少票：一票一票连着办，再多人就不好等。 */
const mostAtOnce = 100;

/** 要出面单的一票，行尾那一步；没有办它的授权时说等谁。 */
export function unlabelledStep(row: UnlabelledShipmentRow, may: LabelTableProps['may']): { label: string; title: string; form?: LabelForm } {
  const tied = tiedDecisionOf(row);
  if (tied && may(labelTieRuling)) return { label: '定一家', title: '几家一样便宜，定用哪家', form: { kind: 'rule', decision: tied } };
  if (tied || !may(labelOperation)) return { label: '等同事办', title: tied ? '要有「裁决渠道并列」授予的人来定' : '要有「经办面单交易」授予的人来出' };
  const again = whysOf(row).every((why) => why.kind !== 'never');
  return { label: again ? '再出一次' : '出面单', title: '替这一票要出的各件出面单', form: issueForm([row]) };
}

export function UnlabelledTable({ search, onSearch, picked, onPick, onForm, aside, blind, names, may, head, onMenu, ticked, onTick, onAll }: LabelTableProps & { ticked: readonly UnlabelledShipmentRow[]; onTick: (rows: UnlabelledShipmentRow[]) => void; onAll: () => void }) {
  const keyword = useSettledKeyword(search);
  const { answer, pagination, retry } = useCatalogueCursor('shipment-request', { q: keyword }, listShipmentsToLabel, 'labels.unlabelled');
  const outside = useAnswer(['shipment-request', 'off-channel', keyword], () => countOffChannel(keyword)).answer;
  const off = outside?.kind === 'outcome' ? outside.body.count : 0;
  const customers = useCustomerNames();
  const refdata = useRefdataNames();
  const rows = answer?.kind === 'outcome' ? answer.body.entries : [];
  useBackWhenEmptied(rows.length, pagination);
  const now = Date.now();
  const mayIssue = may(labelOperation);
  const pickedOf = (row: UnlabelledShipmentRow): LabelPicked => ({ kind: 'shipment', id: row.shipmentRequestId });
  const isTicked = (row: UnlabelledShipmentRow) => ticked.some((each) => each.shipmentRequestId === row.shipmentRequestId);
  const without = (gone: readonly UnlabelledShipmentRow[]) => ticked.filter((each) => !gone.some((row) => row.shipmentRequestId === each.shipmentRequestId));
  const all = rows.length > 0 && rows.every(isTicked);
  const columns: WorkbenchColumn<UnlabelledShipmentRow>[] = [
    ...(mayIssue
      ? [
          {
            key: 'tick',
            header: '勾选',
            width: '44px',
            render: (row: UnlabelledShipmentRow) => (
              <span onClick={(event) => event.stopPropagation()}>
                <input
                  type="checkbox"
                  aria-label={`勾选 ${shipmentDisplayNoOf(row)}`}
                  checked={isTicked(row)}
                  onChange={() => onTick(isTicked(row) ? without([row]) : [...ticked, row])}
                />
              </span>
            ),
          },
        ]
      : []),
    {
      key: 'shipment-id',
      header: objectNouns.shipmentNumber,
      render: (row) => <Numbered first={shipmentDisplayNoOf(row)} title={row.sourceRequestKey} second={<>{objectNouns.customerReference} <span className="font-mono">{row.sourceRequestKey}</span></>} />,
    },
    { key: 'customer', header: objectNouns.customer, minListWidth: 800, render: (row) => <Customer row={row} names={customers} /> },
    { key: 'parcels', header: '要出', right: true, width: '72px', minListWidth: 520, render: (row) => <span className="whitespace-nowrap">{row.parcels.length} 件</span> },
    {
      key: 'service',
      header: '产品与去处',
      minListWidth: 880,
      hideWhenDetailOpen: true,
      render: (row) => <Dual first={row.serviceProduct ? names.product(row.serviceProduct) : '没报产品'} second={[row.destinationCountry ? countryLabel(row.destinationCountry, refdata) : '', row.destinationPostalCode].filter(Boolean).join(' ')} />,
    },
    { key: 'since', header: '等了', width: '104px', minListWidth: 460, render: (row) => <Since at={row.acceptedAt} now={now} /> },
    {
      key: 'why',
      header: '为什么还没出',
      minListWidth: 560,
      render: (row) => (
        <div className="min-w-[11rem] max-w-[30rem]" title={whyText(row)}>
          <span className="line-clamp-2 break-words">{whyText(row)}</span>
          {stoppingOf(row).length ? <span className="block type-caption leading-4 text-[color:var(--ds-status-warning-fg)]">客户要停{row.parcels.length > 1 ? ` ${stoppingOf(row).length} 件` : ''}，先到运单上定去向</span> : null}
        </div>
      ),
    },
    {
      key: 'next',
      header: '怎么办',
      width: '116px',
      render: (row) => {
        const { label, title, form } = unlabelledStep(row, may);
        return form ? <Act label={label} title={title} run={() => onForm(form, pickedOf(row))} /> : <Quiet title={title}>{label}</Quiet>;
      },
    },
  ];
  return (
    <RowMenu
      onRow={(event, key) => {
        const row = rows.find((each) => each.shipmentRequestId === key);
        if (!row) return;
        const step = unlabelledStep(row, may);
        const issue = { label: '出面单', form: issueForm([row]) };
        onMenu(event, pickedOf(row), {
          forms: [...(step.form ? [{ label: step.label, form: step.form }] : []), ...(mayIssue && step.form?.kind !== 'issue' ? [issue] : [])],
          shipment: row.shipmentRequestId,
          number: shipmentDisplayNoOf(row),
        });
      }}
    >
      <WorkbenchPageTemplate<UnlabelledShipmentRow>
        title={module.title}
        viewStateKey="labels.unlabelled"
        savedModuleId={labelPage}
        head={(parts) => (
          <>
            {head(parts)}
            {off > 0 ? (
              <p role="status" className="shrink-0 border-b border-idpxyz-border px-4 py-1.5 type-body text-idpxyz-text">
                另有 {off} 票的产品没设渠道，按走自己的网络算，不列在这里。要走渠道的，先到{' '}
                <a className={linkClass} href={channelViewHash('matrix')}>
                  产品与渠道
                </a>{' '}
                给产品定好。
              </p>
            ) : null}
            {mayIssue && rows.length > 1 ? (
              <span className="flex shrink-0 items-center gap-3 border-b border-idpxyz-border px-4 py-1.5 type-body text-idpxyz-text">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={all} onChange={() => onTick(all ? without(rows) : [...without(rows), ...rows])} />
                  这一页全勾上
                </label>
                {ticked.length ? (
                  <>
                    <span role="status">勾了 {ticked.length} 票</span>
                    {ticked.length > mostAtOnce ? <span className="text-[color:var(--ds-status-warning-fg)]">一次最多出 {mostAtOnce} 票，先去掉几票</span> : <Act label={`出这 ${ticked.length} 票的面单`} title="勾上的几票一起出" run={() => onForm(issueForm(ticked), picked ?? { kind: 'shipment', id: ticked[0].shipmentRequestId })} />}
                    <Button type="button" size="sm" variant="ghost" onClick={() => onTick([])}>
                      全不勾
                    </Button>
                  </>
                ) : null}
              </span>
            ) : null}
          </>
        )}
        onRefresh={retry}
        refreshing={answer === null}
        search={{ value: search, onChange: onSearch, placeholder: '搜运单号、客户单号、包裹号…' }}
        pagination={pagination}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.shipmentRequestId}
        aside={aside}
        selectedKey={picked?.kind === 'shipment' ? picked.id : null}
        onSelect={(key) => {
          const row = rows.find((each) => each.shipmentRequestId === key);
          onPick(row ? pickedOf(row) : null);
        }}
        renderDetail={() => null}
        noMatchText="这一队里没有匹配的"
        onClearFilters={() => onSearch('')}
        viewState={catalogueViewState(answer, rows.length, retry, {
          module,
          endpoint: 'GET /unlabelled-shipments',
          emptyTitle: '没有要出面单的',
          emptyDescription: '受理了还没有面单的货排在这里；出好的在全部面单里。',
          emptyAction: { label: '看全部面单', onClick: onAll },
          ...(blind ? blindNote : {}),
          narrowed: keyword.trim() !== '' || pastFirstPage(pagination),
        })}
      />
    </RowMenu>
  );
}

/** `awaiting` 时只列还没有结果的，等得最久的在前。 */
export function TransactionsTable({ search, onSearch, picked, onPick, onForm, aside, blind, names, may, head, onMenu, awaiting, connected, onIssue }: LabelTableProps & { awaiting: boolean; connected: (account: string) => boolean; /** 空册上那一枚：去看要出的。 */ onIssue?: () => void }) {
  const keyword = useSettledKeyword(search);
  const conditions = awaiting ? { q: keyword, ...awaitingConditions } : { q: keyword };
  const { answer, pagination, retry } = useCatalogueCursor('shipment-request', conditions, listLabelTransactions, awaiting ? 'labels.awaiting' : 'labels.all');
  const customers = useCustomerNames();
  const rows = answer?.kind === 'outcome' ? transactionsOf(answer.body.rows) : [];
  useBackWhenEmptied(rows.length, pagination);
  const now = Date.now();
  const pickedOf = ({ id }: LabelTransaction): LabelPicked => ({ kind: 'transaction', id });
  const actionsOf = (row: LabelTransaction) => labelActions(row, connected(row.head.channelAccount));
  const columns: WorkbenchColumn<LabelTransaction>[] = [
    {
      key: 'shipment-id',
      header: objectNouns.shipmentNumber,
      render: ({ head: first, parcels }) => {
        const known = first.shipmentRequestId ? shipmentDisplayNoOf({ ...first, shipmentRequestId: first.shipmentRequestId }) : '';
        const what = parcels.length > 1 ? `${parcels.length} 件` : parcelNoOf(first.parcelId);
        return <Numbered first={known || what} title={parcels.map((row) => row.parcelId).join('\n')} second={known ? (parcels.length > 1 ? what : <>包裹 <span className="font-mono">{what}</span></>) : undefined} />;
      },
    },
    { key: 'customer', header: objectNouns.customer, minListWidth: 800, render: ({ head: first }) => (first.customerAccountId ? <Customer row={{ customerAccountId: first.customerAccountId }} names={customers} /> : <Quiet>—</Quiet>) },
    { key: 'channel', header: '渠道', minListWidth: 480, render: ({ head: first }) => <Dual first={names.party(first.channelServicer)} second={first.channelAccount} mono /> },
    {
      key: 'result',
      header: '面单',
      render: (row) => {
        const pill = transactionPill(row);
        const good = row.parcels.filter(stands);
        const under = good.length === 1 ? good[0].parcelIdentifier : good.length ? '' : row.parcels.find((each) => each.parcelResultReason)?.parcelResultReason;
        return (
          <div className="min-w-[8rem] max-w-[17rem]">
            <StatusPill label={pill.label} tone={pill.tone} />
            {under ? (
              <span className={`mt-0.5 block truncate type-caption leading-4 text-idpxyz-breadcrumb ${good.length ? 'font-mono' : ''}`} title={under}>
                {under}
              </span>
            ) : null}
          </div>
        );
      },
    },
    awaiting
      ? { key: 'since', header: '等了', width: '104px', minListWidth: 420, render: (row) => <Since at={awaitingSince(row)} now={now} /> }
      : {
          key: 'at',
          header: '什么时候出的',
          minListWidth: 860,
          hideWhenDetailOpen: true,
          render: ({ head: first }) => (
            <time className="font-mono text-idpxyz-breadcrumb" dateTime={first.establishedAt} title={first.establishedAt}>
              {formatInstant(first.establishedAt)}
            </time>
          ),
        },
    {
      key: 'next',
      header: '怎么办',
      width: '116px',
      minListWidth: 600,
      render: (row) => {
        if (!awaitsResult(row)) return null;
        const [action] = actionsOf(row);
        return mayStep(action, may) ? <Act label={action.label} title={action.title} run={() => onForm(formOf(action, row), pickedOf(row))} /> : <Quiet title={action.title}>等同事办</Quiet>;
      },
    },
  ];
  return (
    <RowMenu
      onRow={(event, key) => {
        const row = rows.find((each) => each.id === key);
        if (!row) return;
        const labels = row.parcels.flatMap((each) => each.parcelIdentifier ?? []);
        onMenu(event, pickedOf(row), {
          forms: actionsOf(row).filter((action) => mayStep(action, may)).map((action) => ({ label: action.label, form: formOf(action, row) })),
          shipment: row.head.shipmentRequestId,
          number: row.head.shipmentRequestId ? shipmentDisplayNoOf({ ...row.head, shipmentRequestId: row.head.shipmentRequestId }) : undefined,
          copies: labels.length ? [{ what: '面单号', value: labels.join('\n') }] : [],
        });
      }}
    >
      <WorkbenchPageTemplate<LabelTransaction>
        title={module.title}
        viewStateKey={awaiting ? 'labels.awaiting' : 'labels.all'}
        savedModuleId={labelPage}
        head={head}
        onRefresh={retry}
        refreshing={answer === null}
        search={{ value: search, onChange: onSearch, placeholder: labelSearchHint }}
        pagination={pagination}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        aside={aside}
        selectedKey={picked?.kind === 'transaction' ? picked.id : null}
        onSelect={(key) => onPick(key ? { kind: 'transaction', id: key } : null)}
        renderDetail={() => null}
        noMatchText={awaiting ? '这一队里没有匹配的' : '没有匹配的面单'}
        onClearFilters={() => onSearch('')}
        viewState={catalogueViewState(answer, rows.length, retry, {
          module,
          endpoint: 'GET /label-transactions',
          emptyTitle: awaiting ? '没有在等渠道结果的' : '还没有出过面单',
          emptyDescription: awaiting ? '渠道还没给结果的面单排在这里。' : '运单受理以后就能替它出面单，出过的都在这里。',
          emptyAction: onIssue ? { label: '看要出面单的', onClick: onIssue } : undefined,
          ...(blind ? blindNote : {}),
          narrowed: catalogueConditionsNarrow({ q: keyword }) || pastFirstPage(pagination),
        })}
      />
    </RowMenu>
  );
}

const noneYet: Record<TiedChannelSelectionView, { title: string; text: string }> = {
  awaiting: { title: '没有等人定的', text: '几家一样便宜、系统选不出一家时排在这里。' },
  tied: { title: '还没有比出过一样便宜的', text: '几家一样便宜、由人定过的，也记在这里。' },
  unselected: { title: '没有一家都用不了的', text: '比价时一家都用不了的记在这里；补好以后重新出了面单，就不在这里了。' },
};
/** 历次比价里要人看的：等人定的、几家一样便宜的、一家都用不了的。 */
export function DecisionsTable({ search, onSearch, picked, onPick, onForm, aside, names, may, head, onMenu, view }: LabelTableProps & { view: TiedChannelSelectionView }) {
  const keyword = useSettledKeyword(search);
  const { answer, pagination, retry } = useCatalogueCursor('channel-selection', tiedChannelSelectionConditions(view, undefined, { q: keyword }), listTiedChannelSelectionDecisions, `labels.decisions.${view}`);
  const rows = answer?.kind === 'outcome' ? answer.body.decisions : [];
  useBackWhenEmptied(rows.length, pagination);
  const now = Date.now();
  const pickedOf = (row: ChannelSelectionDecisionRecord): LabelPicked => ({ kind: 'decision', id: row.decisionId });
  const mayRule = may(labelTieRuling);
  const awaits = (row: ChannelSelectionDecisionRecord) => row.conclusion === 'TIED' && row.tieStanding === 'AWAITING';
  const columns: WorkbenchColumn<ChannelSelectionDecisionRecord>[] = [
    {
      key: 'shipment-id',
      header: objectNouns.shipmentNumber,
      render: (row) => {
        const known = row.documentNumber ?? (row.shipmentRequest ? shipmentNoOf(row.shipmentRequest) : '');
        const parcel = row.parcel ? parcelNoOf(row.parcel) : '';
        return <Numbered first={known || parcel || '没记是哪一件'} title={row.parcel} second={known && parcel ? <>包裹 <span className="font-mono">{parcel}</span></> : undefined} />;
      },
    },
    {
      key: 'channels',
      header: view === 'unselected' ? '比了哪几家' : '一样便宜的几家',
      minListWidth: 480,
      render: (row) => {
        const text = row.candidates.filter((each) => view === 'unselected' || each.outcome === 'TIED').map((each) => names.channel(each.candidate)).join('、');
        return (
          <span className="line-clamp-2 min-w-[10rem] max-w-[30rem] break-words" title={text}>
            {text || '没有候选'}
          </span>
        );
      },
    },
    ...(view === 'awaiting'
      ? []
      : [
          {
            key: 'standing',
            header: '后来怎样',
            minListWidth: 620,
            render: (row: ChannelSelectionDecisionRecord) => <span className="line-clamp-2 max-w-[22rem] break-words">{row.conclusion === 'NONE_QUALIFIED' ? unselectedStandingWords(row) : row.conclusion === 'TIED' ? tieStandingWords(row, names.channel) : wordOf(conclusionLabels, row.conclusion)}</span>,
          },
        ]),
    { key: 'since', header: view === 'awaiting' ? '等了' : '多久以前', width: '104px', minListWidth: 420, render: (row) => <Since at={row.decidedAt} now={now} /> },
    {
      key: 'next',
      header: '怎么办',
      width: '104px',
      render: (row) => (!awaits(row) ? null : mayRule ? <Act label="定一家" title="几家一样便宜，定用哪家" run={() => onForm({ kind: 'rule', decision: row.decisionId }, pickedOf(row))} /> : <Quiet title="要有「裁决渠道并列」授予的人来定">等同事定</Quiet>),
    },
  ];
  return (
    <RowMenu
      onRow={(event, key) => {
        const row = rows.find((each) => each.decisionId === key);
        if (row) onMenu(event, pickedOf(row), { forms: awaits(row) && mayRule ? [{ label: '定一家', form: { kind: 'rule', decision: row.decisionId } }] : [], shipment: row.shipmentRequest, number: row.documentNumber });
      }}
    >
      <WorkbenchPageTemplate<ChannelSelectionDecisionRecord>
        title={module.title}
        viewStateKey={`labels.decisions.${view}`}
        savedModuleId={labelPage}
        head={head}
        onRefresh={retry}
        refreshing={answer === null}
        search={{ value: search, onChange: onSearch, placeholder: '搜包裹号、业务范围、比价编号…' }}
        pagination={pagination}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.decisionId}
        aside={aside}
        selectedKey={picked?.kind === 'decision' ? picked.id : null}
        onSelect={(key) => onPick(key ? { kind: 'decision', id: key } : null)}
        renderDetail={() => null}
        noMatchText="没有匹配的"
        onClearFilters={() => onSearch('')}
        viewState={catalogueViewState(answer, rows.length, retry, {
          module,
          endpoint: 'GET /channel-selection-decisions',
          emptyTitle: noneYet[view].title,
          emptyDescription: noneYet[view].text,
          narrowed: keyword.trim() !== '' || pastFirstPage(pagination),
        })}
      />
    </RowMenu>
  );
}

/** 交接清单：服务端一次交回最近的 200 张，检索就在这一份里做。 */
export function ManifestsTable({ search, onSearch, picked, onPick, onForm, aside, blind, names, may, head, onMenu, connected }: LabelTableProps & { connected: (account: string) => boolean }) {
  const { answer, retry, fetching, rows: all } = useManifests();
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const rows = (all ?? []).filter((row) => {
    const text = [row.manifest, row.channelReference, row.channelAccount, names.party(row.serviceProvider), row.handoverDate, manifestPill(row).label, ...row.entries.flatMap((entry) => [entry.identifier, entry.parcel, entry.transaction])].join('\n').toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const mayMake = may(labelOperation);
  const pickedOf = (row: LabelManifestRow): LabelPicked => ({ kind: 'manifest', id: row.manifest });
  const actionsOf = (row: LabelManifestRow) => manifestActions(row, connected(row.channelAccount), may);
  const columns: WorkbenchColumn<LabelManifestRow>[] = [
    {
      key: 'manifest',
      header: '清单',
      render: (row) => <Numbered first={row.channelReference || row.manifest} title={row.manifest} second={`${row.entries.length} 张面单`} />,
    },
    { key: 'channel', header: '渠道', minListWidth: 480, render: (row) => <Dual first={names.party(row.serviceProvider)} second={row.channelAccount} mono /> },
    { key: 'handover', header: '哪天交', minListWidth: 620, render: (row) => <Dual first={row.handoverDate} second={`交到 ${row.entryPostalCode}`} /> },
    {
      key: 'state',
      header: '到哪一步',
      render: (row) => {
        const pill = manifestPill(row);
        return (
          <div className="min-w-[7rem] max-w-[16rem]">
            <StatusPill label={pill.label} tone={pill.tone} />
            {row.rejectionReason ? (
              <span className="mt-0.5 block truncate type-caption leading-4 text-idpxyz-breadcrumb" title={row.rejectionReason}>
                {row.rejectionReason}
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      key: 'at',
      header: '什么时候做的',
      minListWidth: 860,
      hideWhenDetailOpen: true,
      render: (row) => (
        <time className="font-mono text-idpxyz-breadcrumb" dateTime={row.establishedAt} title={row.establishedAt}>
          {formatInstant(row.establishedAt)}
        </time>
      ),
    },
    {
      key: 'next',
      header: '怎么办',
      width: '116px',
      minListWidth: 560,
      render: (row) => {
        const [action] = actionsOf(row);
        return action ? <Act label={action.label} title={action.title} run={() => onForm(action.form, pickedOf(row))} /> : manifestOpen(row) ? <Quiet title="要有「录入面单渠道结果」授予的人来录">等同事办</Quiet> : null;
      },
    },
  ];
  return (
    <RowMenu
      onRow={(event, key) => {
        const row = rows.find((each) => each.manifest === key);
        if (row) onMenu(event, pickedOf(row), { forms: actionsOf(row), copies: [...(row.channelReference ? [{ what: '清单号', value: row.channelReference }] : []), { what: '面单号', value: row.entries.map((entry) => entry.identifier).join('\n') }] });
      }}
    >
      <WorkbenchPageTemplate<LabelManifestRow>
        title={module.title}
        viewStateKey="labels.manifests"
        savedModuleId={labelPage}
        head={head}
        onRefresh={retry}
        refreshing={fetching}
        search={{ value: search, onChange: onSearch, placeholder: '搜清单号、渠道账号、面单号…' }}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.manifest}
        aside={aside}
        selectedKey={picked?.kind === 'manifest' ? picked.id : null}
        onSelect={(key) => onPick(key ? { kind: 'manifest', id: key } : null)}
        renderDetail={() => null}
        listFooter={(all ?? []).length >= manifestsListed ? `只列最近的 ${manifestsListed} 张` : undefined}
        noMatchText="没有匹配的清单"
        onClearFilters={() => onSearch('')}
        viewState={catalogueViewState(answer, rows.length, retry, {
          module,
          endpoint: 'GET /label-manifests',
          emptyTitle: '还没有交接清单',
          emptyDescription: '把同一个渠道账号出的面单汇成一张，跟着货一起交给渠道。',
          emptyAction: mayMake ? { label: '做一张清单', onClick: () => onForm({ kind: 'manifest' }, { kind: 'manifest', id: '' }) } : undefined,
          ...(blind ? blindNote : {}),
          narrowed: words.length > 0,
        })}
      />
    </RowMenu>
  );
}
const manifestsListed = 200;
