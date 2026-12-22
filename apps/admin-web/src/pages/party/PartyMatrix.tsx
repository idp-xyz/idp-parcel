import { useId, useLayoutEffect, useMemo, useRef, type CSSProperties, type RefObject, type UIEventHandler } from 'react';
import { MoreHorizontal, Plus } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { PartyTile, partyRoleTileKind } from './party-role-visuals';
import { Logo, under } from './party-workspace-parts';
import { companyOf, readyText, relationsOf, roleCounts, roleName, spanText, stagePills, type Book, type Matrix, type Parties, type Relation, type Unit } from './party-network';
import type { PartyDrag } from './use-party-drag';

export interface MatrixProps {
  book: Book;
  matrix: Matrix;
  current: string | null;
  selected: string | null;
  /** 右栏里看的是和哪家公司的合作。 */
  focus: string;
  mayWrite: boolean;
  drag: PartyDrag;
  scroll: { ref: RefObject<HTMLDivElement | null>; style?: CSSProperties; onScroll?: UIEventHandler };
  stageRef: RefObject<HTMLDivElement | null>;
  onPick: (kind: 'unit' | 'company', id: string, companyId?: string, cell?: string) => void;
  onRelation: (id: string, cell: string) => void;
  onCooperate: (parties: Parties, cell?: string) => void;
  onMenu: (target: { unit?: Unit; companyId?: string; relation?: Relation }, x: number, y: number, cell?: string) => void;
}

export function MatrixView(props: MatrixProps) {
  const { book, matrix, current, selected, focus, mayWrite, drag, scroll, stageRef } = props;
  const id = useId();
  const cells = useMemo(() => new Map(matrix.groups.flatMap((g) => g.rows.flatMap((r) => r.cells.map((c) => c.id))).map((cell, i) => [cell, i])), [matrix]);
  const at = cells.get(current ?? '') ?? -1;
  const shown = useRef(current);
  useLayoutEffect(() => {
    if (shown.current === current) return;
    shown.current = current;
    if (at >= 0) document.getElementById(id + at)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current, at, id]);
  const source = drag.view?.source;
  const overId = drag.view?.over?.companyId;
  const everyRelation = useMemo(() => new Map(matrix.columns.map((c) => [c.id, book.units.flatMap((u) => relationsOf(book, u.id, c.id))])), [book, matrix.columns]);
  return (
    <div className="sw-cover">
      <div ref={scroll.ref} style={scroll.style} onScroll={scroll.onScroll} className="sw-matrix-scroll" data-pane="list">
        <div ref={stageRef} role="grid" aria-label="往来单位和我方各公司的合作" aria-activedescendant={at >= 0 ? id + at : undefined} tabIndex={0} className="sw-matrix bp-matrix" style={{ '--sw-n': matrix.columns.length } as CSSProperties}>
          <div role="row" className="sw-matrix-row sw-matrix-head">
            <div role="columnheader" className="sw-segment sw-corner">
              往来单位
            </div>
            {matrix.columns.map((c) => {
              const verdict = source ? drag.verdictAt({ companyId: c.id }) : null;
              return (
                <div key={c.id} role="columnheader" className="sw-column" data-company={c.id} data-drop={verdict ? verdict.tone + (overId === c.id ? ' over' : '') : undefined}>
                  <button
                    type="button"
                    className="sw-column-button bp-lift"
                    aria-pressed={selected === 'company:' + c.id}
                    title={c.name}
                    onPointerDown={mayWrite && !c.closed && matrix.columns.length > 1 ? (e) => drag.start(e, { id: c.id, from: c.id, role: 'SUPPLIER' }, c.short) : undefined}
                    onClick={() => props.onPick('company', c.id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      props.onMenu({ companyId: c.id }, e.clientX, e.clientY);
                    }}
                  >
                    <Logo of={c} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold leading-4 text-idpxyz-textBright">{c.short}</span>
                      <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{c.closed ? '已停用' : roleCounts(everyRelation.get(c.id)!) || '还没有往来单位'}</span>
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
          {matrix.groups.map((g) => (
            <div key={g.label} role="rowgroup" aria-label={g.label}>
              <div aria-hidden className="sw-matrix-group">
                {g.label} {g.rows.length} 家
              </div>
              {g.rows.map(({ unit, cells: row }) => {
                const ready = readyText(book, unit);
                const still = unit.status === 'DEACTIVATED' || unit.nameless;
                const lifts = mayWrite && !still;
                return (
                  <div key={unit.id} role="row" className="sw-matrix-row bp-matrix-row">
                    <div
                      role="rowheader"
                      className="sw-segment bp-unit"
                      data-lifts={lifts || undefined}
                      data-lifted={(source?.id === unit.id && !source.from) || undefined}
                      data-selected={selected === 'unit:' + unit.id || undefined}
                      title={unit.name + (lifts ? '\n拖到右边的公司，建立合作' : '')}
                      onPointerDown={lifts ? (e) => drag.start(e, { id: unit.id, from: '', role: g.role }, unit.short) : undefined}
                      onClick={() => props.onPick('unit', unit.id)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        props.onMenu({ unit }, e.clientX, e.clientY);
                      }}
                    >
                      <Logo of={unit} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium leading-[18px] text-idpxyz-textBright">{unit.short}</span>
                        <span className="flex items-center gap-1.5 type-caption leading-4 text-idpxyz-breadcrumb">
                          {ready.missing ? <span aria-hidden className="bp-dot" /> : null}
                          <span className="truncate">{ready.missing || still ? ready.text : unit.id}</span>
                        </span>
                      </span>
                    </div>
                    {row.map((c) => {
                      const verdict = source?.id === unit.id ? drag.verdictAt({ companyId: c.companyId }) : null;
                      const drop = verdict ? verdict.tone + ' fits' + (overId === c.companyId ? ' over' : '') : undefined;
                      const open = !c.relations.length;
                      const shut = still || !!companyOf(book, c.companyId)?.closed;
                      const idle = unit.id === c.companyId || (open && (!mayWrite || shut));
                      return (
                        <div
                          key={c.id}
                          role="gridcell"
                          id={id + cells.get(c.id)}
                          className="sw-cell"
                          data-cell={c.id}
                          data-company={c.companyId}
                          data-open={(open && !idle) || undefined}
                          data-idle={idle || undefined}
                          data-current={c.id === current || undefined}
                          data-drop={drop}
                          data-aside={(!!source && source.id !== unit.id) || undefined}
                          aria-selected={selected === 'unit:' + unit.id && focus === c.companyId}
                          onClick={(e) => {
                            if (idle || (e.target instanceof Element && e.target.closest('button,.sw-card'))) return;
                            if (open) props.onCooperate({ unitId: unit.id, companyId: c.companyId }, c.id);
                            else props.onPick('unit', unit.id, c.companyId, c.id);
                          }}
                          onContextMenu={(e) => {
                            if (idle) return;
                            e.preventDefault();
                            const card = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-relation]')?.dataset.relation : undefined;
                            props.onMenu({ unit, companyId: c.companyId, relation: c.relations.find((r) => r.id === card) ?? c.relations[0] }, e.clientX, e.clientY, c.id);
                          }}
                        >
                          {idle ? (
                            <span className="text-idpxyz-breadcrumb opacity-60">
                              <span aria-hidden>—</span>
                              <span className="sr-only">{unit.id === c.companyId ? '自己' : '没有合作'}</span>
                            </span>
                          ) : open ? (
                            <span className="sw-cell-able">
                              <Plus aria-hidden className="h-3.5 w-3.5 shrink-0" />
                              <span className="truncate">建立合作</span>
                            </span>
                          ) : (
                            <>
                              <div className="sw-cards">
                                {c.relations.map((r) => {
                                  const may = lifts && r.stage !== 'ENDED';
                                  return (
                                    <div
                                      key={r.id}
                                      className="sw-card bp-relation"
                                      data-relation={r.id}
                                      data-stage={r.stage}
                                      data-draft={r.stage === 'CANDIDATE' || r.stage === 'SCHEDULED' ? '' : undefined}
                                      data-draggable={may ? '' : undefined}
                                      data-chosen={selected === 'relation:' + r.id || undefined}
                                      data-lifted={(source?.id === unit.id && source.from === c.companyId && source.role === r.role) || undefined}
                                      title={[roleName(r.role) + '：' + r.record.scope, spanText(r.record, r.stage), ...(may ? ['拖到另一家公司，照这个角色再建一段'] : [])].join('\n')}
                                      onPointerDown={may ? (e) => drag.start(e, { id: unit.id, from: c.companyId, role: r.role, scope: r.record.scope }, `${unit.short} · ${roleName(r.role)}`) : undefined}
                                      onClick={(e) => {
                                        if (!(e.target instanceof Element && e.target.closest('button'))) props.onRelation(r.id, c.id);
                                      }}
                                    >
                                      <PartyTile kind={partyRoleTileKind(r.role.replace('~', ''))} small />
                                      <span className="min-w-0 flex-1">
                                        <span className="block truncate font-medium leading-4 text-idpxyz-textBright">{roleName(r.role)}</span>
                                        <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{r.record.scope}</span>
                                      </span>
                                      {r.stage === 'EFFECTIVE' ? null : <StatusPill {...stagePills[r.stage]} />}
                                      <button type="button" tabIndex={-1} className="sw-icon sw-card-menu" aria-haspopup="menu" aria-label="更多操作" title="更多操作" onClick={(e) => props.onMenu({ unit, companyId: c.companyId, relation: r }, ...under(e.currentTarget), c.id)}>
                                        <MoreHorizontal aria-hidden className="h-4 w-4" />
                                      </button>
                                    </div>
                                  );
                                })}
                              </div>
                              {mayWrite && !shut ? (
                                <button type="button" tabIndex={-1} className="sw-cell-more" aria-label="再登记一个角色" title="再登记一个角色" onClick={() => props.onCooperate({ unitId: unit.id, companyId: c.companyId, role: '' }, c.id)}>
                                  <Plus aria-hidden className="h-3.5 w-3.5" />
                                </button>
                              ) : null}
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
