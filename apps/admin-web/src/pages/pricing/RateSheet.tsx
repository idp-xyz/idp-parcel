import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { ChevronRight, TrendingUp } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useAnswer } from '../../query/answers';
import { currentDisplayTimeZone, formatInstant } from '../moment';
import { dayText, untilText } from '../party/party-network';
import { inputClass, linkClass, Sheet } from '../party/party-workspace-parts';
import { Slot } from '../party/PublicationRun';
import { registrationGroup } from '../party/unsaved-guard';
import { useSheetForm } from '../party/WorkspaceFrame';
import { registerSeriesPublicationSchedule, reviewReferenceSeries, seriesReviewOutcomeLabels, type ReferenceSeriesCoverageRecord, type ReferenceSeriesRecord } from './api';
import { evidenceGradeLabels, labelOf } from './presentation';
import { pricingAnswersDomain } from './pricing-writes';
import { rateStateOf } from './rate-book';
import { rateKindWords, writeIssue } from './RateForm';
import { RateTrend } from './RateTrend';
import { everyVersionOf } from './series-register';
import { againstText, missedStarts, periodMomentText, publicationCadenceLabels, publicationCadences, headChanges, readPeriods, scheduleText, seriesValueText, valueCaution, valueChangeText, valueStandingOf, versionInForce, versionStandingOf, versionToCompare, versionToReview, type PeriodReading } from './series-values';

export const kindWord = (kind: string) => (rateKindWords as Record<string, string>)[kind] ?? kind;

function useSeriesVersions(row: { seriesId: string; kind: string }) {
  return useAnswer([pricingAnswersDomain, 'series-versions', row.seriesId, row.kind], () => everyVersionOf(row), { fresh: true });
}

/**
 * 一项汇率或费率：现在按多少算、旧不旧、怎么一路变过来。有新登的在等复核时，先摆它和现在用的差在哪，栏底通过或退回。
 */
export function RateSheet({
  row,
  asOf,
  person,
  mayWrite,
  mayReview,
  startPlanning = false,
  following,
  onNext,
  onCorrect,
  onStale,
  onDirty,
  onClose,
}: {
  row: ReferenceSeriesCoverageRecord;
  asOf: string;
  person: (reference: string) => string;
  mayWrite: boolean;
  mayReview: boolean;
  /** 打开就是定多久公布一次那一格。 */
  startPlanning?: boolean;
  /** 还有别的在等复核。 */
  following?: { left: number; run: () => void };
  onNext: (base: ReferenceSeriesRecord, versions: readonly ReferenceSeriesRecord[]) => void;
  onCorrect: (base: ReferenceSeriesRecord, versions: readonly ReferenceSeriesRecord[]) => void;
  /** 各版是现读的，和列表对不上：列表旧了，重读它。 */
  onStale: () => void;
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
}) {
  const { addToast } = useToast();
  const { answer, retry } = useSeriesVersions(row);
  const versions = answer?.kind === 'outcome' ? answer.body.series : null;
  /** 点名要复核的那一版；不点就是最近登的那一版。 */
  const [named, setNamed] = useState('');
  /** 已经摆出来在看的那一版。各版随时会被重读，同事又登了一版时不能把正核对着的无声换掉，理由就写到没看过的数上了。 */
  const [held, setHeld] = useState('');
  const [verdict, setVerdict] = useState<{ decision: 'APPROVED' | 'RETURNED'; version: string } | null>(null);
  const latest = versions ? versionToReview(versions) : undefined;
  const at = (version: string, still: (v: ReferenceSeriesRecord) => boolean) => (version ? versions?.find((v) => v.seriesVersion === version && still(v)) : undefined);
  const waiting = at(verdict?.version ?? '', () => true) ?? at(named, (v) => versionStandingOf(v).mayReview) ?? at(held, (v) => v.reviewCount === 0 && !v.laterApprovedVersion) ?? latest;
  const newer = latest && waiting && Date.parse(latest.registeredAt) > Date.parse(waiting.registeredAt) ? latest : undefined;
  useEffect(() => setHeld(waiting?.seriesVersion ?? ''), [waiting?.seriesVersion]);
  const base = waiting && versions ? versionToCompare(waiting, versions) : undefined;
  const using = versions ? versionInForce(versions) : undefined;
  useEffect(() => {
    if (versions && (using?.seriesVersion !== row.inForce?.version || (latest && !row.unreviewedVersionCount))) onStale();
  }, [versions]);
  const returned = versions?.find((v) => v.laterVersion === undefined && v.reviewCount > 0 && v.approvedReviewCount === 0);
  const [basis, setBasis] = useState('');
  const [busy, setBusy] = useState(false);
  const [alarm, setAlarm] = useState('');
  const [planning, setPlanning] = useState(startPlanning);
  const [planned, setPlanned] = useState(false);
  const { form, live, finish } = useSheetForm(registrationGroup('series-review'), { unsaved: basis.trim() !== '' || planned, running: busy, onDirty });
  const standing = valueStandingOf(row, asOf);
  const state = rateStateOf(row);
  const now = Date.parse(asOf);
  const quit = () => {
    setVerdict(null);
    setBasis('');
    setAlarm('');
  };
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!verdict || !waiting || !basis.trim() || busy) return;
    setBusy(true);
    setAlarm('');
    const reply = await reviewReferenceSeries({ seriesId: waiting.seriesId, seriesVersion: waiting.seriesVersion, decision: verdict.decision, basis: basis.trim() });
    if (!live.current) return;
    setBusy(false);
    const issue = writeIssue(reply, ['RECORDED', 'ALREADY_RECORDED'], seriesReviewOutcomeLabels, '复核');
    if (issue) return setAlarm(issue);
    addToast({ type: 'success', title: `${waiting.seriesId} ${waiting.seriesVersion} ${verdict.decision === 'APPROVED' ? '复核通过了' : '退回了'}`, message: verdict.decision === 'APPROVED' ? '从现在起按新的算' : '登记的人会看到原因，更正以后再来复核' });
    finish();
    quit();
    setNamed('');
  };
  const note = !versions && answer ? '各版没有读到' : '';
  const canNext = mayWrite && !!using && !waiting;
  return (
    <>
      <Sheet
        icon={TrendingUp}
        title={row.seriesId}
        intro={
          <span className="flex flex-wrap items-center gap-2">
            {kindWord(row.kind)}
            <StatusPill label={standing.label} tone={standing.tone} />
          </span>
        }
        onClose={onClose}
      >
        <div className="space-y-6 pb-5">
          <section aria-label="现在" className="space-y-1">
            {row.currentPeriod ? (
              <p className="flex flex-wrap items-baseline gap-x-3">
                <b className="type-display font-semibold tabular-nums text-idpxyz-textBright">{seriesValueText(row.kind, row.currentPeriod.value, row.currency)}</b>
                <span className="type-body text-idpxyz-text">{row.previousPeriod ? `比上一期 ${valueChangeText(row.kind, row.currentPeriod.value, row.previousPeriod.value, row.currency)}` : '第一期'}</span>
              </p>
            ) : (
              <p className="type-value font-medium text-idpxyz-textBright">{state === 'idle' ? '这几天没有公布' : row.standing === undefined ? '现在按哪一期算，没有读到' : '现在没有能用的数'}</p>
            )}
            <p className="type-body text-idpxyz-breadcrumb">{[row.currentPeriod ? `${periodMomentText(row.currentPeriod.startsAt)} 起` : '', standing.detail].filter(Boolean).join('；')}</p>
            {row.upcomingPeriod && row.currentPeriod ? (
              <p className="type-body text-idpxyz-text">
                {periodMomentText(row.upcomingPeriod.startsAt)} 起换成 {seriesValueText(row.kind, row.upcomingPeriod.value, row.currency)}
              </p>
            ) : null}
          </section>
          {note ? (
            <p role="alert" className="type-body text-idpxyz-danger">
              {note}，核对和登记要先看到它们。
              <button type="button" className={linkClass + ' ml-1'} onClick={retry}>
                再读一次
              </button>
            </p>
          ) : null}
          {newer ? (
            <p role="status" className="type-body text-[color:var(--ds-status-warning-fg)]">
              又登了更新的 {newer.seriesVersion}，下面还是 {waiting!.seriesVersion}。
              <button type="button" className={linkClass + ' ml-1'} onClick={() => (setVerdict(null), setAlarm(''), setHeld(''), setNamed(newer.seriesVersion))}>
                看 {newer.seriesVersion}
              </button>
            </p>
          ) : null}
          {waiting && versions ? <Check target={waiting} base={base} corrected={versions.find((v) => v.seriesVersion === waiting.priorVersion && v !== base)} person={person} /> : null}
          {!waiting && returned ? (
            <section aria-label="退回意见" className="space-y-1 rounded-lg border border-[color:var(--ds-status-warning-border)] px-3 py-2">
              <p className="type-body text-idpxyz-text">
                {returned.seriesVersion} 被退回{returned.lastReviewBasis ? `：${returned.lastReviewBasis}` : '了'}
              </p>
              <p className="type-caption text-idpxyz-breadcrumb">{[returned.lastReviewer ? person(returned.lastReviewer) : '', returned.lastReviewedAt ? formatInstant(returned.lastReviewedAt) : ''].filter(Boolean).join('，')}</p>
            </section>
          ) : null}
          {using ? (
            <section aria-label="每期多少" className="space-y-3">
              {waiting ? <h3 className="type-section font-semibold text-idpxyz-textBright">现在用的 {using.seriesVersion}</h3> : null}
              <RateTrend periods={using.periods} kind={row.kind} currency={row.currency} now={now} />
              <Periods rows={readPeriods(using.periods).rows} kind={row.kind} currency={row.currency} />
            </section>
          ) : null}
          <section aria-label="多久公布一次">
            {planning ? (
              <Schedule row={row} asOf={asOf} onDirty={setPlanned} onClose={() => (setPlanning(false), setPlanned(false))} />
            ) : (
              <p className="flex items-center gap-2 type-body text-idpxyz-text">
                <span className="text-idpxyz-breadcrumb">多久公布一次</span>
                {scheduleText(row.schedule)}
                {mayWrite && row.standing !== undefined ? (
                  <button type="button" className={linkClass} onClick={() => setPlanning(true)}>
                    {row.schedule ? '改' : '定一个'}
                  </button>
                ) : null}
              </p>
            )}
          </section>
          {versions?.length ? (
            <section aria-label="登过的各版" className="space-y-1">
              <h3 className="type-section font-semibold text-idpxyz-textBright">登过的各版</h3>
              {versions.map((v) => (
                <Version
                  key={v.seriesVersion}
                  row={v}
                  person={person}
                  using={v === using}
                  onReview={mayReview && versionStandingOf(v).mayReview && v !== waiting ? () => (quit(), setNamed(v.seriesVersion)) : undefined}
                  onCorrect={mayWrite && versionStandingOf(v).mayCorrect ? () => onCorrect(v, versions) : undefined}
                />
              ))}
            </section>
          ) : null}
        </div>
      </Sheet>
      {mayReview || mayWrite || following ? (
        <form ref={form} className="shrink-0 space-y-2 border-t border-idpxyz-border px-5 py-3" onSubmit={(e) => void send(e)}>
          {alarm ? (
            <p role="alert" className="type-body text-idpxyz-danger">
              {alarm}
            </p>
          ) : null}
          {verdict && waiting ? (
            <>
              <textarea
                autoFocus
                rows={2}
                aria-label={verdict.decision === 'APPROVED' ? '核对结果' : '退回原因'}
                placeholder={verdict.decision === 'APPROVED' ? '怎么核对的，如「和来源公布的逐期对过」' : '哪一期和来源对不上，写给登记的人看'}
                className={inputClass.replace('h-8 ', 'py-1.5 leading-5 ')}
                value={basis}
                onChange={(e) => setBasis(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  setVerdict(null);
                }}
              />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={quit}>
                  取消
                </Button>
                <Button type="submit" variant="default" size="sm" className={primaryActionClass} disabled={busy || !basis.trim()}>
                  {busy ? '提交中…' : verdict.decision === 'APPROVED' ? '确认通过' : '确认退回'}
                </Button>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-2">
              {following ? (
                <Button type="button" variant="ghost" size="sm" className="mr-auto" onClick={following.run}>
                  下一项（还有 {following.left} 项）
                </Button>
              ) : null}
              {waiting && !mayReview ? <span className="type-body text-idpxyz-breadcrumb">等有复核权限的同事核对。</span> : null}
              {waiting && mayReview ? (
                <>
                  {waiting.reviewCount ? null : (
                    <Button type="button" variant="outline" size="sm" onClick={() => setVerdict({ decision: 'RETURNED', version: waiting.seriesVersion })}>
                      退回
                    </Button>
                  )}
                  <Button type="button" variant="default" size="sm" className={primaryActionClass} onClick={() => setVerdict({ decision: 'APPROVED', version: waiting.seriesVersion })}>
                    复核通过
                  </Button>
                </>
              ) : null}
              {!waiting && returned && mayWrite && versions ? (
                <Button type="button" variant="default" size="sm" className={primaryActionClass} onClick={() => onCorrect(returned, versions)}>
                  更正
                </Button>
              ) : null}
              {canNext && !returned ? (
                <Button type="button" variant="default" size="sm" className={primaryActionClass} onClick={() => onNext(using, versions!)}>
                  登下一期
                </Button>
              ) : null}
            </div>
          )}
        </form>
      ) : null}
    </>
  );
}

const Muted = ({ children }: { children: ReactNode }) => <span className="block type-caption text-idpxyz-breadcrumb">{children}</span>;

/**
 * 新登的那一版和通过了的那一版差在哪：只摆新加的、改过的，没变的收着。更正一版没通过过的，另说这一期在那一版里写的是多少，
 * 看过那一版的人好认出改了哪儿。
 */
function Check({ target, base, corrected, person }: { target: ReferenceSeriesRecord; base?: ReferenceSeriesRecord; corrected?: ReferenceSeriesRecord; person: (reference: string) => string }) {
  const { rows, removed } = useMemo(() => readPeriods(target.periods, base?.periods), [target, base]);
  const earlier = useMemo(() => (corrected ? readPeriods(target.periods, corrected.periods).rows : []), [target, corrected]);
  const heads = headChanges(target, base);
  const since = (i: number) => {
    const reading = earlier[i];
    if (reading?.against?.kind === 'NEW') return `${corrected!.seriesVersion} 里没有这一期`;
    return reading?.against?.kind === 'CHANGED' ? `和 ${corrected!.seriesVersion} 比：${againstText(reading, target.kind, corrected!.currency)}` : '';
  };
  const touched = rows.filter((r) => r.against?.kind !== 'SAME');
  const same = rows.length - touched.length;
  return (
    <section aria-label="要核对的" className="space-y-2">
      <h3 className="type-section font-semibold text-idpxyz-textBright">
        {target.reviewCount ? `再看一次 ${target.seriesVersion}` : `新登的 ${target.seriesVersion}，对着「${target.sourceIdentifier}」核对`}
      </h3>
      <p className="type-body text-idpxyz-breadcrumb">
        {person(target.registrant)}，{formatInstant(target.registeredAt)} 登记；{labelOf(evidenceGradeLabels, target.evidenceGrade)}
        {target.correctionBasis ? `。更正 ${target.priorVersion}：${target.correctionBasis}` : ''}
      </p>
      {heads.map((line) => (
        <p key={line} className="type-body text-[color:var(--ds-status-warning-fg)]">
          {line}
        </p>
      ))}
      <dl className="rounded-lg border border-[color:var(--ds-status-warning-border)] px-3">
        {[...touched].reverse().map((r) => {
          const caution = valueCaution(target.kind, r.value, r.previousValue);
          return (
            <div key={r.startsAt} className="flex items-baseline gap-3 border-b border-idpxyz-border py-2 last:border-0">
              <dt className="w-40 shrink-0 type-body text-idpxyz-text">
                {periodMomentText(r.startsAt)} 起<Muted>{r.endsAt ? untilText(r.endsAt) : '一直用到登了新的'}</Muted>
              </dt>
              <dd className="min-w-0 flex-1 type-body text-idpxyz-text">
                <b className="type-value font-semibold tabular-nums text-idpxyz-textBright">{seriesValueText(target.kind, r.value, target.currency)}</b>
                <span className="ml-2">{r.previousValue === undefined ? '第一期' : `比上一期 ${valueChangeText(target.kind, r.value, r.previousValue, target.currency)}`}</span>
                {r.against?.kind === 'CHANGED' ? <span className="block text-[color:var(--ds-status-warning-fg)]">{againstText(r, target.kind, base?.currency)}</span> : null}
                {since(rows.indexOf(r)) ? <span className="block">{since(rows.indexOf(r))}</span> : null}
                {caution ? <span className="block text-idpxyz-danger">{caution}</span> : null}
                {r.evidenceRef ? <Muted>公告 {r.evidenceRef}</Muted> : null}
              </dd>
            </div>
          );
        })}
        {touched.length ? null : <p className="py-2 type-body text-idpxyz-text">每一期的数值、起止和公告编号都和 {base!.seriesVersion} 一样。</p>}
      </dl>
      {base && touched.length ? <p className="type-body text-idpxyz-breadcrumb">{same ? `其余 ${same} 期和 ${base.seriesVersion} 一样。` : ''}</p> : null}
      {base && removed.length ? (
        <p role="status" className="type-body text-idpxyz-danger">
          {base.seriesVersion} 里有、这一版没有的：{removed.map((p) => `${periodMomentText(p.startsAt)} 起的 ${seriesValueText(target.kind, p.value, base.currency)}`).join('、')}。那几天的单会取不到数。
        </p>
      ) : null}
    </section>
  );
}

const shownPeriods = 6;

function Periods({ rows, kind, currency }: { rows: readonly PeriodReading[]; kind: string; currency?: string }) {
  const [all, setAll] = useState(false);
  const newest = [...rows].reverse();
  const shown = all ? newest : newest.slice(0, shownPeriods);
  return (
    <div className="overflow-hidden rounded-lg border border-idpxyz-border">
      <table className="w-full type-body">
        <thead className="bg-idpxyz-sidebar text-left text-idpxyz-breadcrumb">
          <tr>
            <th className="px-3 py-1.5 font-normal">从哪天起</th>
            <th className="px-3 py-1.5 text-right font-normal">数值</th>
            <th className="px-3 py-1.5 font-normal">比上一期</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r, i) => (
            <tr key={r.startsAt} className="border-t border-idpxyz-border align-top">
              <td className="px-3 py-1.5 text-idpxyz-text">
                {periodMomentText(r.startsAt)}
                {r.endsAt && (i === 0 || Date.parse(newest[i - 1].startsAt) !== Date.parse(r.endsAt)) ? <Muted>{untilText(r.endsAt)}</Muted> : null}
              </td>
              <td className="px-3 py-1.5 text-right tabular-nums text-idpxyz-textBright">{seriesValueText(kind, r.value, currency)}</td>
              <td className="px-3 py-1.5 tabular-nums text-idpxyz-text">
                {r.previousValue === undefined ? '第一期' : valueChangeText(kind, r.value, r.previousValue, currency)}
                {r.evidenceRef ? <Muted>公告 {r.evidenceRef}</Muted> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {newest.length > shownPeriods ? (
        <button type="button" className={linkClass + ' block w-full border-t border-idpxyz-border px-3 py-1.5 text-left'} onClick={() => setAll(!all)}>
          {all ? '只看最近几期' : `前面还有 ${newest.length - shownPeriods} 期`}
        </button>
      ) : null}
    </div>
  );
}

function Version({ row, person, using, onReview, onCorrect }: { row: ReferenceSeriesRecord; person: (reference: string) => string; using: boolean; onReview?: () => void; onCorrect?: () => void }) {
  const standing = versionStandingOf(row);
  return (
    <details className="group border-t border-idpxyz-border py-2 first-of-type:border-0">
      <summary className="flex cursor-pointer list-none items-center gap-2 type-body">
        <ChevronRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb transition-transform group-open:rotate-90" />
        <span className="font-medium text-idpxyz-textBright">{row.seriesVersion}</span>
        <StatusPill label={using ? '在用' : standing.label} tone={using ? 'good' : standing.tone} />
        <span className="ml-auto truncate text-idpxyz-breadcrumb">
          {person(row.registrant)}，{dayText(row.registeredAt)}
        </span>
      </summary>
      <div className="space-y-2 pb-2 pl-5 pt-2">
        {standing.note ? <p className="type-body text-idpxyz-text">{standing.note}</p> : null}
        {row.correctionBasis ? (
          <p className="type-body text-idpxyz-text">
            更正 {row.priorVersion}：{row.correctionBasis}
          </p>
        ) : null}
        {row.lastReviewBasis ? (
          <p className="type-body text-idpxyz-text">
            {row.lastReviewDecision === 'RETURNED' ? '退回' : '通过'}：{row.lastReviewBasis}
            <Muted>{[row.lastReviewer ? person(row.lastReviewer) : '', row.lastReviewedAt ? formatInstant(row.lastReviewedAt) : ''].filter(Boolean).join('，')}</Muted>
          </p>
        ) : null}
        <p className="type-body text-idpxyz-breadcrumb">
          来源 {row.sourceIdentifier}；{labelOf(evidenceGradeLabels, row.evidenceGrade)}
          {row.quoteBasisId ? `；汇率口径按 ${row.quoteBasisId} ${row.quoteBasisVersion ?? ''}` : ''}
        </p>
        <Periods rows={readPeriods(row.periods).rows} kind={row.kind} currency={row.currency} />
        <div className="flex flex-wrap items-center gap-2">
          {onCorrect ? (
            <Button type="button" variant="outline" size="sm" title="照这一版带出来改，登成新的一版" onClick={onCorrect}>
              更正
            </Button>
          ) : null}
          {onReview ? (
            <Button type="button" variant="outline" size="sm" onClick={onReview}>
              核对这一版
            </Button>
          ) : null}
        </div>
        <TechnicalDetails
          rows={[
            { label: '种类码', value: row.kind },
            { label: '内容摘要', value: row.contentDigest },
            { label: '引用摘要', value: row.referenceDigest },
            { label: '规范化版本', value: row.canonicalization },
            { label: '登记人', value: row.registrant },
          ].filter((r) => r.value)}
        />
      </div>
    </details>
  );
}

const refusals: Record<string, string> = { cadence: '多久公布一次没选对', graceDays: '晚几天填 0 到 31 的整数', timeZone: '时区不认得', seriesId: '这一项还没登过数值' };

/** 多久公布一次：只管提醒，改一次记一次；不想再提醒就选「不定期」。 */
function Schedule({ row, asOf, onDirty, onClose }: { row: ReferenceSeriesCoverageRecord; asOf: string; onDirty: (dirty: boolean) => void; onClose: () => void }) {
  const { addToast } = useToast();
  const own = row.schedule;
  const here = currentDisplayTimeZone();
  const [cadence, setCadence] = useState(own?.cadence ?? '');
  const [grace, setGrace] = useState(String(own?.graceDays ?? 0));
  const [zone, setZone] = useState(own?.timeZone ?? here);
  const [busy, setBusy] = useState(false);
  const [alarm, setAlarm] = useState('');
  const dirty = cadence !== (own?.cadence ?? '') || grace !== String(own?.graceDays ?? 0) || zone !== (own?.timeZone ?? here);
  useEffect(() => onDirty(dirty), [dirty]);
  const loose = cadence === 'IRREGULAR';
  const days = loose ? 0 : Number(grace);
  const sound = loose || (/^\d{1,2}$/.test(grace.trim()) && days <= 31);
  const last = row.upcomingPeriod ?? row.currentPeriod ?? row.previousPeriod;
  const next = cadence && !loose && last ? missedStarts(last.startsAt, { cadence, graceDays: days, timeZone: zone }, last.startsAt)[0] : undefined;
  const zones = [...new Set([zone, here, 'Asia/Shanghai', 'America/New_York', 'America/Los_Angeles', 'UTC'])];
  const save = async () => {
    setBusy(true);
    setAlarm('');
    const answer = await registerSeriesPublicationSchedule({ seriesId: row.seriesId, kind: row.kind, cadence, graceDays: days, timeZone: zone });
    setBusy(false);
    if (answer.kind === 'outcome' && answer.body.outcome === 'NOT_ACCEPTED') return setAlarm(refusals[answer.body.field ?? ''] ?? '有一格没填对');
    const issue = answer.kind === 'outcome' ? '' : writeIssue(answer, [], {}, '保存');
    if (issue) return setAlarm(issue);
    addToast({ type: 'success', title: `${row.seriesId} ${scheduleText({ cadence, graceDays: days, timeZone: zone })}`, message: loose ? '以后不再提醒' : '到了日子还没登新的，会提醒' });
    onClose();
  };
  return (
    <fieldset disabled={busy} aria-label="定多久公布一次" className="m-0 min-w-0 space-y-3 rounded-lg border border-idpxyz-border p-3">
      <div className="grid grid-cols-3 gap-3">
        <Slot label="多久公布一次">
          <select className={inputClass} value={cadence} onChange={(e) => setCadence(e.target.value)}>
            <option value="">未选</option>
            {publicationCadences.map((code) => (
              <option key={code} value={code}>
                {publicationCadenceLabels[code]}
                {code === 'IRREGULAR' ? '，不提醒' : ''}
              </option>
            ))}
          </select>
        </Slot>
        <Slot label="晚几天不算漏" issue={sound ? '' : '填 0 到 31'}>
          <input className={inputClass} inputMode="numeric" disabled={loose} value={loose ? '0' : grace} onChange={(e) => setGrace(e.target.value)} />
        </Slot>
        <Slot label="按哪里的日期">
          <select className={inputClass} value={zone} onChange={(e) => setZone(e.target.value)}>
            {zones.map((z) => (
              <option key={z} value={z}>
                {zoneNames[z] ?? z}
              </option>
            ))}
          </select>
        </Slot>
      </div>
      {next && last ? (
        <p className="type-body text-idpxyz-text">
          最近一期从 {periodMomentText(last.startsAt)} 起，下一期该是 {periodMomentText(next)}
          {Date.parse(next) + days * 86400000 <= Date.parse(asOf) ? '，已经过了，保存以后就会提醒。' : '。'}
        </p>
      ) : null}
      {alarm ? (
        <p role="alert" className="type-body text-idpxyz-danger">
          {alarm}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          取消
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={!cadence || !sound || !dirty} onClick={() => void save()}>
          {busy ? '保存中…' : '保存'}
        </Button>
      </div>
    </fieldset>
  );
}
const zoneNames: Record<string, string> = { 'Asia/Shanghai': '北京时间', 'America/New_York': '美国东部', 'America/Los_Angeles': '美国西部', UTC: 'UTC' };
