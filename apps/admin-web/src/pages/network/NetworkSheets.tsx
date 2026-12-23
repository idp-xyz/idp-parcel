// 「网络与网点」右栏里只看的那几张：一条线路逐站逐段看、一个网点、一条运输、一个服务区域、一项服务怎么选线。
import type { ReactNode } from 'react';
import { CircleAlert, CornerDownRight, MapPin, MapPinned, Route, Scale, Truck, Warehouse, Waypoints, type LucideIcon } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { countryLabel, currencyMinorScale } from '../refdata-names';
import { DetailRow } from '../party/detail-primitives';
import { dayText } from '../party/party-network';
import { linkClass, Sheet } from '../party/party-workspace-parts';
import { policyHash } from './network-address';
import { priceCardHash } from '../pricing/price-card-address';
import { majorOfMinor } from '../settlement/money';
import { technicalRows } from '../settlement/ops-ui';
import { clockText, lineTitle, nodeName, partPlace, problemAt, shownOf, spanText, type AreaEntry, type ConnectionEntry, type Halt, type LineEntry, type NetworkBook, type NodeEntry, type Part, type Problem, type ServiceEntry } from './network-book';
import { momentText } from './network-fields';
import { timeZoneLabel } from './network-rows';
import { standingWords } from './network-tree';
import { costText, haltText, partMinutes, postalText, usableNote } from './NetworkTree';
import { VersionHistorySection } from './VersionHistorySection';

export interface SheetAction {
  label: string;
  title?: string;
  /** 平时该先办的那一枚。 */
  main?: boolean;
  /** 靠左摆开的那一枚：停运。 */
  apart?: boolean;
  run: () => void;
}
interface SheetProps {
  book: NetworkBook;
  actions: readonly SheetAction[];
  /** 办这一处缺口；不能登记的人不给。 */
  fixOf: (problem: Problem) => { label: string; run: () => void } | null;
  onOpen: (key: string) => void;
  onClose: () => void;
}

function Frame({ icon, title, intro, actions, onClose, children }: { icon: LucideIcon; title: string; intro: ReactNode; actions: readonly SheetAction[]; onClose: () => void; children: ReactNode }) {
  return (
    <>
      <Sheet {...{ icon, title, intro, onClose }}>
        <div className="space-y-5 pb-5 type-body text-idpxyz-text">{children}</div>
      </Sheet>
      {actions.length ? (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-idpxyz-border px-5 py-3">
          {actions.map((a) => (
            <Button key={a.label} type="button" size="sm" variant={a.main ? 'default' : a.apart ? 'ghost' : 'outline'} className={a.main ? primaryActionClass : a.apart ? 'mr-auto' : ''} title={a.title} onClick={a.run}>
              {a.label}
            </Button>
          ))}
        </div>
      ) : null}
    </>
  );
}
const Links = ({ items, onOpen, none }: { items: readonly { key: string; label: string }[]; onOpen: (key: string) => void; none: string }) =>
  items.length ? (
    <span className="flex flex-col items-start gap-1">
      {items.map((item) => (
        <button key={item.key} type="button" className={linkClass + ' !whitespace-normal text-left'} onClick={() => onOpen(item.key)}>
          {item.label}
        </button>
      ))}
    </span>
  ) : (
    <span className="text-idpxyz-breadcrumb">{none}</span>
  );
const lineItems = (book: NetworkBook, lines: readonly LineEntry[]) => lines.map((l) => ({ key: `line:${l.scopes[0]}/${l.code}`, label: `${lineTitle(book, l)}（${l.code}）` }));
const areaItems = (areas: readonly AreaEntry[]) => areas.map((a) => ({ key: 'area:' + a.code, label: `${countryLabel(a.country)} ${postalText(a)}` }));
const nodeItems = (book: NetworkBook, codes: readonly string[]) => codes.map((code) => ({ key: 'node:' + code, label: nodeName(book, code) }));

/** 停着、将要停的几条，就地恢复。 */
function Halts({ halts, onLift }: { halts: readonly Halt[]; onLift: ((halt: Halt) => void) | null }) {
  const live = halts.filter((h) => h.state !== 'over');
  return live.length ? (
    <ul className="space-y-2">
      {live.map((halt) => (
        <li key={halt.code} role="status" className="flex items-start gap-2 rounded-lg border border-[color:var(--ds-status-warning-border)] px-3 py-2">
          <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[color:var(--ds-status-warning-fg)]" />
          <span className="min-w-0 flex-1">
            {haltText(halt)}
            <span className="block text-idpxyz-breadcrumb">
              {halt.record.source}，{momentText(halt.record.effectiveAt ?? '')} 起
            </span>
          </span>
          {onLift ? (
            <Button type="button" size="sm" variant="outline" onClick={() => onLift(halt)}>
              {halt.state === 'coming' ? '不停了' : '恢复'}
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  ) : null;
}

function PartLine({ part, problem, fix, book, onOpen }: { part: Part; problem?: Problem; fix: { label: string; run: () => void } | null; book: NetworkBook; onOpen: (key: string) => void }) {
  const Icon = part.kind === 'stop' ? MapPin : part.kind === 'leg' ? CornerDownRight : Truck;
  const times = part.kind === 'stop' ? [partMinutes(part), part.cutoff === undefined ? '' : `${clockText(part.cutoff)} 截单`] : [part.minutes === undefined ? '' : `${part.kind === 'leg' ? '路上' : '派送'} ${spanText(part.minutes)}`, part.kind === 'delivery' && part.departure !== undefined ? `${clockText(part.departure)} 出车` : ''];
  const { cost, zone } = part.kind === 'stop' ? { cost: undefined, zone: undefined } : part;
  return (
    <li className={'flex items-start gap-2 ' + (part.kind === 'leg' ? 'pl-5' : '')}>
      <Icon aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
      <span className="min-w-0 flex-1">
        {part.kind === 'stop' ? (
          <button type="button" className={linkClass + ' !type-value font-semibold'} onClick={() => onOpen('node:' + part.code)}>
            {nodeName(book, part.code)}
          </button>
        ) : part.kind === 'leg' && part.code ? (
          <button type="button" className={linkClass} title={part.code} onClick={() => onOpen('connection:' + part.code)}>
            运到 {nodeName(book, part.to)}
          </button>
        ) : (
          <span className="type-value text-idpxyz-textBright">派送给收件人</span>
        )}
        <span className="block text-idpxyz-text">{times.filter(Boolean).join('，')}</span>
        {cost ? (
          <span className="block">
            成本照{' '}
            <a className={linkClass} href={cost.kind === 'INTERNAL_POLICY' ? policyHash(cost.reference) : priceCardHash(cost.reference.split('/')[0])}>
              {costText(cost.reference)}
            </a>
            {cost.kind === 'INTERNAL_POLICY' ? '（内部价格）' : ''}
            {zone ? `，按 ${zone.zone} 区` : ''}
          </span>
        ) : null}
        {problem ? (
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[color:var(--ds-status-warning-fg)]">
            {problem.here ?? problem.say}
            {fix ? (
              <button type="button" className={linkClass} onClick={fix.run}>
                {fix.label}
              </button>
            ) : null}
          </span>
        ) : null}
      </span>
    </li>
  );
}

export function LineSheet({ line, book, scopeName, actions, fixOf, onOpen, onClose }: SheetProps & { line: LineEntry; scopeName: (scope: string) => string }) {
  const state = standingWords(line, dayText);
  const placed = new Set(line.parts.map(partPlace));
  // 说得出在哪一站哪一段的写在那一行里，其余的（选线规则、整条停运）摆在上面。
  const loose = line.problems.filter((p) => p.later || !p.at || !placed.has(p.at));
  return (
    <Frame icon={Waypoints} title={lineTitle(book, line)} intro={`${line.code} · 给${line.scopes.map(scopeName).join('、')}用`} {...{ actions, onClose }}>
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill label={state.label} tone={state.tone} />
        {line.minutes === undefined ? null : <span>全程 {spanText(line.minutes)}，不算等截单和等出车</span>}
      </div>
      {line.now && line.next ? <p role="status">排着新的一版，{dayText(line.next.effectiveFrom ?? '')} 起用。</p> : null}
      {loose.length ? (
        <ul className="space-y-2">
          {loose.map((problem) => {
            const fix = fixOf(problem);
            return (
              <li key={problem.say} className="flex items-start gap-2 rounded-lg border border-[color:var(--ds-status-warning-border)] px-3 py-2">
                <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[color:var(--ds-status-warning-fg)]" />
                <span className="min-w-0 flex-1">{problem.say}</span>
                {fix ? (
                  <Button type="button" size="sm" variant="outline" onClick={fix.run}>
                    {fix.label}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      <section aria-label="逐站逐段">
        <ol className="space-y-3">
          {line.parts.map((part) => {
            const own = problemAt(line, part);
            return <PartLine key={partPlace(part)} problem={own} fix={own ? fixOf(own) : null} {...{ part, book, onOpen }} />;
          })}
        </ol>
      </section>
      <dl>
        <DetailRow label="从哪里收">
          <Links items={areaItems(line.origins)} none="还没有服务区域" {...{ onOpen }} />
        </DetailRow>
        <DetailRow label="派到哪里">
          <Links items={areaItems(line.destinations)} none="还没有服务区域" {...{ onOpen }} />
        </DetailRow>
      </dl>
      <VersionHistorySection family="line" row={line.shown} />
      <TechnicalDetails
        rows={technicalRows([
          { label: '线路编码', value: line.code },
          { label: '运输编码', value: line.shown.segments?.join(' → ') },
          { label: '适用服务', value: line.scopes.join('、') },
          { label: '时区', value: line.shown.businessTimezone },
          { label: '版本号', value: String(line.shown.version) },
        ])}
      />
    </Frame>
  );
}

export function NodeSheet({ node, book, actions, onOpen, onLift, onClose }: Omit<SheetProps, 'fixOf'> & { node: NodeEntry; onLift: ((halt: Halt) => void) | null }) {
  const times = node.calendar && shownOf(node.calendar);
  const note = usableNote(node);
  const roads = (list: readonly ConnectionEntry[], end: 'from' | 'to') => list.map((c) => ({ key: 'connection:' + c.code, label: `${end === 'to' ? '到' : '从'} ${nodeName(book, c[end])}` }));
  return (
    <Frame icon={Warehouse} title={node.name} intro={`${node.code} · ${timeZoneLabel(node.zone)}`} {...{ actions, onClose }}>
      {note ? <StatusPill label={note.label} tone={note.tone} /> : null}
      <Halts halts={node.halts} {...{ onLift }} />
      <dl>
        <DetailRow label="处理">{times?.processingMinutes === undefined ? '没写，经过它的线路排不出时间' : times.processingMinutes ? spanText(times.processingMinutes) : '不停留'}</DetailRow>
        <DetailRow label="截单">{times?.cutoffLocalMinute === undefined ? '随到随处理' : `${clockText(times.cutoffLocalMinute)}，过了算第二天的货`}</DetailRow>
        <DetailRow label="末端派送">{times?.deliveryMinutes === undefined ? '不派送' : `${spanText(times.deliveryMinutes)}，${times.deliveryDepartureLocalMinute === undefined ? '处理好马上出车' : `每天 ${clockText(times.deliveryDepartureLocalMinute)} 出车`}`}</DetailRow>
        <DetailRow label="揽收哪里">
          <Links items={areaItems(node.collects)} none="没有服务区域由它揽收" {...{ onOpen }} />
        </DetailRow>
        <DetailRow label="派送哪里">
          <Links items={areaItems(node.delivers)} none="没有服务区域由它派送" {...{ onOpen }} />
        </DetailRow>
        <DetailRow label="发往">
          <Links items={roads(node.out, 'to')} none="没有从它出发的运输" {...{ onOpen }} />
        </DetailRow>
        <DetailRow label="从哪来">
          <Links items={roads(node.into, 'from')} none="没有到它的运输" {...{ onOpen }} />
        </DetailRow>
        <DetailRow label="经过的线路">
          <Links items={lineItems(book, node.lines)} none="没有线路经过" {...{ onOpen }} />
        </DetailRow>
      </dl>
      <VersionHistorySection family="node" row={shownOf(node)} />
      {times ? (
        <VersionHistorySection family="service-calendar" row={times} title="处理和派送时间的各版" />
      ) : null}
      <TechnicalDetails
        rows={technicalRows([
          { label: '网点编码', value: node.code },
          { label: '时区', value: node.zone },
          { label: '版本号', value: String(shownOf(node).version) },
        ])}
      />
    </Frame>
  );
}

export function ConnectionSheet({ connection, book, actions, onOpen, onLift, onClose }: Omit<SheetProps, 'fixOf'> & { connection: ConnectionEntry; onLift: ((halt: Halt) => void) | null }) {
  const times = connection.calendar && shownOf(connection.calendar);
  const note = usableNote(connection);
  return (
    <Frame icon={Route} title={`${nodeName(book, connection.from)} → ${nodeName(book, connection.to)}`} intro={`运输 ${connection.code}`} {...{ actions, onClose }}>
      {note ? <StatusPill label={note.label} tone={note.tone} /> : null}
      <Halts halts={connection.halts} {...{ onLift }} />
      <dl>
        <DetailRow label="路上多久">{times?.bufferMinutes === undefined ? '没写，用它的线路排不出时间' : spanText(times.bufferMinutes)}</DetailRow>
        <DetailRow label="两头">
          <Links items={nodeItems(book, [connection.from, connection.to])} none="" {...{ onOpen }} />
        </DetailRow>
        <DetailRow label="用它的线路">
          <Links items={lineItems(book, connection.lines)} none="没有线路用它" {...{ onOpen }} />
        </DetailRow>
      </dl>
      <VersionHistorySection family="connection" row={shownOf(connection)} />
      {times ? (
        <VersionHistorySection family="service-calendar" row={times} title="路上多久的各版" />
      ) : null}
      <TechnicalDetails
        rows={technicalRows([
          { label: '运输编码', value: connection.code },
          { label: '出发网点编码', value: connection.from },
          { label: '到达网点编码', value: connection.to },
          { label: '时区', value: shownOf(connection).businessTimezone },
          { label: '版本号', value: String(shownOf(connection).version) },
        ])}
      />
    </Frame>
  );
}

export function AreaSheet({ area, book, actions, onOpen, onClose }: Omit<SheetProps, 'fixOf'> & { area: AreaEntry }) {
  const note = usableNote(area);
  return (
    <Frame icon={MapPinned} title={`${countryLabel(area.country)} ${postalText(area)}`} intro={`服务区域 ${area.code}`} {...{ actions, onClose }}>
      {note ? <StatusPill label={note.label} tone={note.tone} /> : null}
      <dl>
        <DetailRow label="邮编">{area.prefixes.length ? `以 ${area.prefixes.join('、')} 开头` : '不分邮编，整个国家或地区'}</DetailRow>
        <DetailRow label="揽收网点">
          <Links items={nodeItems(book, area.origins)} none="不从这里收货" {...{ onOpen }} />
        </DetailRow>
        <DetailRow label="派送网点">
          <Links items={nodeItems(book, area.destinations)} none="不往这里派送" {...{ onOpen }} />
        </DetailRow>
        <DetailRow label="走这里的线路">
          <Links items={lineItems(book, area.lines)} none="没有线路用它" {...{ onOpen }} />
        </DetailRow>
      </dl>
      <VersionHistorySection family="service-area" row={shownOf(area)} />
      <TechnicalDetails
        rows={technicalRows([
          { label: '区域编码', value: area.code },
          { label: '国家代码', value: area.country },
          { label: '版本号', value: String(shownOf(area).version) },
        ])}
      />
    </Frame>
  );
}

export function ServiceSheet({ service, book, scopeName, actions, onOpen, onClose }: Omit<SheetProps, 'fixOf'> & { service: ServiceEntry; scopeName: (scope: string) => string }) {
  const held = service.rules[0] ?? service.follows ?? service.coming;
  const rule = held && shownOf(held);
  const threshold = rule?.autoRerouteImprovementThresholdMinor;
  const currency = rule?.comparisonCurrency ?? '';
  const scale = currencyMinorScale(currency);
  return (
    <Frame icon={Scale} title={`${scopeName(service.scope)}怎么选线路`} intro={service.follows ? '没有单独定，跟着整个网络产品' : `${service.lines.filter((l) => l.standing !== 'ended').length} 条线路`} {...{ actions, onClose }}>
      {service.rules.length > 1 ? (
        <p role="alert" className="text-idpxyz-danger">
          有 {service.rules.length} 份规则同时在用（{service.rules.map((r) => r.code).join('、')}），系统选不出来。改掉其中一份管的服务，只留一份。
        </p>
      ) : null}
      {rule ? (
        <dl>
          <DetailRow label="怎么挑">{rule.rankingForm ? '各段成本加起来最低的一条' : '没有写怎么挑，选不出来'}</DetailRow>
          <DetailRow label="比较币种">{currency || '没定，各段币种不同时不比'}</DetailRow>
          <DetailRow label="不再改道">{rule.freezeRemainingSegments === undefined ? <span className="text-[color:var(--ds-status-warning-fg)]">没定，包裹在途中每次复核都判不成</span> : rule.freezeRemainingSegments ? `还剩 ${rule.freezeRemainingSegments} 段路时` : '随时可改'}</DetailRow>
          <DetailRow label="发现更便宜的">{threshold === undefined || !rule.autoRerouteForm ? '提醒人来定' : `省 ${scale === undefined ? `${threshold} 最小单位` : majorOfMinor(BigInt(threshold), scale)} ${currency} 以上自动改`}</DetailRow>
          {service.coming && !service.rules.length ? <DetailRow label="起用">{momentText(rule.effectiveFrom ?? '')}</DetailRow> : null}
        </dl>
      ) : (
        <p>几条线路都走得通时，系统不知道挑哪条，运单定不下路线。</p>
      )}
      <section aria-label="线路" className="space-y-2">
        <h3 className="type-body font-semibold text-idpxyz-textBright">线路</h3>
        <Links items={lineItems(book, service.lines)} none="还没有线路" {...{ onOpen }} />
      </section>
      {held ? <VersionHistorySection family="route-strategy" row={shownOf(held)} /> : null}
      {held && rule ? (
        <TechnicalDetails
          rows={technicalRows([
            { label: '规则编码', value: held.code },
            { label: '适用服务', value: rule.applicableScopes?.join('、') },
            { label: '排序方式码', value: rule.rankingForm },
            { label: '版本号', value: String(rule.version) },
          ])}
        />
      ) : null}
    </Frame>
  );
}
