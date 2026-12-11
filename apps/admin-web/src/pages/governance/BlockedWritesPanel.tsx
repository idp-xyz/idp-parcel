import { useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { useMayMakeDecision } from '../use-operator-grants';
import { coordinateText, standingLabel, type BlockedGroup, type BlockedWrite, type CoverageSummary } from './admission-coverage-view';
import { AdmissionOpeningDialog } from './AdmissionOpeningDialog';

// 未放行的各项，按族分小节；族内按「卡在哪 + 对象范围」归组。没登对照的可以逐项或勾选几项「开通」（对照连同区间）；对照已在
// 而缺区间的「补区间」，对象范围取对照那一行的；对照冲突的要先结束其中一行，页上不替人选。受控命令行的补法收在每组的
// 「命令行补法」里，两条路登的是同一本册。

type Opening = { writes: BlockedWrite[]; fixedScope?: string };

function GroupActions({ group, mayOpen, onOpen }: { group: BlockedGroup; mayOpen: boolean; onOpen: (opening: Opening) => void }) {
  if (!mayOpen) return null;
  if (group.standing === 'NOT_MAPPED') {
    return (
      <Button type="button" size="sm" variant="outline" onClick={() => onOpen({ writes: group.writes })}>
        开通这一组
      </Button>
    );
  }
  if (group.standing === 'NOT_COVERED' && group.objectScope) {
    return (
      <Button type="button" size="sm" variant="outline" onClick={() => onOpen({ writes: group.writes, fixedScope: group.objectScope })}>
        补区间
      </Button>
    );
  }
  return null;
}

export function BlockedWritesPanel({
  summary,
  scopes,
  scopeFor,
  onChanged,
}: {
  summary: CoverageSummary;
  scopes: readonly string[];
  /** 所选各项该预填哪个对象范围；判不出答空串。 */
  scopeFor: (writes: readonly BlockedWrite[]) => string;
  onChanged: () => void;
}) {
  const mayOpen = useMayMakeDecision('GOVERNANCE_ADMISSION_OPENING');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [opening, setOpening] = useState<Opening | null>(null);

  if (summary.blocked.length === 0) {
    return <p className="type-body text-idpxyz-textMuted">本公司的生产写入全部放行。</p>;
  }
  const unmapped = summary.blocked.filter((group) => group.standing === 'NOT_MAPPED').flatMap((group) => group.writes);
  const picked = unmapped.filter((write) => selected.has(write.key));
  const toggle = (key: string) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="space-y-5">
      {mayOpen && unmapped.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" disabled={picked.length === 0} onClick={() => setOpening({ writes: picked })}>
            开通所选{picked.length > 0 ? `（${picked.length} 项）` : ''}
          </Button>
          <span className="type-caption text-idpxyz-textMuted">勾选没登对照的几项，一次落到同一个对象范围。</span>
        </div>
      ) : null}
      {summary.tallies
        .filter((tally) => tally.blocked > 0)
        .map((tally) => (
          <section key={tally.family.code} className="space-y-2">
            <h3 className="type-body font-bold text-idpxyz-textBright">
              {tally.family.label}
              <span className="ml-2 type-caption font-normal text-idpxyz-textMuted">
                {tally.blocked} 项 · {tally.family.submitter}
              </span>
            </h3>
            {summary.blocked
              .filter((group) => group.family.code === tally.family.code)
              .map((group) => (
                <div key={group.key} className="space-y-2 rounded border border-idpxyz-border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="type-body leading-5 text-idpxyz-text">
                      <span className="text-idpxyz-danger">{standingLabel(group.standing)}</span>
                      {group.objectScope ? (
                        <>
                          {' · 对象范围 '}
                          <span className="font-mono break-all">{group.objectScope}</span>
                        </>
                      ) : null}
                      {` · ${group.writes.length} 项`}
                    </p>
                    <span className="ml-auto">
                      <GroupActions group={group} mayOpen={mayOpen} onOpen={setOpening} />
                    </span>
                  </div>
                  {group.standing === 'MAPPING_CONFLICT' ? (
                    <p className="type-caption text-idpxyz-textMuted">同一项有两行对照同时生效，先结束其中一行；页上不替人选哪一行。</p>
                  ) : null}
                  <details>
                    <summary className="cursor-pointer type-caption text-idpxyz-textMuted">命令行补法</summary>
                    <div className="mt-1 space-y-1">
                      <p className="font-mono type-caption break-all text-idpxyz-text">{group.remedy.command}</p>
                      <p className="type-caption text-idpxyz-textMuted">{group.remedy.note}</p>
                    </div>
                  </details>
                  <ul className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2">
                    {group.writes.map((write) => (
                      <li key={write.key} className="flex min-w-0 items-start gap-2 type-body leading-4">
                        {mayOpen && group.standing === 'NOT_MAPPED' ? (
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            aria-label={`勾选 ${write.label}`}
                            checked={selected.has(write.key)}
                            onChange={() => toggle(write.key)}
                          />
                        ) : null}
                        <span className="min-w-0 flex-1">
                          <p>{write.label}</p>
                          <p className="font-mono type-caption text-idpxyz-textMuted break-all">{coordinateText(write)}</p>
                        </span>
                        {mayOpen && (group.standing === 'NOT_MAPPED' || (group.standing === 'NOT_COVERED' && group.objectScope)) ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              setOpening(group.standing === 'NOT_MAPPED' ? { writes: [write] } : { writes: [write], fixedScope: group.objectScope })
                            }
                          >
                            {group.standing === 'NOT_MAPPED' ? '开通' : '补区间'}
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
          </section>
        ))}
      {opening ? (
        <AdmissionOpeningDialog
          writes={opening.writes}
          fixedScope={opening.fixedScope}
          suggestedScope={scopeFor(opening.writes)}
          scopes={scopes}
          onClose={() => {
            setOpening(null);
            setSelected(new Set());
          }}
          onAnswered={onChanged}
        />
      ) : null}
    </div>
  );
}
