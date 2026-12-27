import { useMemo, useRef, useState } from 'react';
import { Scale, Tag } from 'lucide-react';
import type { ApiResult } from '../catalogue-api';
import { findChannelSelectionDecision, type ChannelSelectionDecisionRecord } from '../channel-selection/api';
import { Choice, FormFrame } from '../network/network-fields';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { costText } from '../channel-selection/channel-selection-decisions';
import { Hint, Slot } from '../party/PublicationRun';
import { countryLabel } from '../refdata-names';
import { useRefdataNames } from '../use-refdata-names';
import { findShipmentRequestView, listLabelTransactions, listUnlabelledShipments, type DeclaredParcelRecord, type LabelTransactionRow, type ShipmentRequestDetail, type UnlabelledShipmentRow } from './api';
import { batchesOf, labelTieRuling, renewable, rivalOf, transactionPill, transactionsOf, whyUnlabelled, type LabelForm, type LabelPicked, type LabelTransaction } from './label-book';
import { issueJob, type IssuePlan, type IssueTries, type Route } from './label-draft';
import { allSettled, Outcomes, ReadAgain, useOnce } from './label-fields';
import { allowed, compareHash, legalEntityOf, mappingsInForceFor, productVersionAt, routesOf, type ChannelRoute } from './label-routes';
import { parcelNoOf, shipmentDisplayNoOf } from './ref-no';
import type { Settled } from './shipment-draft';
import { Line, Note, Pick, useShipmentWrite, type PickOption, type SheetForm } from './shipment-fields';
import { customerDisplayOf } from './shipment-request-list';
import { useCustomerNames } from './use-customer-names';
import { useRouteBooks, type LabelNames } from './use-label-books';

export interface LabelFormProps extends SheetForm {
  names: LabelNames;
  may: (decision: string) => boolean;
  connected: (account: string) => boolean;
  /** 离开这张表单去看那一样。 */
  onOpen: (picked: LabelPicked) => void;
  onForm: (form: LabelForm) => void;
  /** 这几票的面单出过了：表上勾着的可以放下。 */
  onIssued?: () => void;
}

/** 一票：运单上写了什么，还要出哪几件。 */
interface Ticket {
  id: string;
  view: ShipmentRequestDetail;
  row: UnlabelledShipmentRow | null;
}
/** 客户改过收件地址的，运单上还是接单时那一份；去处照要出面单那一行，它与买面单用的是同一处。 */
const goingTo = (view: ShipmentRequestDetail, row: UnlabelledShipmentRow | null): ShipmentRequestDetail =>
  row?.destinationCountry || row?.destinationPostalCode ? { ...view, destination: { ...view.destination, countryCode: row.destinationCountry, postalCode: row.destinationPostalCode } } : view;
/** 客户要停、还没定去向的。 */
const wantsStop = ({ stopRequestedAt, disposition }: DeclaredParcelRecord) => !!stopRequestedAt && !(disposition && Date.parse(disposition.decidedAt) >= Date.parse(stopRequestedAt));
const stoppingWord = '客户要停，先到运单上定去向';
const atOnce = 6;
async function readTickets(ids: readonly string[], rows: readonly UnlabelledShipmentRow[]): Promise<ApiResult<{ tickets: Ticket[]; unread: number }>> {
  const tickets: Ticket[] = [];
  let failure: ApiResult<never> | null = null;
  let unread = 0;
  const queue = [...ids];
  const worker = async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      const mine = id;
      const held = rows.find((row) => row.shipmentRequestId === mine);
      const [detail, listed] = await Promise.all([findShipmentRequestView(mine), held ? null : listUnlabelledShipments({ q: mine })]);
      const bad = detail.kind !== 'outcome' ? detail : listed && listed.kind !== 'outcome' ? listed : null;
      if (bad || detail.kind !== 'outcome') {
        unread += 1;
        failure = (bad ?? detail) as ApiResult<never>;
        continue;
      }
      const row = held ?? (listed?.kind === 'outcome' ? (listed.body.entries.find((each) => each.shipmentRequestId === mine) ?? null) : null);
      tickets.push({ id: mine, view: goingTo(detail.body.request, row), row });
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, ids.length) }, worker));
  if (!tickets.length && failure) return failure;
  tickets.sort((left, right) => ids.indexOf(left.id) - ids.indexOf(right.id));
  return { kind: 'outcome', status: 200, body: { tickets, unread } };
}

const weightText = (view: ShipmentRequestDetail, parcelId: string) => {
  const parcel = view.declaredParcels.find((each) => each.parcelId === parcelId);
  const { dimensions } = parcel ?? {};
  return [parcel?.declaredWeightValue ? `${parcel.declaredWeightValue} ${parcel.declaredWeightUnit ?? ''}`.trim() : '没报重量', dimensions ? `${dimensions.length}×${dimensions.width}×${dimensions.height} ${dimensions.unit}` : ''].filter(Boolean).join(' · ');
};
const plural = (count: number) => (count > 1 ? `${count} 件` : '');
/** 把一票要出的几件分成几笔；几笔时各叫什么。 */
function batchPlans(ticket: Ticket, parcels: readonly string[], route: Route, { many, replaces }: { many: boolean; replaces?: LabelTransaction }): IssuePlan[] {
  const shipmentNo = shipmentDisplayNoOf(ticket.view);
  const batches = batchesOf(parcels, ticket.view.declaredParcels, replaces ? [] : (ticket.row?.parcels ?? []));
  return batches.map((batch) => ({
    ...batch,
    key: `${ticket.id}#${batch.key}`,
    ...(replaces ? { prior: { transaction: replaces.id, link: 'REPLACEMENT' as const } } : {}),
    name: [many ? shipmentNo : '', batches.length > 1 || !many ? (batch.parcels.length > 1 ? `${batch.parcels.length} 件` : parcelNoOf(batch.parcels[0])) : ''].filter(Boolean).join(' '),
    shipmentNo,
    route,
  }));
}

/** 一家渠道在挑的时候怎么写：走不通的说缘故。 */
const routeOption = ({ candidate, name, provider, account, issues }: ChannelRoute, names: LabelNames, connected: (account: string) => boolean): PickOption => ({
  value: candidate,
  first: name,
  second: issues.length ? issues.join('；') : [names.party(provider), account, connected(account) ? '由系统向渠道下单' : '要人到渠道那边下单'].filter(Boolean).join(' · '),
  disabled: issues.length > 0,
});

export function IssueForm({ shipments, rows = [], replaces, names, may, connected, onOpen, onForm, onIssued, ...sheet }: Omit<Extract<LabelForm, { kind: 'issue' }>, 'kind'> & LabelFormProps) {
  const read = useOnce(() => readTickets(shipments, rows));
  // 换一张：这几件是不是已经有人在换了。
  const others = useOnce(() => (replaces?.head.shipmentRequestId ? listLabelTransactions({ q: shipmentDisplayNoOf({ ...replaces.head, shipmentRequestId: replaces.head.shipmentRequestId }), pageSize: 200 }) : noTransactions()));
  const rivals = replaces && others.body ? replaces.parcels.filter(renewable).flatMap((row) => rivalOf(transactionsOf(others.body!.rows), replaces.id, [row.parcelId]) ? [row.parcelId] : []) : [];
  const rival = replaces && rivals.length ? rivalOf(transactionsOf(others.body?.rows ?? []), replaces.id, rivals) : undefined;
  const books = useRouteBooks();
  const customers = useCustomerNames();
  const refdata = useRefdataNames();
  const tries = useRef<IssueTries>(new Map());
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [by, setBy] = useState<'cheapest' | 'named'>('cheapest');
  const [mappings, setMappings] = useState<Record<string, string>>({});
  const [named, setNamed] = useState('');
  const [finished, setFinished] = useState<readonly Settled[]>([]);
  const many = shipments.length > 1;
  const write = useShipmentWrite({
    unsaved: !finished.length && (chosen !== null || by === 'named' || Object.keys(mappings).length > 0),
    unit: '笔',
    onDirty: sheet.onDirty,
    // 几批一起出的留在这里一批一批看：各走了哪家、面单号是什么，一句提示装不下。
    onDone: (said, results) => {
      onIssued?.();
      if (results.length > 1) setFinished(results);
      else sheet.onDone(said, results);
    },
  });
  const now = useMemo(() => new Date(), [read.body, books.books]);

  const tickets = read.body?.tickets ?? [];
  const wantedOf = (ticket: Ticket) => (replaces ? replaces.parcels.filter((row) => renewable(row) && !rivals.includes(row.parcelId)).map((row) => row.parcelId) : (ticket.row?.parcels.map((parcel) => parcel.parcelId) ?? []));
  const wanted = tickets.flatMap(wantedOf);
  const stopping = tickets.flatMap(({ view }) => view.declaredParcels.filter(wantsStop).map((parcel) => parcel.parcelId)).filter((parcel) => wanted.includes(parcel));
  // 客户要停的先不勾：出了又得作废。
  const parcels = chosen ?? wanted.filter((parcel) => !stopping.includes(parcel));

  // 同一个业务范围、同一版产品的几票走同一套渠道安排，合在一起问一次。
  const groupOf = ({ view }: Ticket) => [view.commercialScope ?? '', view.requestedServiceProduct ?? '', productVersionAt(view.requestedServiceProduct ?? '', books.products, view.receivedAt)].join('|');
  const groups = [...new Set(tickets.map(groupOf))].map((key) => {
    const [scope, product, version] = key.split('|');
    const options = books.mappings === null ? [] : product ? mappingsInForceFor(product, books.mappings, now, version) : [...new Set(books.mappings.map((row) => row.productObjectId))].flatMap((each) => mappingsInForceFor(each, books.mappings ?? [], now));
    return { key, scope, product, options, mapping: options.length === 1 ? options[0].mappingId : (mappings[key] ?? ''), sourcing: books.sourcings?.find((row) => row.scope === scope) };
  });
  type Group = (typeof groups)[number];
  const stuckOf = (ticket: Ticket, group: Group): string => {
    if (!wantedOf(ticket).length) return '没有要出面单的件了';
    if (!group.scope) return '运单上没记是按哪个业务范围接的单，挑不了渠道';
    if (by === 'cheapest' && books.ready && books.mappings !== null && !group.options.length) return `${group.product ? names.product(group.product) : '各产品'}还没定走哪些渠道，先到「产品与渠道」定好`;
    if (by === 'cheapest' && books.ready && books.sourcings !== null && !group.sourcing) return `业务范围「${names.scope(group.scope)}」还没定从哪几家渠道里选，先到「渠道怎么选」定好`;
    return '';
  };
  const placed = tickets.map((ticket) => {
    const group = groups.find((each) => each.key === groupOf(ticket)) as Group;
    return { ticket, group, stuck: stuckOf(ticket, group) };
  });
  // 几票一起出时，一件都不出的那一票不用替它挑渠道。
  const going = placed.filter(({ ticket, stuck }) => !stuck && (!many || wantedOf(ticket).some((parcel) => parcels.includes(parcel))));

  // 指定一家：几票的业务范围与签约公司都一样，才指得到同一家。
  const entityOf = ({ ticket, group }: (typeof placed)[number]) => (books.keys ? legalEntityOf(books.keys, ticket.view, group.scope) : '');
  const oneScope = new Set(going.map((each) => `${each.group.scope}|${entityOf(each)}`)).size <= 1;
  const first = going[0];
  const routes = (group: Group | undefined, entity: string) => (group?.sourcing ? routesOf(group.sourcing, books.books, now, entity || undefined).filter((route) => allowed(group.sourcing!, route.candidate)) : []);
  const namedRoutes = first && oneScope ? routes(first.group, entityOf(first)) : [];
  const basis = namedRoutes.find((route) => route.candidate === named)?.basis;

  const jobs = going.flatMap(({ ticket, group }) => {
    const mine = wantedOf(ticket).filter((parcel) => parcels.includes(parcel));
    const route: Route | null = by === 'cheapest' ? { by, scope: group.scope, mapping: group.mapping } : basis ? { by, basis: { ...basis, responsibilityBasis: ticket.view.commercialResolution ?? '' } } : null;
    return route && mine.length ? batchPlans(ticket, mine, route, { many, replaces }).map((plan) => issueJob(plan, { tries: tries.current, connected, channelName: names.channel })) : [];
  });
  const needsMapping = by === 'cheapest' && going.some(({ group }) => !group.mapping);
  // 少了这一册就说不出走哪几家：先让人再读一次，不摆一颗按了没有反应的钮。
  const lacking = by === 'cheapest' ? (books.mappings === null ? '「产品走哪些渠道」' : '') : books.sourcings === null ? '「渠道怎么选」' : '';
  const issues = {
    parcels: write.tried && !parcels.length ? '至少勾一件' : undefined,
    mapping: (group: Group) => (write.tried && by === 'cheapest' && !group.mapping ? '选走哪一套渠道安排' : undefined),
    named: write.tried && by === 'named' && !basis ? '选用哪一家' : undefined,
  };
  const results = finished.length ? finished : write.results;
  const over = finished.length > 0 || allSettled(jobs, write.results);
  const reading = !read.failed && (!read.body || !books.ready || (!others.body && !others.failed));
  const only = tickets.length === 1 ? tickets[0] : undefined;
  const customer = only ? customerDisplayOf(only.view, customers).text : '';
  const intro = read.body
    ? only
      ? [shipmentDisplayNoOf(only.view), customer, only.view.requestedServiceProduct ? names.product(only.view.requestedServiceProduct) : '没报产品', only.view.destination?.countryCode ? `到 ${countryLabel(only.view.destination.countryCode, refdata)}` : ''].filter(Boolean).join(' · ')
      : `${tickets.length} 票，一票一票往下办；中间哪一票没出成，不影响后面的`
    : '正在读运单';
  const pickOptions: PickOption[] = tickets.flatMap((ticket) =>
    wantedOf(ticket).map((parcel) => {
      const row = ticket.row?.parcels.find((each) => each.parcelId === parcel);
      const why = row && !replaces ? whyUnlabelled(row) : null;
      return {
        value: parcel,
        first: (
          <>
            <span className="font-mono">{parcelNoOf(parcel)}</span>
            {many ? <span className="ml-2 text-idpxyz-breadcrumb">{shipmentDisplayNoOf(ticket.view)}</span> : null}
          </>
        ),
        second: [weightText(ticket.view, parcel), why && why.kind !== 'never' ? why.text : '', stopping.includes(parcel) ? stoppingWord : ''].filter(Boolean).join(' · '),
        numbers: [parcelNoOf(parcel), row?.customerParcelNumber ?? ''].filter(Boolean),
      };
    }),
  );
  const asksParcels = !many && (pickOptions.length > 1 || stopping.length > 0);
  // 全都已经在换的那一票，下面那一句带着链接说，这里不再说一遍。
  const refused = placed.filter(({ ticket, stuck }) => stuck && !(rival && !wantedOf(ticket).length));

  return (
    <FormFrame
      icon={Tag}
      title={replaces ? '换一张面单' : many ? `出 ${shipments.length} 票的面单` : '出面单'}
      intro={intro}
      write={{ ...write, doing: write.doing || '正在出面单…' }}
      submit={over || reading || read.failed || !going.length || lacking ? null : replaces ? '出新的一张' : jobs.length > 1 ? `出 ${jobs.length} 笔` : '出面单'}
      onSubmit={() => void write.write(!jobs.length || needsMapping || !parcels.length, jobs)}
      onClose={sheet.onClose}
    >
      {read.failed ? <ReadAgain what="这几票的运单" retry={read.retry} /> : null}
      {reading ? <p className="type-body text-idpxyz-breadcrumb">正在读运单和渠道……</p> : null}
      <Outcomes results={results} single={shipments.length === 1 && results.length === 1} onTransaction={(id) => onOpen({ kind: 'transaction', id })} onDecision={(id, tied) => (tied && may(labelTieRuling) ? onForm({ kind: 'rule', decision: id, parcels: results.find((result) => result.decision === id)?.parcels }) : onOpen({ kind: 'decision', id }))} />
      {reading || read.failed || finished.length ? null : (
        <>
          {read.body?.unread ? <Note>有 {read.body.unread} 票没读到，这次不出它们。</Note> : null}
          {books.unread.length ? <Note>{books.unread.join('、')}没有读到，下面哪家走得通可能说不准；按下去由系统再核一遍。</Note> : null}
          {refused.length ? (
            <Note>
              {many ? <>这 {refused.length} 票出不了：</> : null}
              {refused.map(({ ticket, stuck }) => (
                <span key={ticket.id} className="block">
                  {many ? `${shipmentDisplayNoOf(ticket.view)}：` : ''}
                  {stuck}。
                </span>
              ))}
            </Note>
          ) : null}
          {rival ? (
            <Note>
              {rivals.length < (replaces?.parcels.filter(renewable).length ?? 0) ? `${rivals.map(parcelNoOf).join('、')} ` : ''}已经有一笔换单（{transactionPill(rival).label}），不用再建。
              <button type="button" className={linkClass} onClick={() => onOpen({ kind: 'transaction', id: rival.id })}>
                看那一笔
              </button>
            </Note>
          ) : null}
          {replaces && going.length ? <Note>新的一张出好以后，原来那一张自动标成换掉。渠道那边的旧单要不要作废，另在原来那一张上办。</Note> : null}
          {asksParcels && going.length ? <Pick label={replaces ? '换哪几件' : '出哪几件'} many options={pickOptions} chosen={parcels} issue={issues.parcels} onChange={setChosen} /> : null}
          {many && stopping.length ? <Note>有 {stopping.length} 件客户要停，这次不出。先到运单上定去向；定了照常送的再出。</Note> : null}
          {only && !asksParcels && going.length && !replaces ? (
            <p className="type-body text-idpxyz-text">
              <span className="font-mono">{parcelNoOf(wanted[0])}</span>
              <span className="ml-2 text-idpxyz-breadcrumb">{weightText(only.view, wanted[0])}</span>
            </p>
          ) : null}
          {going.length ? (
            <Slot label="用哪家渠道" as="div">
              <Choice
                label="用哪家渠道"
                value={by}
                options={[
                  { value: 'cheapest', label: '系统选最便宜的' },
                  { value: 'named', label: '指定一家' },
                ]}
                onChange={(next) => {
                  setBy(next);
                  write.edited();
                }}
              />
            </Slot>
          ) : null}
          {going.length && lacking ? <ReadAgain what={lacking} retry={books.refresh} /> : null}
          {going.length && by === 'cheapest' && !lacking
            ? groups
                .filter((group) => going.some((each) => each.group === group))
                .map((group) => {
                  const mapping = group.options.find((row) => row.mappingId === group.mapping);
                  const entity = first && oneScope ? entityOf(first) : '';
                  const compared = routes(group, entity).filter((route) => !mapping || mapping.channels.includes(route.candidate));
                  const absent = (mapping?.channels ?? []).filter((channel) => !compared.some((route) => route.candidate === channel));
                  return (
                    <div key={group.key} className="space-y-3">
                      {groups.length > 1 ? <p className="type-body font-semibold text-idpxyz-textBright">{[names.scope(group.scope), group.product ? names.product(group.product) : '没报产品'].join(' · ')}</p> : null}
                      {group.options.length > 1 ? (
                        <Slot label="走哪一套渠道安排" must issue={issues.mapping(group)}>
                          <select className={inputClass} data-wrong={issues.mapping(group) ? '' : undefined} value={group.mapping} onChange={(event) => setMappings({ ...mappings, [group.key]: event.target.value })}>
                            <option value="">未选</option>
                            {group.options.map((row) => (
                              <option key={row.mappingId} value={row.mappingId}>
                                {[group.product ? '' : names.product(row.productObjectId), `${row.productVersionLabel} 版`].filter(Boolean).join(' ')}：{row.channels.map(names.channel).join('、')}（{row.mappingId}）
                              </option>
                            ))}
                          </select>
                        </Slot>
                      ) : null}
                      {mapping ? <Compared routes={compared} absent={absent.map(names.channel)} unsure={books.unread.length > 0} prices={only && parcels.length ? compareHash(compared, only.view, parcels[0]) : ''} /> : null}
                    </div>
                  );
                })
            : null}
          {going.length && by === 'named' && !lacking ? (
            oneScope ? (
              namedRoutes.length ? (
                <Pick label="指定哪一家" options={namedRoutes.map((route) => routeOption(route, names, connected))} chosen={named ? [named] : []} issue={issues.named} onChange={([next]) => setNamed(next)} />
              ) : (
                <Note>业务范围「{first ? names.scope(first.group.scope) : ''}」还没定过能走哪几家渠道，先到「渠道怎么选」定好。</Note>
              )
            ) : (
              <Note>这几票的业务范围或签约公司不一样，指定不了同一家。让系统选，或者分开出。</Note>
            )
          ) : null}
          {jobs.length > 1 ? <Hint>重量尺寸不一样的、照不同一张再出的，各出一笔：这次一共 {jobs.length} 笔。</Hint> : null}
        </>
      )}
    </FormFrame>
  );
}

const noTransactions = async () => ({ kind: 'outcome' as const, status: 200, body: { rows: [] as LabelTransactionRow[] } });

/** 比价时从哪几家里挑，挑不了的各是什么缘故。 */
function Compared({ routes, absent, unsure, prices }: { routes: readonly ChannelRoute[]; absent: readonly string[]; unsure: boolean; /** 去「计价试算」把几家的价摆开看。 */ prices: string }) {
  const good = routes.filter((route) => !route.issues.length);
  const bad = [...routes.filter((route) => route.issues.length).map((route) => ({ name: route.name, why: route.issues.join('；') })), ...absent.map((name) => ({ name, why: '「渠道怎么选」里没有它，或客户不许走' }))];
  return (
    <div className="space-y-1 type-body text-idpxyz-text">
      {prices ? (
        <a className={linkClass + ' float-right'} href={prices} title="照这件货的重量尺寸，在「计价试算」里把几家的价摆在一起">
          各家什么价
        </a>
      ) : null}
      <p>{good.length ? `从这 ${good.length} 家里挑最便宜的：${good.map((route) => route.name).join('、')}` : unsure ? '有几册没读到，说不准哪几家走得通' : '照现在登的，一家都走不通'}</p>
      {bad.length ? (
        <details>
          <summary className="cursor-pointer text-idpxyz-breadcrumb">另有 {bad.length} 家这次比不了</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-idpxyz-breadcrumb">
            {bad.map(({ name, why }) => (
              <li key={name}>
                {name}：{why}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

// ── 几家一样便宜，定一家 ──

interface Tie {
  decision: ChannelSelectionDecisionRecord;
  ticket: Ticket | null;
}
async function readTie(id: string): Promise<ApiResult<Tie>> {
  const answer = await findChannelSelectionDecision(id);
  if (answer.kind !== 'outcome') return answer;
  const { decision } = answer.body;
  if (!decision.shipmentRequest) return { ...answer, body: { decision, ticket: null } };
  const read = await readTickets([decision.shipmentRequest], []);
  return read.kind === 'outcome' ? { ...answer, body: { decision, ticket: read.body.tickets[0] ?? null } } : read;
}
export function RuleTieForm({ decision: id, parcels: asked, names, connected, onOpen, ...sheet }: Omit<Extract<LabelForm, { kind: 'rule' }>, 'kind'> & LabelFormProps) {
  const read = useOnce(() => readTie(id));
  const tries = useRef<IssueTries>(new Map());
  const [candidate, setCandidate] = useState('');
  const [basis, setBasis] = useState('');
  const [chosen, setChosen] = useState<string[] | null>(null);
  const write = useShipmentWrite({ unsaved: !!candidate || !!basis || chosen !== null, onDirty: sheet.onDirty, onDone: sheet.onDone });
  const decision = read.body?.decision;
  const ticket = read.body?.ticket;
  const tied = decision?.candidates.filter((each) => each.outcome === 'TIED') ?? [];
  // 定一家只管这一件；同一票里重量尺寸一样、照同一笔再出的几件，比出来也一样，一起定掉。
  const peers = useMemo(() => {
    const parcel = decision?.parcel;
    if (!ticket?.row || !parcel) return [];
    return batchesOf(ticket.row.parcels.map((each) => each.parcelId), ticket.view.declaredParcels, ticket.row.parcels).find((batch) => batch.parcels.includes(parcel))?.parcels ?? [];
  }, [decision, ticket]);
  const stopping = ticket?.view.declaredParcels.filter(wantsStop).map((parcel) => parcel.parcelId) ?? [];
  const carried = peers.filter((parcel) => asked?.includes(parcel));
  const parcels = chosen ?? (carried.length ? carried : peers.filter((parcel) => !stopping.includes(parcel)));
  const jobs =
    decision && ticket && candidate && parcels.length
      ? batchPlans(ticket, parcels, { by: 'ruled', scope: decision.scope, mapping: decision.mapping, candidate, basis: basis.trim() }, { many: false }).map((plan) => issueJob(plan, { tries: tries.current, connected, channelName: names.channel }))
      : [];
  const gone = !!read.body && !peers.length;
  const reading = !read.body && !read.failed;
  return (
    <FormFrame
      icon={Scale}
      title="几家一样便宜，定一家"
      intro={ticket ? `${shipmentDisplayNoOf(ticket.view)}${plural(parcels.length) ? ` · ${plural(parcels.length)}` : ''}` : reading ? '正在读这一次比价' : '定用哪家'}
      write={{ ...write, doing: '正在出面单…' }}
      submit={reading || read.failed || gone || allSettled(jobs, write.results) ? null : '用这家出面单'}
      onSubmit={() => void write.write(!candidate || !basis.trim() || !parcels.length, jobs)}
      onClose={sheet.onClose}
    >
      {read.failed ? <ReadAgain what="这一次比价" retry={read.retry} /> : null}
      {reading ? <p className="type-body text-idpxyz-breadcrumb">正在读……</p> : null}
      <Outcomes results={write.results} single onTransaction={(transaction) => onOpen({ kind: 'transaction', id: transaction })} />
      {gone ? <Note>{decision?.parcel ? '这一件现在不用出面单了：刚有人出过，或者取消、定了别的去向。' : '这一次比价没记是哪一件，这里定不了；到「要出面单」里重新出一次。'}</Note> : null}
      {read.body && !gone ? (
        <>
          <Pick label="用哪家" options={tied.map((each) => ({ value: each.candidate, first: names.channel(each.candidate), second: costText(each) }))} chosen={candidate ? [candidate] : []} issue={write.tried && !candidate ? '选一家' : undefined} onChange={([next]) => setCandidate(next)} />
          {ticket && (peers.length > 1 || stopping.includes(peers[0])) ? <Pick label={peers.length > 1 ? '这几件重量尺寸一样，一起定' : '出这一件'} many options={peers.map((parcel) => ({ value: parcel, first: <span className="font-mono">{parcelNoOf(parcel)}</span>, second: [weightText(ticket.view, parcel), stopping.includes(parcel) ? stoppingWord : ''].filter(Boolean).join(' · '), numbers: [parcelNoOf(parcel)] }))} chosen={parcels} issue={write.tried && !parcels.length ? '至少勾一件' : undefined} onChange={setChosen} /> : null}
          <Line label="为什么定这家" value={basis} placeholder="如：这家收得早，赶得上今晚的班" issue={write.tried && !basis.trim() ? '写一句为什么' : undefined} hint="留在这一次比价上，以后查得到是谁、凭什么定的。" onChange={setBasis} />
        </>
      ) : null}
    </FormFrame>
  );
}
