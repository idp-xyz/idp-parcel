import type { ReactNode } from 'react';
import { StatusPill } from '../../components/StatusPill';
import { formatInstant } from '../moment';
import { trackingHash } from '../tracking/tracking-address';
import { etaSourceLabels, type ETAPredictionRecord } from '../visibility/eta-predictions';
import type { ResumeNote } from './last-attempt';
import { ParcelNo } from './refs';
import { ResumeNoteText } from './resume-note';
import {
  durationWords,
  shortInstant,
  shortSpan,
  type GapGuide,
  type JourneyStop,
  type NowStanding,
  type ProgressStep,
  type StepState,
  type StopState,
} from './shipment-journey';

// 运单详情上半截的几块：卡点提示、进度、现在、行程、寄收。只管摆——读数在 use-shipment-journey，算在 shipment-journey。
//
// 这几块的时刻写成月-日 时:分，时区在页头说一次；带秒带偏移的完整时刻留在「记录」里。
// 颜色只给状态：完成、进行中、卡住三种取主题的语气色，落在进度条的色段与时间线的圆点上；字照旧用正文色与次要色。

const linkClass = 'text-idpxyz-accent hover:underline focus-visible:underline';

const stepBar: Record<StepState, string> = {
  done: 'bg-[color:var(--ds-status-success-fg)]',
  current: 'bg-[color:var(--ds-status-info-fg)]',
  blocked: 'bg-[color:var(--ds-status-warning-fg)]',
  todo: 'bg-idpxyz-border',
};

/** 这一票此刻要人处理的事，一件一条。没有卡点的票不出这一条。 */
export function JourneyAlert({
  title,
  guides,
  serviceProductHref,
  resume,
  action,
}: {
  title: string;
  guides: readonly GapGuide[];
  /** 要去服务产品上办的那一条的去处；这一票没申报服务产品就不给。 */
  serviceProductHref?: string;
  resume?: ResumeNote;
  /** 去哪一页办；与服务产品那个去处各管各的。 */
  action?: { href: string; label: string };
}) {
  const toProduct = serviceProductHref !== undefined && guides.some((guide) => guide.onServiceProduct);
  return (
    <div
      role="status"
      className="flex flex-wrap items-start gap-x-4 gap-y-2 rounded border border-[color:var(--ds-status-warning-border)] bg-[color:var(--ds-status-warning-bg-subtle)] px-3 py-2.5"
    >
      <div className="min-w-0 flex-[1_1_240px]">
        <p className="font-medium text-idpxyz-textBright">{title}</p>
        {guides.map((guide) => (
          <p key={guide.code} className="type-caption leading-5 text-idpxyz-text">
            {guide.text}
          </p>
        ))}
        {resume ? (
          <p className="type-caption leading-5 text-idpxyz-text">
            <ResumeNoteText note={resume} />
          </p>
        ) : null}
      </div>
      {toProduct ? (
        <a
          href={serviceProductHref}
          className="shrink-0 rounded border border-idpxyz-border bg-idpxyz-editor px-2.5 py-1 type-caption text-idpxyz-text hover:border-idpxyz-accent"
        >
          去服务产品
        </a>
      ) : null}
      {action ? (
        <a
          href={action.href}
          className="shrink-0 rounded border border-idpxyz-border bg-idpxyz-editor px-2.5 py-1 type-caption text-idpxyz-text hover:border-idpxyz-accent"
        >
          {action.label}
        </a>
      ) : null}
    </div>
  );
}

/** 受理、收寄、清关放行、运输、派送、签收一行。每格上面一段色条说状态，下面是步名与一句话。 */
export function JourneyProgress({ steps }: { steps: readonly ProgressStep[] }) {
  return (
    <ol aria-label="运单进度" className="grid grid-cols-[repeat(auto-fit,minmax(68px,1fr))] gap-x-1.5 gap-y-2.5">
      {steps.map((step) => (
        <li key={step.key} className="min-w-0" data-state={step.state}>
          <span aria-hidden="true" className={`mb-1.5 block h-1 rounded-full ${stepBar[step.state]}`} />
          <p className={step.state === 'todo' ? 'text-idpxyz-textMuted' : 'font-medium text-idpxyz-textBright'}>{step.name}</p>
          <p className={`type-caption leading-4 ${step.state === 'blocked' ? 'text-idpxyz-text' : 'text-idpxyz-textMuted'}`}>
            {step.note || (step.state === 'todo' ? '还没有' : '')}
          </p>
        </li>
      ))}
    </ol>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="mb-2 type-caption text-idpxyz-textMuted">{children}</h3>;
}

function FactCard({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 rounded bg-idpxyz-hover px-3 py-2">
      <p className="type-caption text-idpxyz-textMuted">{label}</p>
      {children}
    </div>
  );
}

const factValue = 'type-section font-medium text-idpxyz-textBright [overflow-wrap:anywhere]';

export interface ArrivalFact {
  at: string;
  placeName: string;
}

/**
 * 「现在」两格：货在哪、几时到。到达那一格先说登记的预计到达，没登记就说所选班次到最后一个网点的时刻。两样都是内部口径：
 * 预计到达对客户可不可见由展示规则另判，班次时刻也不是承诺，格里写明，免得照着答复客户。送到收件人手上的时刻这里没有。
 *
 * 各件都签收之后换成另两格：几时签收、谁签的，和交付凭证。那时货不在任何一方手里，计划到站也不再有意义。
 * 左边那一格说什么由 nowStandingOf 判，这里只摆。
 */
export function JourneyNow({
  loading,
  accepted,
  standing,
  eta,
  etaFailed,
  arrival,
  now,
}: {
  loading: boolean;
  accepted: boolean;
  standing: NowStanding;
  eta: readonly ETAPredictionRecord[];
  etaFailed: boolean;
  arrival?: ArrivalFact;
  now: Date;
}) {
  if (standing.kind === 'signed') return <SignedNow standing={standing} />;
  const overdue = arrival ? now.getTime() - Date.parse(arrival.at) : 0;
  const first = eta[0];
  return (
    <div className="grid grid-cols-2 gap-2">
      <FactCard label="货在">
        {standing.kind === 'held' ? (
          <>
            <p className={factValue}>{standing.holder.name}</p>
            {standing.holder.since ? (
              <p className="type-caption leading-4 text-idpxyz-textMuted">
                {shortInstant(standing.holder.since)} 接手 · 已停 {durationWords(now.getTime() - Date.parse(standing.holder.since))}
              </p>
            ) : null}
          </>
        ) : standing.kind === 'split' ? (
          <>
            {standing.lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
            {standing.muted.map((line) => (
              <p key={line} className="text-idpxyz-textMuted">
                {line}
              </p>
            ))}
          </>
        ) : (
          <p className={factValue}>{standing.word}</p>
        )}
      </FactCard>
      {first ? (
        <FactCard label="预计到达">
          <p className={factValue}>{shortSpan(first.rangeFrom, first.rangeTo, '～', '')}</p>
          <p className="type-caption leading-4 text-idpxyz-textMuted">
            {first.milestone}，{etaSourceLabels[first.source] ?? first.source}
            {eta.length > 1 ? `，另有 ${eta.length - 1} 条` : ''} · 内部登记，不是对客承诺
          </p>
        </FactCard>
      ) : arrival ? (
        <FactCard label={`计划到${arrival.placeName}`}>
          <p className={factValue}>{shortInstant(arrival.at)}</p>
          <p className="type-caption leading-4 text-idpxyz-textMuted">
            {overdue > 0 ? <span className="text-idpxyz-textBright">已过 {durationWords(overdue)} · </span> : null}
            班次时刻，不是对客承诺
          </p>
        </FactCard>
      ) : (
        <FactCard label="预计到达">
          <p className={factValue}>{loading ? '正在读…' : '还没有'}</p>
          {!loading && accepted ? (
            <p className="type-caption leading-4 text-idpxyz-textMuted">
              {etaFailed ? (
                '这次没读到'
              ) : (
                <>
                  可在
                  <a href={trackingHash({ show: 'etas' })} className={linkClass}>
                    物流动态
                  </a>
                  里录入
                </>
              )}
            </p>
          ) : null}
        </FactCard>
      )}
    </div>
  );
}

function SignedNow({ standing }: { standing: Extract<NowStanding, { kind: 'signed' }> }) {
  const caption = 'type-caption leading-4 text-idpxyz-textMuted [overflow-wrap:anywhere]';
  // 凭证与签收方式是登记的引用，用等宽字；「几份」「没读到」是话，不用。
  const reference = standing.proofIsReference ? ' font-mono' : '';
  return (
    <div className="grid grid-cols-2 gap-2">
      <FactCard label="已签收">
        <p className={factValue}>{shortInstant(standing.at)}</p>
        <p className={caption}>{standing.caption}</p>
      </FactCard>
      <FactCard label="交付凭证">
        <p className={`${factValue}${reference}`}>{standing.proof}</p>
        {standing.proofCaption ? <p className={`${caption}${reference}`}>{standing.proofCaption}</p> : null}
      </FactCard>
    </div>
  );
}

const stopDot: Record<StopState, string> = {
  done: 'border-[color:var(--ds-status-success-fg)] bg-[color:var(--ds-status-success-fg)]',
  current: 'border-[color:var(--ds-status-info-fg)] bg-[color:var(--ds-status-info-fg)] shadow-[0_0_0_4px_var(--ds-status-info-bg-subtle)]',
  blocked: 'border-[color:var(--ds-status-warning-fg)] bg-[color:var(--ds-status-warning-fg)]',
  pending: 'border-idpxyz-border bg-idpxyz-editor',
};

/** 两个时刻并排写：同一天时后一个只写时分。 */
function pairOf(first: string | undefined, firstWord: string, second: string | undefined, secondWord: string): string {
  const head = first ? `${shortInstant(first)} ${firstWord}` : '';
  if (!second) return head;
  const tail = shortInstant(second);
  const sameDay = first !== undefined && shortInstant(first).slice(0, 5) === tail.slice(0, 5);
  return `${head}${head ? ' · ' : ''}${sameDay ? tail.slice(6) : tail} ${secondWord}`;
}

/**
 * 一件货的行程时间线：一站一行。圆点说这一站过了、货在这里、还没到、卡住；右边先站名，再「实际」「计划」各一行。
 * 经手的场外或承运商缩成小点、一行写完；货正在它手里时照正常一站写。
 */
export function JourneyStops({
  stops,
  nameOf,
  now,
}: {
  stops: readonly JourneyStop[];
  nameOf: (place: string) => string;
  now: Date;
}) {
  return (
    <ol className="m-0 list-none p-0">
      {stops.map((stop, index) => {
        const last = index === stops.length - 1;
        const minor = stop.kind === 'via' && stop.state !== 'current';
        return (
          <li key={stop.key} data-state={stop.state} className={`relative grid grid-cols-[20px_minmax(0,1fr)] gap-x-2 ${last ? '' : 'pb-3'}`}>
            {last ? null : (
              <span
                aria-hidden="true"
                className={`absolute bottom-0 left-[9px] top-4 w-0.5 ${stop.state === 'done' ? stepBar.done : 'bg-idpxyz-border'}`}
              />
            )}
            <span
              aria-hidden="true"
              className={`relative rounded-full border-2 ${minor ? 'ml-[7px] mt-[7px] h-1.5 w-1.5' : 'ml-[5px] mt-[5px] h-2.5 w-2.5'} ${stopDot[stop.state]}`}
            />
            <div className="min-w-0">
              {minor ? (
                <p className="text-idpxyz-textMuted">
                  经{nameOf(stop.place)}
                  {stop.arrivedAt ? (
                    <span className="ml-2 type-caption tabular-nums">{shortSpan(stop.arrivedAt, stop.releasedAt, '→', '')}</span>
                  ) : null}
                </p>
              ) : (
                <StopBody stop={stop} first={index === 0} nameOf={nameOf} now={now} />
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function StopBody({ stop, first, nameOf, now }: { stop: JourneyStop; first: boolean; nameOf: (place: string) => string; now: Date }) {
  const name = stop.kind === 'recipient' ? '收件人' : nameOf(stop.place);
  const here = stop.state === 'current';
  const since = here ? (stop.arrivedAt ?? undefined) : undefined;
  return (
    <>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={stop.state === 'pending' ? 'text-idpxyz-text' : 'font-medium text-idpxyz-textBright'}>{name}</span>
        {here ? <span className="type-caption text-idpxyz-accent">货在这里</span> : null}
        {stop.note ? (
          stop.late ? (
            <StatusPill label={stop.note} tone="warn" />
          ) : (
            <span className="type-caption text-idpxyz-textMuted">{stop.note}</span>
          )
        ) : null}
      </p>
      {stop.kind === 'recipient' ? (
        // 卡住时站名旁边那一格已经说了缺什么，这里不再说一遍。
        stop.state === 'blocked' ? null : (
          <p className="type-caption leading-4 text-idpxyz-textMuted [overflow-wrap:anywhere]">
            {stop.arrivedAt ? `${shortInstant(stop.arrivedAt)} 签收${stop.detail ? ` · ${stop.detail}` : ''}` : '还没派送'}
          </p>
        )
      ) : stop.kind === 'via' ? (
        since ? (
          <p className="type-caption leading-4 text-idpxyz-textMuted tabular-nums">
            {shortInstant(since)} 接手 · 已停 {durationWords(now.getTime() - Date.parse(since))}
          </p>
        ) : null
      ) : (
        <dl className="grid grid-cols-[2.4em_minmax(0,1fr)] gap-x-2 type-caption leading-4 tabular-nums text-idpxyz-textMuted">
          <dt>实际</dt>
          <dd className={stop.arrivedAt || stop.releasedAt ? 'text-idpxyz-text' : ''}>
            {pairOf(stop.arrivedAt, stop.intake ? '收寄' : '到', stop.releasedAt, '交出') ||
              (stop.unrecorded ? '没有到站记录' : stop.awaitingIntake ? '还没收寄' : first ? '还没交出' : '还没到')}
            {since && !stop.releasedAt ? ` · 已停 ${durationWords(now.getTime() - Date.parse(since))}` : ''}
          </dd>
          <dt>计划</dt>
          <dd>{pairOf(stop.planArrive, '到', stop.planDepart, '出发') || '还没选班次'}</dd>
        </dl>
      )}
    </>
  );
}

export interface PartyLines {
  lines: string[];
  gaps: string[];
}

/** 寄、收两格。只摆客户报了的；收件那一格另点出派送要用而没报的，不替客户补。 */
export function JourneyParty({ origin, destination }: { origin: PartyLines; destination: PartyLines }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {[
        { label: '寄', party: origin },
        { label: '收', party: destination },
      ].map(({ label, party }) => (
        <FactCard key={label} label={label}>
          {party.lines.map((line) => (
            <p key={line} className="[overflow-wrap:anywhere]">
              {line}
            </p>
          ))}
          {party.lines.length === 0 ? <p>没有申报</p> : null}
          {party.lines.length > 0 && party.gaps.length > 0 ? (
            <p className="type-caption leading-4 text-idpxyz-textMuted">没报{party.gaps.join('、')}</p>
          ) : null}
        </FactCard>
      ))}
    </div>
  );
}

/** 几件各走各的行程时，每件前面的那一行件号。 */
export function ParcelHeading({ parcelId }: { parcelId: string }) {
  return (
    <p className="mb-1.5">
      <ParcelNo parcelId={parcelId} />
    </p>
  );
}

export interface HistoryItem {
  key: string;
  at: string;
  text: string;
}

/** 「记录」里的每一条：发生了什么，带秒带偏移的完整时刻。 */
export function JourneyHistory({ items }: { items: readonly HistoryItem[] }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {items.map((item) => (
        <li key={item.key} className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span>{item.text}</span>
          <span className="font-mono type-caption text-idpxyz-textMuted">{formatInstant(item.at)}</span>
        </li>
      ))}
    </ul>
  );
}
