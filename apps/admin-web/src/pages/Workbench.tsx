import { usePersonalStorage } from '../shell/view-scope';
import { useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle, ChevronRight, RefreshCw, Search } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { parcelNavigationSections, pageTitleById, sidebarIconMap } from '../navigation';
import { statusToneBanner, statusToneText } from '../components/status-tone';
import { listRecentObjects, recentObjectHash, type RecentObject } from './my-work/recent-objects';
import { listSavedViews, savedViewHash, type SavedView } from './my-work/saved-views';
import { useNavigationStanding } from './use-navigation-standing';
import { useOperatorBinding } from './use-operator-binding';
import { businessAccessNote, mayOpenPage, nothingOpenTo, type NavigationStanding } from '../navigation-access';
import { ensureSession } from '../auth/oidc';
import { ReloginButton } from '../auth/ReloginButton';
import { subjectWord } from './operator-access/operator-names';
import { moduleTitleOf } from './my-work/shared';
import { hashWithQueryValue, ADDRESS_KEYWORD_PARAM } from '../templates/address-query';
import { GoLiveCard } from './golive/GoLiveCard';
import { mayAdministerAccess, type HeldGrants } from './operator-grants';
import { uncountedQueuePages, workQueues, type OutgoingItem, type WorkQueueSpec } from './my-work/work-queue-registry';
import { useDutyStanding, useWorkQueueRefresh, useWorkQueueSnapshot } from './my-work/work-queue-store';
import {
  countText,
  groupedQueues,
  longestWaitOf,
  standingSentence,
  unagedCountOf,
  waitBucketCounts,
  waitBuckets,
  waitIsLowerBound,
  waitText,
  type DutyStanding,
  type QueueLine,
  type QueueReading,
} from './my-work/work-queues';

// 工作台答一个问题：现在有什么在等我处理、哪件最急，点一下去办；其次是回到没办完的事。它不是功能目录（左栏与搜索已经是），
// 也不是经营看板（那是经营核算页）。
//
// 主栏是一张账龄表：归这个人办的队列一支一行，列是件数、各档账龄里的件数、最久的一件等了多久——与物流和财务的人看惯的
// 账龄表同一种读法，不必学怎么看图。有件数的按等得最久排在上面；空的、读不到的、首页数不出来的也是表里的行，淡一档，
// 这样一个人每天看到的是同一张表，位置不跳。整行可点。归不归他办看授予（登记表里每支队列写着要哪种运营决定），不另设角色。
// 时限是租户取值，没有配置的地方不标红。
//
// 被没配完的配置拦住的业务在表的上方单摆一条提示，只给管配置的人：办法是补配置，不是处置那票货。表下面两段：自己发起、
// 在等别人的；看得到、不由自己办的（不计入页头的数，默认收着）。右栏是查运单、上线向导、常用入口、最近打开与保存的视图。
// 队列读到的数整个外壳一份（work-queue-store），左栏各页旁的件数与这里是同一轮读回来的。页名一律取导航（pageTitleById）。

const open = (spec: { page: string; hash?: string }, onNavigate?: (id: string) => void) => {
  // 带筛选的直接写 hash：与「接着做」的行点同一条路，外壳经 hashchange 回流开签。
  if (spec.hash) window.location.hash = spec.hash;
  else if (onNavigate) onNavigate(spec.page);
  else window.location.hash = `#/${spec.page}`;
};

const card = 'rounded border border-idpxyz-border bg-idpxyz-bg';
const cardTitle = 'type-body font-bold text-idpxyz-textBright';
const rowButton = 'w-full text-left hover:bg-idpxyz-hover focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-idpxyz-accent';

// 账龄各档要地方才摆得开，只在宽屏上列；窄一些只留件数与最久等待。各列都能缩：左栏可拖宽、右边还可能开着检查器，
// 主区的实际宽度不由视口断点说了算，名称那一列让得出去，别的列不被挤出表。
const tableGrid =
  'grid items-center gap-x-3 px-4 grid-cols-[minmax(0,1fr)_3.5rem_6.5rem_1rem] 2xl:grid-cols-[minmax(0,1fr)_3.5rem_repeat(5,4rem)_6.5rem_1rem]';

/** 账龄第几档的底色与压在上面的字色，取自 index.css 里那组色阶；档次与 waitBuckets 逐格对应。 */
const ageFill = (index: number) => ({ backgroundColor: `var(--idpxyz-age-${index + 1})`, color: `var(--idpxyz-age-${index + 1}-ink)` });

/** 队列名前的图标：与左栏同一页的那个，帮人在表里认行。 */
function QueueIcon({ page }: { page: string }) {
  const Icon = sidebarIconMap[page];
  return Icon ? <Icon className="h-4 w-4 shrink-0 text-idpxyz-textMuted" aria-hidden /> : <span className="h-4 w-4 shrink-0" />;
}

/**
 * 全部待办的账龄分布：一条细条按五档的件数分段，下面逐档写名字与件数。一眼看出积压压在新的一头还是旧的一头，
 * 不必逐行读表。只数取回了时刻的件；没分档的另说一句。
 */
function AgeDistribution({ lines, now }: { lines: readonly QueueLine<WorkQueueSpec>[]; now: number }) {
  const totals = waitBuckets.map(() => 0);
  let unaged = 0;
  for (const line of lines) {
    const counts = waitBucketCounts(line.reading, now);
    counts?.forEach((count, index) => {
      totals[index] += count;
    });
    unaged += counts === null ? (line.reading.kind === 'count' ? line.reading.total : 0) : unagedCountOf(line.reading);
  }
  const aged = totals.reduce((sum, count) => sum + count, 0);
  if (aged === 0) return null;
  const share = (count: number) => `${Math.round((count / aged) * 100)}%`;
  return (
    <div className="border-t border-idpxyz-border px-4 pb-3 pt-3.5">
      <div
        role="img"
        aria-label={`待办按等了多久分：${waitBuckets.map((bucket, index) => `${bucket.label} ${totals[index]} 件`).join('，')}`}
        className="flex h-2 gap-0.5 overflow-hidden rounded-full"
      >
        {waitBuckets.map((bucket, index) =>
          totals[index] > 0 ? (
            <span
              key={bucket.label}
              title={`${bucket.label}：${totals[index]} 件，占 ${share(totals[index])}`}
              className="h-full min-w-[6px]"
              style={{ flexGrow: totals[index], flexBasis: 0, backgroundColor: ageFill(index).backgroundColor }}
            />
          ) : null,
        )}
      </div>
      <ul className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 type-caption text-idpxyz-textMuted">
        {waitBuckets.map((bucket, index) => (
          <li key={bucket.label} className={`flex items-center gap-1.5 ${totals[index] === 0 ? 'opacity-50' : ''}`}>
            <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: ageFill(index).backgroundColor }} aria-hidden />
            {bucket.label}
            <span className="font-bold tabular-nums text-idpxyz-text">{totals[index]}</span>
          </li>
        ))}
        {unaged > 0 ? <li className="ml-auto">另 {unaged} 件没取回时刻，未分档</li> : null}
      </ul>
    </div>
  );
}

function QueueTitle({ spec }: { spec: { page: string; part?: string } }) {
  return (
    <>
      {pageTitleById[spec.page] ?? spec.page}
      {spec.part ? <span className="ml-2 type-caption font-normal text-idpxyz-textMuted">{spec.part}</span> : null}
    </>
  );
}

/** 「3 天」「至少 3 天」：表里「最久等待」那一格。 */
function longestCell(reading: QueueReading, now: number): string | null {
  const longest = longestWaitOf(reading, now);
  return longest === null ? null : `${waitIsLowerBound(reading) ? '至少 ' : ''}${waitText(longest)}`;
}

/** 句子里用的写法：「等了 3 天」。 */
function longestText(reading: QueueReading, now: number): string | null {
  const longest = longestWaitOf(reading, now);
  return longest === null ? null : `${waitIsLowerBound(reading) ? '至少' : ''}等了 ${waitText(longest)}`;
}

/** 这一轮是几点几分读的：只是告诉人这些数有多新，按这台电脑的钟。 */
const clockText = (at: number) => new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

function TableHead() {
  return (
    <div className={`${tableGrid} h-8 border-y border-idpxyz-border bg-idpxyz-sidebar type-caption text-idpxyz-textMuted`}>
      <span>队列</span>
      <span className="text-right">待处理</span>
      {waitBuckets.map((bucket) => (
        <span key={bucket.label} className="hidden whitespace-nowrap text-center 2xl:block">
          {bucket.label}
        </span>
      ))}
      <span className="text-right">最久等待</span>
      <span />
    </div>
  );
}

/** 有件数的一行：件数、各档账龄里的件数、最久的一件。 */
function QueueRow({ line, now, onNavigate }: { line: QueueLine<WorkQueueSpec>; now: number; onNavigate?: (id: string) => void }) {
  const { spec, reading } = line;
  const counts = waitBucketCounts(reading, now);
  const unaged = counts === null ? 0 : unagedCountOf(reading);
  return (
    <li className="border-b border-idpxyz-border last:border-b-0">
      <button type="button" className={`${tableGrid} ${rowButton} min-h-[52px] py-2`} onClick={() => open(spec, onNavigate)}>
        <span className="flex min-w-0 items-center gap-3">
          <QueueIcon page={spec.page} />
          <span className="min-w-0">
            <span className="block truncate type-body font-bold text-idpxyz-textBright">
              <QueueTitle spec={spec} />
            </span>
            <span className="block truncate type-caption leading-4 text-idpxyz-textMuted">{spec.waiting}</span>
          </span>
        </span>
        <span className="text-right type-value font-bold tabular-nums text-idpxyz-textBright">{countText(reading)}</span>
        {waitBuckets.map((bucket, index) => {
          const count = counts?.[index] ?? 0;
          return (
            <span
              key={bucket.label}
              aria-label={`${bucket.label} ${count} 件`}
              className={`mx-auto hidden h-6 w-11 items-center justify-center rounded type-body tabular-nums 2xl:flex ${
                count > 0 ? 'font-bold' : 'text-idpxyz-textMuted opacity-40'
              }`}
              style={count > 0 ? ageFill(index) : undefined}
            >
              {count > 0 ? count : '·'}
            </span>
          );
        })}
        <span className="text-right type-body tabular-nums text-idpxyz-text">
          {longestCell(reading, now) ?? '—'}
          {unaged > 0 ? <span className="block type-caption leading-4 text-idpxyz-textMuted">另 {unaged} 件未分档</span> : null}
        </span>
        <ChevronRight className="h-4 w-4 text-idpxyz-textMuted" aria-hidden />
      </button>
    </li>
  );
}

/** 没有件数可摆的一行：空的、读不到的、首页数不出来的。同一张表的列，淡一档、矮一档。 */
function QuietRow({
  spec,
  count,
  note,
  onNavigate,
}: {
  spec: { page: string; part?: string; hash?: string };
  count: string;
  note: string;
  onNavigate?: (id: string) => void;
}) {
  return (
    <li className="border-b border-idpxyz-border last:border-b-0">
      <button type="button" className={`${tableGrid} ${rowButton} h-9`} onClick={() => open(spec, onNavigate)}>
        <span className="flex min-w-0 items-center gap-3">
          <QueueIcon page={spec.page} />
          <span className="shrink-0 truncate type-body text-idpxyz-text">
            <QueueTitle spec={spec} />
          </span>
          {/* 账龄五档不列的宽度上，「最久等待」那一格装不下一句话：说明跟在队列名后面。 */}
          <span className="min-w-0 truncate type-caption text-idpxyz-textMuted 2xl:hidden">{note}</span>
        </span>
        <span className="text-right type-body tabular-nums text-idpxyz-textMuted">{count}</span>
        <span className="hidden truncate pl-3 type-caption text-idpxyz-textMuted 2xl:col-span-6 2xl:block">{note}</span>
        <span className="2xl:hidden" />
        <ChevronRight className="h-4 w-4 text-idpxyz-textMuted opacity-60" aria-hidden />
      </button>
    </li>
  );
}

function OutgoingRow({ item, now, onNavigate }: { item: OutgoingItem; now: number; onNavigate?: (id: string) => void }) {
  return (
    <li className="border-b border-idpxyz-border last:border-b-0">
      <button
        type="button"
        className={`${rowButton} grid h-10 grid-cols-[minmax(0,16rem)_minmax(0,1fr)_auto_1rem] items-center gap-x-3 px-4`}
        onClick={() => open(item, onNavigate)}
      >
        <span className="truncate type-body font-bold text-idpxyz-textBright">{item.title}</span>
        <span className="truncate type-caption text-idpxyz-textMuted">{item.awaiting}</span>
        <span className="whitespace-nowrap type-body tabular-nums text-idpxyz-text">已等 {waitText(Math.max(0, now - Date.parse(item.since)))}</span>
        <ChevronRight className="h-4 w-4 text-idpxyz-textMuted" aria-hidden />
      </button>
    </li>
  );
}

/** 别的岗位在办的：默认收着只说一句合计，点开才逐支列。一线的人不必每天看别人的队列，主管要看全局时点开。 */
function WatchList({ lines, now, onNavigate }: { lines: readonly QueueLine<WorkQueueSpec>[]; now: number; onNavigate?: (id: string) => void }) {
  if (lines.length === 0) return null;
  const total = lines.reduce((sum, line) => sum + (line.reading.kind === 'count' ? line.reading.total : 0), 0);
  return (
    <details className={`group mt-4 ${card}`}>
      <summary className="flex h-10 cursor-pointer list-none items-center gap-2 px-4">
        <ChevronRight className="h-4 w-4 text-idpxyz-textMuted group-open:rotate-90" aria-hidden />
        <span className={cardTitle}>看得到、不由你办的</span>
        <span className="truncate type-caption text-idpxyz-textMuted">
          {lines.length} 支队列，共 {total} 件。你没有处理它们的授予，不计入页头的数
        </span>
      </summary>
      <TableHead />
      <ul>
        {lines.map((line) => (
          <QueueRow key={line.spec.key} line={line} now={now} onNavigate={onNavigate} />
        ))}
      </ul>
    </details>
  );
}

/** 被没配完的配置拦住的业务：只给管配置的人，摆在表的上方，说清这不是业务待办。 */
function ConfigurationGaps({ lines, now, onNavigate }: { lines: readonly QueueLine<WorkQueueSpec>[]; now: number; onNavigate?: (id: string) => void }) {
  if (lines.length === 0) return null;
  return (
    <section className={`mb-4 rounded border ${statusToneBanner.warning}`}>
      {lines.map((line) => {
        const longest = longestText(line.reading, now);
        return (
          <div key={line.spec.key} className="flex items-center gap-3 border-b border-[color:var(--ds-status-warning-border)] px-4 py-2.5 last:border-b-0">
            <AlertTriangle className={`h-4 w-4 shrink-0 ${statusToneText.warning}`} aria-hidden />
            <p className="min-w-0 flex-1 type-body leading-5">
              <span className="font-bold text-idpxyz-textBright">
                {pageTitleById[line.spec.page] ?? line.spec.page}
                {line.reading.kind === 'count' ? `：${line.reading.total} 件被没配完的配置拦着` : '：有业务被没配完的配置拦着'}
              </span>
              <span className="block type-caption leading-4">
                {line.spec.waiting}
                {longest ? `。最久的一件${longest}` : ''}
              </span>
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0 whitespace-nowrap bg-idpxyz-bg text-idpxyz-text"
              onClick={() => open(line.spec, onNavigate)}
            >
              去看是哪几件
            </Button>
          </div>
        );
      })}
    </section>
  );
}

// 常用入口的候选，按次序取前几个这个人打得开、也办得了的：前面是各岗位自己的入口（要那一种运营决定才摆），后面是谁都用得上的。
const entryCandidates: readonly { page: string; hint: string; decision?: string; administer?: boolean }[] = [
  { page: 'shipment-request', hint: '代客户录一票运单', decision: 'SHIPMENT_REQUEST_RECORD_ON_BEHALF' },
  { page: 'exception-cases', hint: '登记异常、立案、告诉客户', decision: 'EXCEPTION_SIGNAL_RECORD' },
  { page: 'claims-recovery', hint: '替客户登记索赔', decision: 'CLAIM_RECORD_ON_BEHALF' },
  { page: 'node-operations-review', hint: '收货、认货、称重', decision: 'MANUAL_RECEPTION_ENTRY' },
  { page: 'customs-cases', hint: '建清关单、申报、录回执', decision: 'CUSTOMS_CASE_ESTABLISHMENT' },
  { page: 'charges-billing', hint: '看每一票收多少、确认费用', decision: 'CHARGE_CONFIRMATION' },
  { page: 'supplier-bills', hint: '收供应商账单、核对', decision: 'SUPPLIER_BILL_RECEPTION' },
  { page: 'operator-access', hint: '加人、调授予', administer: true },
  { page: 'tracking-projection', hint: '按单号看走到哪了，多久没动静' },
  { page: 'pricing-estimate', hint: '先算一笔报价' },
  { page: 'party-contracts', hint: '客户资料与合同' },
];
const ENTRY_LIMIT = 4;

function entriesFor(navigation: NavigationStanding, held: HeldGrants | undefined, standing: DutyStanding) {
  return entryCandidates
    .filter((entry) => mayOpenPage(entry.page, navigation))
    .filter((entry) => (entry.decision ? standing.mayMakeDecision(entry.decision) : entry.administer ? mayAdministerAccess(held) : true))
    .slice(0, ENTRY_LIMIT);
}

const SHIPMENT_LIST = 'shipment-request-inquiry';

/** 查运单：把词带进运单列表的检索，与在那页自己输入是同一条路。 */
function ShipmentFinder() {
  const [keyword, setKeyword] = useState('');
  return (
    <form
      className="flex h-9 items-center gap-2 rounded border border-idpxyz-border bg-idpxyz-inputBg px-3 focus-within:border-idpxyz-accent"
      onSubmit={(event) => {
        event.preventDefault();
        if (keyword.trim() === '') return;
        window.location.hash = hashWithQueryValue(`#/${SHIPMENT_LIST}`, ADDRESS_KEYWORD_PARAM, keyword.trim());
      }}
    >
      <Search className="h-4 w-4 shrink-0 text-idpxyz-textMuted" aria-hidden />
      <input
        value={keyword}
        onChange={(event) => setKeyword(event.target.value)}
        aria-label="查运单"
        placeholder="查运单：运单号或客户单号，回车"
        className="min-w-0 flex-1 bg-transparent type-body text-idpxyz-text outline-none placeholder:text-idpxyz-textMuted"
      />
    </form>
  );
}

function RailCard({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className={card}>
      <h2 className={`flex h-10 items-center border-b border-idpxyz-border px-4 ${cardTitle}`}>
        {title}
        {action ? <span className="ml-auto font-normal">{action}</span> : null}
      </h2>
      {children}
    </section>
  );
}

const RECENT_LIMIT = 6;
const VIEW_LIMIT = 8;

/** 最近打开的对象记的标题带着页名打头（「服务产品 · …」）；这里页名另有一格，去掉打头那一截，把地方让给对象自己的名字。 */
function ownTitleOf(row: RecentObject): string {
  const prefix = `${moduleTitleOf(row.moduleId)} · `;
  return row.title.startsWith(prefix) ? row.title.slice(prefix.length) : row.title;
}

function ResumeSection({ recent, views, onNavigate }: { recent: RecentObject[]; views: SavedView[]; onNavigate?: (id: string) => void }) {
  // 按这台电脑的钟说「多久以前」：只为帮人认出是哪一次，精确时刻在最近打开页上。
  const [now] = useState(() => Date.now());
  return (
    <RailCard
      title="接着做"
      action={
        recent.length > 0 && onNavigate ? (
          <button type="button" className="type-caption text-idpxyz-accent hover:underline" onClick={() => onNavigate('recent-objects')}>
            全部{pageTitleById['recent-objects']}
          </button>
        ) : undefined
      }
    >
      {recent.length === 0 ? (
        <p className="px-4 py-3 type-caption leading-5 text-idpxyz-textMuted">这台电脑上打开过的运单、客户会记在这里，点一下就能回去。</p>
      ) : (
        <ul>
          {recent.slice(0, RECENT_LIMIT).map((row) => (
            <li key={`${row.moduleId}/${row.objectId}`} className="border-b border-idpxyz-border last:border-b-0">
              <button
                type="button"
                className={`${rowButton} block px-4 py-1.5`}
                onClick={() => {
                  window.location.hash = recentObjectHash(row);
                }}
              >
                <span className="block truncate type-body text-idpxyz-text">{ownTitleOf(row)}</span>
                <span className="flex items-baseline justify-between gap-2 type-caption leading-4 text-idpxyz-textMuted">
                  <span className="truncate">{moduleTitleOf(row.moduleId)}</span>
                  <time dateTime={row.at} title={row.at} className="shrink-0 tabular-nums">
                    {waitText(Math.max(0, now - Date.parse(row.at)))}前
                  </time>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {views.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-idpxyz-border px-4 py-2.5">
          <button type="button" className="mr-1 type-caption text-idpxyz-textMuted hover:underline" onClick={onNavigate ? () => onNavigate('saved-views') : undefined}>
            {pageTitleById['saved-views']}
          </button>
          {views.slice(0, VIEW_LIMIT).map((view) => (
            <button
              key={view.id}
              type="button"
              className="max-w-full truncate rounded-full border border-idpxyz-border px-2 py-0.5 type-caption text-idpxyz-text hover:bg-idpxyz-hover"
              onClick={() => {
                window.location.hash = savedViewHash(view);
              }}
            >
              {view.name}
            </button>
          ))}
        </div>
      ) : null}
    </RailCard>
  );
}

/** 本会话的主体标识：从身份令牌的声明解出，只显示、不上送。什么都打不开的人靠它让管理员登记。 */
function useOwnSubjectClaim(wanted: boolean): string | null {
  const [subject, setSubject] = useState<string | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    void ensureSession().then((session) => {
      const sub = session?.claims.sub;
      if (!cancelled && typeof sub === 'string' && sub !== '') setSubject(sub);
    });
    return () => {
      cancelled = true;
    };
  }, [wanted]);
  return subject;
}

/** 队列那半页：页头的现状句、配置缺口、账龄表与下面两段。没有查阅授予的人不挂它，一个读口都不问。 */
function QueueBoard({ rail, onNavigate }: { rail: ReactNode; onNavigate?: (id: string) => void }) {
  const { firstRound, refresh } = useWorkQueueRefresh();
  const { readings, outgoing, loadedAt } = useWorkQueueSnapshot();
  const { held, standing, isMine } = useDutyStanding();
  const others = outgoing.filter((item) => !item.unless || !standing.mayCallEntry(item.unless));
  const now = loadedAt ?? Date.now();

  const lines = workQueues.map((spec): QueueLine<WorkQueueSpec> => ({ spec, reading: readings[spec.key] ?? { kind: 'loading' } }));
  const mine = groupedQueues(lines.filter((line) => !line.spec.configuration && isMine(line.spec)), now);
  // 归别人办的只摆有件数的；它们读没读到，在归它办的那个人的首页上说。配置缺口只给管配置的人，不进这一段。
  const watch = groupedQueues(lines.filter((line) => !line.spec.configuration && !isMine(line.spec)), now).waiting;
  const gaps = groupedQueues(lines.filter((line) => line.spec.configuration && isMine(line.spec)), now).waiting;
  const uncounted = uncountedQueuePages.filter((entry) => isMine(entry));
  const visibility = held?.customerVisibility;
  // 「都是空的」只在归他办的每一支都读到了 0 时说：有一支没读到，就不知道它空不空。
  const unread = mine.loading.length + mine.unavailable.length + mine.unconfigured.length + mine.denied.length;
  const allEmpty = mine.waiting.length === 0 && unread === 0 && !firstRound;
  // 表里摊开摆着的行数：空队列那一行上面有没有东西，决定它要不要上边线（表头自己有下边线）。
  const listed = mine.waiting.length + unread + uncounted.length;

  return (
    <>
      <header className="mb-4 flex items-center gap-4">
        <div className="min-w-0">
          <h1 className="type-title font-bold leading-8 text-idpxyz-textBright">{standingSentence(mine, now)}</h1>
          {visibility && !visibility.all ? (
            <p className="type-caption leading-5 text-idpxyz-textMuted">运单类的队列只列你看得见的 {visibility.accounts.size} 个客户账户。</p>
          ) : null}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1 type-caption tabular-nums text-idpxyz-textMuted">
          {loadedAt !== null ? <span>{clockText(loadedAt)} 读取</span> : null}
          <Button type="button" variant="ghost" size="sm" onClick={refresh}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            刷新
          </Button>
        </div>
      </header>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0">
          <ConfigurationGaps lines={gaps} now={now} onNavigate={onNavigate} />

          <section className={card}>
            <div className="flex h-10 items-center gap-3 px-4">
              <h2 className={cardTitle}>要你处理的</h2>
              <span className="truncate type-caption text-idpxyz-textMuted">
                等得最久的队列在上面
              </span>
            </div>
            <AgeDistribution lines={mine.waiting} now={now} />
            <TableHead />
            {allEmpty ? (
              <p className="px-4 py-5 type-caption leading-5 text-idpxyz-textMuted">
                <span className={`block type-body font-bold ${statusToneText.success}`}>归你办的队列现在都是空的</span>
                有新的会出现在这里；这一页开着时每两分钟自己读一次。
              </p>
            ) : null}
            <ul>
              {mine.waiting.map((line) => (
                <QueueRow key={line.spec.key} line={line} now={now} onNavigate={onNavigate} />
              ))}
              {mine.loading.map((spec) => (
                <QuietRow key={spec.key} spec={spec} count="…" note="正在读" onNavigate={onNavigate} />
              ))}
              {mine.unavailable.map((spec) => (
                <QuietRow key={spec.key} spec={spec} count="—" note="这次没读到，稍后刷新" onNavigate={onNavigate} />
              ))}
              {mine.unconfigured.map((spec) => (
                <QuietRow key={spec.key} spec={spec} count="—" note="数据接入还没配置好" onNavigate={onNavigate} />
              ))}
              {mine.denied.map((spec) => (
                <QuietRow key={spec.key} spec={spec} count="—" note="你的账号看不了" onNavigate={onNavigate} />
              ))}
              {uncounted.map((spec) => (
                <QuietRow key={spec.page} spec={spec} count="—" note="首页数不出来，进页查看" onNavigate={onNavigate} />
              ))}
            </ul>
            {mine.empty.length > 0 ? (
              // 空队列收成一行，点开才逐支列：有事要办时它们不该占着半屏；一件事都没有时直接摊开，让人看得到自己管着哪几支。
              <details key={allEmpty ? 'open' : 'closed'} open={allEmpty} className={`group ${allEmpty || listed > 0 ? 'border-t border-idpxyz-border' : ''}`}>
                <summary className={`${rowButton} flex h-9 cursor-pointer list-none items-center gap-2 px-4 type-caption text-idpxyz-textMuted`}>
                  <ChevronRight className="h-4 w-4 group-open:rotate-90" aria-hidden />
                  现在是空的
                  <span className="tabular-nums">{mine.empty.length} 支队列</span>
                </summary>
                <ul className="border-t border-idpxyz-border">
                  {mine.empty.map((spec) => (
                    <QuietRow key={spec.key} spec={spec} count="0" note="" onNavigate={onNavigate} />
                  ))}
                </ul>
              </details>
            ) : null}
          </section>

          {others.length > 0 ? (
            <section className={`mt-4 ${card}`}>
              <div className="flex h-10 items-center gap-3 border-b border-idpxyz-border px-4">
                <h2 className={cardTitle}>你发起、在等别人的</h2>
                <span className="truncate type-caption text-idpxyz-textMuted">办的人不是你，卡住的是你的事</span>
              </div>
              <ul>
                {others.map((item) => (
                  <OutgoingRow key={item.key} item={item} now={now} onNavigate={onNavigate} />
                ))}
              </ul>
            </section>
          ) : null}

          <WatchList lines={watch} now={now} onNavigate={onNavigate} />
        </div>
        {rail}
      </div>
    </>
  );
}

export function Workbench({ onNavigate }: { onNavigate?: (id: string) => void }) {
  // 一次读进 state：工作台每次从别页回来都重挂载，重读即最新；本页只读不写这两份存储，写方是外壳（记）与两页（清 / 删）。
  const storage = usePersonalStorage();
  const [recent] = useState<RecentObject[]>(() => listRecentObjects(storage));
  const [views] = useState<SavedView[]>(() => listSavedViews(storage));
  const { navigation, withoutRead: standing } = useNavigationStanding();
  const binding = useOperatorBinding();
  const note = nothingOpenTo(parcelNavigationSections, navigation) ? businessAccessNote(binding, pageTitleById['operator-access']) : null;
  const showSubject = note !== null && binding?.kind === 'notGranted';
  const ownSubject = useOwnSubjectClaim(showSubject);
  const { held, standing: duty } = useDutyStanding();
  const entries = entriesFor(navigation, held, duty);

  const rail = (
    <aside className="min-w-0 space-y-4">
      {mayOpenPage(SHIPMENT_LIST, navigation) ? <ShipmentFinder /> : null}
      {mayOpenPage('golive-guide', navigation) && <GoLiveCard onNavigate={onNavigate} />}
      {entries.length > 0 ? (
        <RailCard title="常用入口">
          <ul>
            {entries.map((entry) => (
              <li key={entry.page} className="border-b border-idpxyz-border last:border-b-0">
                <button type="button" className={`${rowButton} flex h-9 items-center gap-3 px-4`} onClick={() => open(entry, onNavigate)}>
                  <span className="shrink-0 type-body text-idpxyz-text">{pageTitleById[entry.page] ?? entry.page}</span>
                  <span className="min-w-0 flex-1 truncate text-right type-caption text-idpxyz-textMuted">{entry.hint}</span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-idpxyz-textMuted opacity-60" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </RailCard>
      ) : null}
      <ResumeSection recent={recent} views={views} onNavigate={onNavigate} />
    </aside>
  );

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[1360px] px-7 py-6">
        {standing === 'administrator' && (
          <p className="mb-4 rounded border border-idpxyz-border bg-idpxyz-sidebar px-3 py-2 type-body text-idpxyz-text">
            你可以管理账号和审批规则。要查看运单、客户和价格，请在
            <button type="button" className="mx-1 text-idpxyz-accent underline" onClick={() => onNavigate?.('operator-access')}>
              操作者与授予
            </button>
            中为当前账号授予「数据查看」权限。
          </p>
        )}
        {note && (
          <p role="status" className="mb-4 rounded border border-idpxyz-border bg-idpxyz-sidebar px-3 py-2 type-body text-idpxyz-text">
            {note}
            {binding?.kind === 'loginRequired' && <ReloginButton size="inline" />}
            {showSubject && ownSubject ? (
              <span className="mt-1 block text-idpxyz-textMuted">
                如需登记，请将{subjectWord}提供给管理员。<span className="block break-all font-mono select-all text-idpxyz-text">{ownSubject}</span>
              </span>
            ) : null}
          </p>
        )}

        {navigation.read !== false ? (
          <QueueBoard rail={rail} onNavigate={onNavigate} />
        ) : (
          <>
            <h1 className="mb-4 type-title font-bold text-idpxyz-textBright">{pageTitleById.workbench}</h1>
            <div className="max-w-[360px]">{rail}</div>
          </>
        )}
      </div>
    </div>
  );
}
