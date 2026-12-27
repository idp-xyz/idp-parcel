import { useTabViewState } from '../../templates/workspace-view-state';
import { useState } from 'react';
import { CheckCircle2, ChevronRight, Search } from 'lucide-react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { statusToneBanner, statusToneSurface, statusToneText } from '../../components/status-tone';
import { useMayMakeDecision } from '../use-operator-grants';
import {
  blockedReasonsOf,
  coordinateText,
  coverageRows,
  standingLabel,
  standingNote,
  standingTone,
  type BlockedWrite,
  type CoverageRow,
  type CoverageSummary,
} from './admission-coverage-view';
import type { AdmissionCoverageResponseBody } from './api';
import { AdmissionOpeningDialog } from './AdmissionOpeningDialog';
import { AdmissionRescopeDialog } from './AdmissionRescopeDialog';
import { useScopeNames } from './ScopeNames';

// 本公司生产写入的放行清单：一张按类别分组的表，类别行与各项共用一套列（名称、放行情况、动作），靠左排，余下的宽度留白。上面一排筛选（未放行 / 已放行 / 全部）与检索，类别一行写着谁在提交、放了
// 几项；点开一类列出各项，一项一行——名字、现状、动作。编码默认不显：读的人认的是名字，要对登记文件的人勾「显示编码」。
// 没放行的就地「放行」：没归范围的登准入对照连同生产权威区间，归了范围而缺区间的只登区间、对象范围取对照那一行的——两种在
// 页上是同一个词，差别只在对话框里要不要选对象范围；可以逐项办、整类办、
// 或勾选几项一起办。已归了范围的（放行着的也算）勾上可以「改归范围」，那是一条要另一位操作者确认的提议。对照冲突的要先结束其中一行，页上不替人选。受控命令行的办法收在每一类末尾，两条路登的是同一本册。

type Filter = 'blocked' | 'admitted' | 'all';
type Opening = { writes: BlockedWrite[]; fixedScope?: string; newlyScoped?: number };

// 类别行与各项同一套列，上下才对得齐。
const columns = 'grid grid-cols-[minmax(220px,440px)_190px_120px_minmax(0,1fr)] items-center gap-x-3 px-3';

const filters: { id: Filter; label: string }[] = [
  { id: 'blocked', label: '未放行' },
  { id: 'admitted', label: '已放行' },
  { id: 'all', label: '全部' },
];

function flip(set: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/**
 * 一批写入能不能一起办。一次办理只带一个对象范围：都没归范围的由人选；里面有归了范围的，范围随它们（它们得指着同一个），
 * 没归的跟着归进去——已在册的那一步登记口不会重登。归在不同范围上的、对照冲突的，一起办不了。
 */
function openingOf(rows: readonly CoverageRow[]): Opening | null {
  if (rows.length === 0 || rows.some((row) => row.standing !== 'NOT_MAPPED' && row.standing !== 'NOT_COVERED')) return null;
  const scopes = new Set(rows.filter((row) => row.standing === 'NOT_COVERED').map((row) => row.objectScope));
  if (scopes.size === 0) return { writes: [...rows] };
  const [scope] = scopes;
  if (scopes.size !== 1 || scope === undefined) return null;
  // 跟着归进去的那几项要在对话框里说出来：归错了要走两人确认的改归才撤得回。
  return { writes: [...rows], fixedScope: scope, newlyScoped: rows.filter((row) => row.standing === 'NOT_MAPPED').length };
}

/** 一项能不能改归范围：它得已经归着一个范围。对照冲突的不行——改归要先知道结束哪一行。 */
function rescopable(row: CoverageRow): boolean {
  return row.objectScope !== undefined && row.objectScope !== '' && (row.standing === 'ADMITTED' || row.standing === 'NOT_COVERED');
}

/** 一项的编码：能力与事实类型，对照在册的带上它指到的对象范围。宽屏上自成一列，窄屏上排在名字下面。 */
function codeText(row: CoverageRow): string {
  return `${coordinateText(row)}${row.objectScope ? ` → ${row.objectScope}` : ''}`;
}

export function AdmissionCoveragePanel({
  body,
  summary,
  scopes,
  scopeFor,
  basisSuggestion,
  onChanged,
}: {
  body: AdmissionCoverageResponseBody;
  summary: CoverageSummary;
  scopes: readonly string[];
  /** 所选各项该预填哪个对象范围；判不出答空串。 */
  scopeFor: (writes: readonly BlockedWrite[]) => string;
  basisSuggestion?: string;
  onChanged: () => void;
}) {
  const mayOpen = useMayMakeDecision('GOVERNANCE_ADMISSION_OPENING');
  const mayPropose = useMayMakeDecision('GOVERNANCE_PROPOSAL');
  const names = useScopeNames();
  const [filter, setFilter] = useTabViewState<Filter>('AdmissionCoveragePanel.filter', summary.admitted === summary.total ? 'all' : 'blocked');
  const [query, setQuery] = useTabViewState('AdmissionCoveragePanel.query', '');
  const [showCodes, setShowCodes] = useTabViewState('AdmissionCoveragePanel.showCodes', false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [opening, setOpening] = useState<Opening | null>(null);
  const [rescoping, setRescoping] = useState<CoverageRow[] | null>(null);
  const blockedFamilies = summary.tallies.filter((tally) => tally.blocked > 0).map((tally) => tally.family.code);
  // 头一类没放行的先展开：进来就看得到一组实例，其余各类靠那一行的数字挑着开。
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(blockedFamilies.slice(0, 1)));

  const rows = coverageRows(body);
  const needle = query.trim().toLowerCase();
  const shown = rows.filter(
    (row) =>
      (filter === 'all' || (filter === 'admitted') === (row.standing === 'ADMITTED')) &&
      (needle === '' || row.label.toLowerCase().includes(needle) || row.code.toLowerCase().includes(needle) || row.capability.toLowerCase().includes(needle)),
  );
  const actionable = (row: CoverageRow) => mayOpen && openingOf([row]) !== null;
  const movable = (row: CoverageRow) => mayPropose && rescopable(row);
  const picked = rows.filter((row) => selected.has(row.key) && (actionable(row) || movable(row)));
  const pickedOpening = picked.every(actionable) ? openingOf(picked) : null;
  const pickedRescope = picked.length > 0 && picked.every(movable) ? picked : null;
  const counts: Record<Filter, number> = { blocked: summary.total - summary.admitted, admitted: summary.admitted, all: summary.total };
  const expandable = summary.tallies.map((tally) => tally.family.code);
  const allExpanded = expandable.every((code) => expanded.has(code));

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div role="tablist" aria-label="按现状筛选" className="inline-flex rounded-md border border-idpxyz-border bg-idpxyz-editor p-0.5">
          {filters.map((each) => (
            <button
              key={each.id}
              type="button"
              role="tab"
              aria-selected={filter === each.id}
              onClick={() => setFilter(each.id)}
              className={`rounded px-3 py-1 type-body ${
                filter === each.id ? 'bg-idpxyz-sidebar font-bold text-idpxyz-textBright shadow-sm' : 'text-idpxyz-text hover:text-idpxyz-textBright'
              }`}
            >
              {each.label}
              <span className="ml-1.5 font-normal tabular-nums text-idpxyz-textMuted">{counts[each.id]}</span>
            </button>
          ))}
        </div>
        <label className="relative block w-56">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-idpxyz-textMuted" aria-hidden />
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索写入项" aria-label="搜索写入项" className="h-8 pl-7" />
        </label>
        <label className="flex cursor-pointer items-center gap-1.5 type-body text-idpxyz-text">
          <input type="checkbox" className="h-3.5 w-3.5" checked={showCodes} onChange={(event) => setShowCodes(event.target.checked)} />
          显示编码
        </label>
        <Button type="button" size="sm" variant="ghost" onClick={() => setExpanded(allExpanded ? new Set() : new Set(expandable))}>
          {allExpanded ? '全部收起' : '全部展开'}
        </Button>
      </div>

      {summary.total > 0 && summary.admitted === summary.total ? (
        <p className={`mt-3 flex items-center gap-2 rounded border px-3 py-2 type-body ${statusToneBanner.success}`}>
          <CheckCircle2 className={`h-4 w-4 shrink-0 ${statusToneText.success}`} aria-hidden />
          本公司的生产写入已全部放行。
        </p>
      ) : null}
      {!mayOpen && summary.admitted < summary.total ? <p className="mt-2 type-caption text-idpxyz-textMuted">当前账号没有放行写入的授予，只能查看。</p> : null}

      {picked.length > 0 ? (
        <div className={`sticky top-0 z-10 mt-3 flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 ${statusToneBanner.info}`}>
          <span className="type-body text-idpxyz-textBright">
            已选 <span className="font-bold tabular-nums">{picked.length}</span> 项
          </span>
          {pickedOpening ? (
            <Button type="button" size="sm" className={primaryActionClass} onClick={() => setOpening(pickedOpening)}>
              放行所选
            </Button>
          ) : null}
          {pickedRescope ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setRescoping(pickedRescope)}>
              改归范围
            </Button>
          ) : null}
          {pickedOpening === null && pickedRescope === null ? (
            <span className="type-body text-idpxyz-text">所选各项不能一起办：放行要它们都没放行、且已归范围的归在同一个范围；改归范围要它们都已归了范围。请分开勾选。</span>
          ) : null}
          <Button type="button" size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            取消选择
          </Button>
        </div>
      ) : null}

      <div className="mt-3 overflow-x-auto rounded-md border border-idpxyz-border [&>section]:min-w-[600px]">
        {summary.tallies.map((tally, index) => {
          const code = tally.family.code;
          const familyRows = shown.filter((row) => row.familyCode === code);
          const isOpen = expanded.has(code) || (needle !== '' && familyRows.length > 0);
          const groups = summary.blocked.filter((group) => group.family.code === code);
          const familyBlocked = rows.filter((row) => row.familyCode === code && row.standing !== 'ADMITTED');
          const familyOpening = mayOpen ? openingOf(familyBlocked) : null;
          const reasons = blockedReasonsOf(summary, code);
          const reasonText = tally.blocked === 0 ? '全部放行' : reasons.map((reason) => `${reason.label} ${reason.count} 项`).join('，');
          return (
            <section key={code} className={index > 0 ? 'border-t border-idpxyz-border' : undefined}>
              <div className={`${columns} bg-idpxyz-editor py-2`}>
                <button type="button" aria-expanded={isOpen} onClick={() => setExpanded((previous) => flip(previous, code))} className="flex min-w-0 items-center gap-2 text-left">
                  <ChevronRight className={`h-4 w-4 shrink-0 text-idpxyz-textMuted transition-transform ${isOpen ? 'rotate-90' : ''}`} aria-hidden />
                  <span className="shrink-0 type-body font-bold text-idpxyz-textBright">{tally.family.label}</span>
                  {tally.family.submitter ? <span className="truncate type-caption text-idpxyz-textMuted">{tally.family.submitter}</span> : null}
                </button>
                <span className="flex items-center gap-2.5" title={`共 ${tally.total} 项，已放行 ${tally.admitted} 项`}>
                  <span className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-idpxyz-border" aria-hidden>
                    <span className={`block h-full rounded-full ${statusToneSurface.success}`} style={{ width: `${tally.total === 0 ? 0 : (tally.admitted / tally.total) * 100}%` }} />
                  </span>
                  <span className="whitespace-nowrap type-body tabular-nums text-idpxyz-text">
                    <span className="font-bold text-idpxyz-textBright">{tally.admitted}</span> / {tally.total} 已放行
                  </span>
                </span>
                <span>
                  {familyOpening ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => setOpening(familyOpening)}>
                      放行 {familyBlocked.length} 项
                    </Button>
                  ) : null}
                </span>
                {/* 未放行几项左边的进度已经说了，这一格只说为什么没放行；摆不下时截断，全文在悬停提示里。 */}
                <span className="hidden truncate type-caption text-idpxyz-textMuted 2xl:block" title={reasonText}>
                  {reasonText}
                </span>
              </div>
              {isOpen ? (
                <div className="border-t border-idpxyz-border">
                  {familyRows.length === 0 ? (
                    <p className="px-[52px] py-3 type-body text-idpxyz-textMuted">
                      {needle !== '' ? '这一类没有符合搜索条件的写入。' : filter === 'blocked' ? '这一类已全部放行。' : filter === 'admitted' ? '这一类还没有已放行的写入。' : '这一类没有写入。'}
                    </p>
                  ) : (
                    <ul className="divide-y divide-idpxyz-border">
                      {familyRows.map((row) => {
                        const own = actionable(row) ? openingOf([row]) : null;
                        return (
                          <li key={row.key} className={`${columns} py-2 hover:bg-idpxyz-hover`}>
                            <span className="flex min-w-0 items-start gap-3 pl-6">
                              <span className="flex h-5 w-4 shrink-0 items-center justify-center">
                                {own || movable(row) ? (
                                  <input type="checkbox" className="h-3.5 w-3.5" aria-label={`勾选 ${row.label}`} checked={selected.has(row.key)} onChange={() => setSelected((previous) => flip(previous, row.key))} />
                                ) : null}
                              </span>
                              <span className="min-w-0">
                                <span className="block type-body text-idpxyz-textBright">{row.label}</span>
                                {showCodes ? <span className="mt-0.5 block break-all font-mono type-caption text-idpxyz-textMuted 2xl:hidden">{codeText(row)}</span> : null}
                              </span>
                            </span>
                            <span className="flex" title={standingNote(row.standing)}>
                              <StatusPill label={standingLabel(row.standing)} tone={standingTone(row.standing)} />
                            </span>
                            <span>
                              {own ? (
                                <Button type="button" size="sm" variant="outline" onClick={() => setOpening(own)}>
                                  放行
                                </Button>
                              ) : null}
                            </span>
                            {/* 不看编码时这一格说它归在哪个范围：改归范围要先知道它现在在哪。 */}
                            <span className={`hidden truncate type-caption text-idpxyz-textMuted 2xl:block ${showCodes ? 'font-mono' : ''}`} title={codeText(row)}>
                              {showCodes ? codeText(row) : row.objectScope ? (names.get(row.objectScope)?.name ?? row.objectScope) : null}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {groups.length > 0 && filter !== 'admitted' ? (
                    <details className="border-t border-idpxyz-border py-2 pl-[52px] pr-3">
                      <summary className="cursor-pointer select-none type-caption text-idpxyz-textMuted hover:text-idpxyz-text">改用命令行工具办理</summary>
                      <div className="mt-2 space-y-2.5">
                        {groups.map((group) => (
                          <div key={group.key} className="space-y-1">
                            <p className="type-caption text-idpxyz-text">
                              {standingLabel(group.standing)}的 {group.writes.length} 项：{group.remedy.note}
                            </p>
                            <p className="break-all rounded bg-idpxyz-editor px-2 py-1 font-mono type-caption text-idpxyz-text">{group.remedy.command}</p>
                          </div>
                        ))}
                      </div>
                    </details>
                  ) : null}
                </div>
              ) : null}
            </section>
          );
        })}
      </div>

      {opening ? (
        <AdmissionOpeningDialog
          writes={opening.writes}
          fixedScope={opening.fixedScope}
          newlyScoped={opening.newlyScoped ?? 0}
          suggestedScope={scopeFor(opening.writes)}
          scopes={scopes}
          basisSuggestion={basisSuggestion}
          onClose={() => {
            setOpening(null);
            setSelected(new Set());
          }}
          onAnswered={onChanged}
        />
      ) : null}
      {rescoping ? (
        <AdmissionRescopeDialog
          writes={rescoping}
          scopes={scopes}
          basisSuggestion={basisSuggestion}
          onClose={() => {
            setRescoping(null);
            setSelected(new Set());
          }}
          onAnswered={onChanged}
        />
      ) : null}
    </div>
  );
}
