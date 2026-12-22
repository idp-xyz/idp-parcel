import { useEffect, useId, useLayoutEffect, useMemo, useRef, type CSSProperties, type RefObject, type UIEventHandler } from 'react';
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Copy, MoreHorizontal, Pencil, Plus } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { labelFor } from '../../vocabulary/status';
import { CompanyLogoMark } from './CompanyLogoMark';
import { companyIdOf, errandOf, groupNames, groupsWithText, headId, tabOfGroup, type Block, type Cell, type CompanyPanelTab, type Errand, type GroupCell, type GroupId, type Issue, type Lift, type Piece, type Section, type Subject } from './company-compare';
import { under } from './party-workspace-parts';
import type { CompanyDrag } from './use-company-drag';

export interface MenuTarget {
  companyId: string;
  cell?: Cell;
  group?: GroupId;
  /** 右键点中的那一块：一位联系人、一个账户、一个地址。 */
  block?: Block;
}
interface CompareProps {
  subjects: readonly Subject[];
  sections: readonly Section[];
  folded: readonly GroupId[];
  current: string | null;
  /** 从别处跳过来要看的那一格：滚到眼前并亮一下。换一份才算又跳了一次。 */
  found: { cell: string } | null;
  /** 右栏里的那一家。 */
  selected: string | null;
  drag: CompanyDrag;
  scroll: { ref: RefObject<HTMLDivElement | null>; style?: CSSProperties; onScroll?: UIEventHandler };
  stageRef: RefObject<HTMLDivElement | null>;
  /** 开票资料复制出去时说的那一句；没登抬头、复制不了是 null。 */
  invoiceBriefOf: (companyId: string) => string | null;
  onFold: (group: GroupId) => void;
  onFoldAll: () => void;
  onPick: (companyId: string, tab: CompanyPanelTab, cell: string) => void;
  /** 点了一格的空处：空着能填的去填，别的看详情。 */
  onOpen: (cell: Cell) => void;
  onRun: (companyId: string, errand: Errand | null, tab: CompanyPanelTab, cell: string) => void;
  onCopy: (what: string, value: string, brief?: string) => void;
  onCopyCell: (cell: Cell) => void;
  onCopyGroup: (group: GroupId, companyId: string) => void;
  onNextIssue: (companyId: string) => void;
  onMenu: (target: MenuTarget, x: number, y: number, cell: string) => void;
  onRetry: () => void;
}

const looks: Record<NonNullable<Piece['look']>, string> = {
  name: 'font-medium text-idpxyz-textBright',
  mono: 'font-mono',
  quiet: 'text-idpxyz-breadcrumb',
  tag: 'co-tag',
  warn: 'text-[color:var(--ds-status-warning-fg)]',
  bad: 'text-[color:var(--ds-status-danger-fg)]',
};
/** 拖着的时候先标出最合适的几行；放在同一家的别处也认，压上去才说。 */
const fits = (lift: Lift | undefined, group: GroupId) => lift?.kind === group;

function Text({ piece, of, onCopy }: { piece: Piece; of: string; onCopy: CompareProps['onCopy'] }) {
  const look = piece.look ? looks[piece.look] : 'text-idpxyz-text';
  if (piece.href)
    return (
      <a href={piece.href} className="co-still text-idpxyz-accent hover:underline">
        {piece.text}
      </a>
    );
  if (!piece.copy) return <span className={look}>{piece.text}</span>;
  return (
    <button
      type="button"
      tabIndex={-1}
      className={'co-copy ' + look}
      title={'点一下复制' + piece.what}
      onClick={(e) => {
        e.stopPropagation();
        onCopy(`${of}的${piece.what}`, piece.copy!);
      }}
    >
      {piece.text}
      <Copy aria-hidden className="co-copy-mark" />
    </button>
  );
}
function Due({ issue, more, onRun }: { issue: Issue; more?: number; onRun: () => void }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      className="co-due"
      data-tone={issue.tone}
      onClick={(e) => {
        e.stopPropagation();
        onRun();
      }}
    >
      {issue.text}
      {more ? ` 等 ${more} 处` : ''}
    </button>
  );
}

/**
 * 公司主体的对照：一家公司一列，同一项资料排在同一行，横着看就知道谁有谁没有。点字复制，点空处看详情，点缺的格子直接填；
 * 联系人和地址能拖到另一家。行、格与放不放得下都在 company-compare.ts 里算。
 */
export function CompanyCompare(props: CompareProps) {
  const { subjects, sections, folded, current, found, selected, drag, scroll, stageRef } = props;
  const id = useId();
  const places = useMemo(() => new Map([...subjects.map((s) => headId(s.id)), ...sections.flatMap((s) => [...s.heads.map((h) => h.id), ...s.lines.flatMap((l) => l.cells.map((c) => c.id))])].map((cell, i) => [cell, i])), [subjects, sections]);
  const at = places.get(current ?? '') ?? -1;
  const element = (cell: string) => document.getElementById(id + places.get(cell));
  const shown = useRef(current);
  useLayoutEffect(() => {
    if (shown.current === current) return;
    shown.current = current;
    if (current) element(current)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current]);
  useEffect(() => {
    const target = found && element(found.cell);
    if (!target) return;
    target.scrollIntoView({ block: 'center', inline: 'nearest' });
    target.dataset.found = '';
    const timer = window.setTimeout(() => delete target.dataset.found, 1600);
    return () => {
      window.clearTimeout(timer);
      delete target.dataset.found;
    };
  }, [found]);
  const lift = drag.view?.source;
  const over = drag.view?.over;
  const everyFolded = sections.every((s) => folded.includes(s.id));
  const single = subjects.length < 2;
  const byId = new Map(subjects.map((s) => [s.id, s]));

  const targetOf = (cell: string): MenuTarget => {
    for (const s of sections) {
      const group = s.heads.find((h) => h.id === cell);
      if (group) return { companyId: group.companyId, group: s.id };
      for (const l of s.lines) {
        const own = l.cells.find((c) => c.id === cell);
        if (own) return { companyId: own.companyId, cell: own, block: own.blocks.length === 1 ? own.blocks[0] : undefined };
      }
    }
    return { companyId: companyIdOf(cell) };
  };

  /** 每一格共用的几样：编号、归谁、光标、落点。 */
  const place = (cell: string, companyId: string, line?: string, group?: GroupId) => {
    const verdict = lift && (group ? fits(lift, group) || over?.line === line : true) ? drag.verdictAt({ companyId, line }) : null;
    const on = over?.companyId === companyId && (over.line ?? '') === (line ?? '');
    return {
      id: id + places.get(cell),
      'data-cell': cell,
      'data-company': companyId,
      'data-line': line,
      'data-current': cell === current || undefined,
      'data-chosen': selected === companyId || undefined,
      'data-drop': verdict ? verdict.tone + (on ? ' over' : '') : undefined,
    };
  };
  const menuOf = (target: MenuTarget, cell: string) => (e: { preventDefault(): void; clientX: number; clientY: number }) => {
    e.preventDefault();
    props.onMenu(target, e.clientX, e.clientY, cell);
  };

  const head = (s: Subject) => {
    const cell = headId(s.id);
    const due = sections.reduce((sum, x) => sum + x.heads.find((h) => h.companyId === s.id)!.issues.length, 0);
    return (
      <div key={s.id} role="columnheader" {...place(cell, s.id)} className="co-cell co-company" data-lifted={(lift?.kind === 'company' && lift.id === s.id) || undefined} onContextMenu={menuOf({ companyId: s.id }, cell)}>
        <div
          className="co-company-main"
          data-lifts={!single || undefined}
          title={s.name + (single ? '' : '\n左右拖，换先后')}
          onPointerDown={single ? undefined : (e) => drag.start(e, { kind: 'company', id: s.id, label: s.short }, s.short)}
          onClick={() => props.onPick(s.id, 'overview', cell)}
        >
          <CompanyLogoMark logo={s.summary.profile?.logo} name={s.row.partyNameKnown ? s.short : undefined} />
          <span className="min-w-0 flex-1">
            <span className="block truncate type-value font-semibold leading-5 text-idpxyz-textBright">{s.short}</span>
            <span className="flex min-w-0 items-center gap-1.5 type-caption leading-4 text-idpxyz-breadcrumb">
              <span className="truncate">
                {s.id}
                {s.row.status === 'EFFECTIVE' ? '' : ' · ' + labelFor(s.row.status)}
              </span>
              {due ? (
                <button
                  type="button"
                  tabIndex={-1}
                  className="co-more co-still"
                  title="跳到要补的那一格，再点看下一处"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onNextIssue(s.id);
                  }}
                >
                  {due} 处要补
                </button>
              ) : null}
            </span>
          </span>
        </div>
        <button type="button" tabIndex={-1} className="sw-icon co-still" aria-haspopup="menu" aria-label={`${s.short}的更多操作`} title="更多操作" onClick={(e) => props.onMenu({ companyId: s.id }, ...under(e.currentTarget), cell)}>
          <MoreHorizontal aria-hidden className="h-4 w-4" />
        </button>
      </div>
    );
  };
  const groupCell = (section: Section, h: GroupCell, open: boolean) => {
    const s = byId.get(h.companyId)!;
    const issues = open ? h.issues.filter((i) => !i.line) : h.issues;
    const invoice = section.id === 'invoice' ? props.invoiceBriefOf(s.id) : null;
    const copyable = section.id !== 'invoice' && groupsWithText.includes(section.id) && section.lines.some((l) => l.cells.find((c) => c.companyId === s.id)?.blocks.length);
    return (
      <div key={h.id} role="gridcell" {...place(h.id, s.id, section.id, section.id)} className="co-cell co-band-cell" onClick={() => props.onFold(section.id)} onContextMenu={menuOf({ companyId: s.id, group: section.id }, h.id)}>
        {h.pill ? (
          <span title={h.pill.title}>
            <StatusPill code={h.pill.code} label={h.pill.label} tone={h.pill.tone} />
          </span>
        ) : null}
        {!open && h.text ? <span className="min-w-0 truncate text-idpxyz-breadcrumb">{h.text}</span> : null}
        {issues.length ? <Due issue={issues[0]} more={issues.length > 1 ? issues.length : undefined} onRun={() => props.onRun(s.id, issues[0].errand, tabOfGroup[section.id], h.id)} /> : null}
        {invoice || copyable ? (
          <button
            type="button"
            tabIndex={-1}
            className={'co-take ' + (invoice ? '' : 'co-quiet')}
            title={invoice ? '整段复制，发给对方开票用\n' + invoice : `整段复制${s.short}的${groupNames[section.id]}`}
            onClick={(e) => {
              e.stopPropagation();
              props.onCopyGroup(section.id, s.id);
            }}
          >
            <Copy aria-hidden className="h-3 w-3" />
            {invoice ? '复制开票资料' : '复制'}
          </button>
        ) : null}
      </div>
    );
  };
  const cellView = (c: Cell) => {
    const s = byId.get(c.companyId)!;
    const { line } = c;
    const empty = !c.blocks.length && !c.issues.length;
    const errand = errandOf(c);
    const adds = ['account', 'number', 'contact'].includes(line.group);
    return (
      <div key={c.id} role="gridcell" {...place(c.id, s.id, line.id, line.group)} className="co-cell" data-fill={(empty && !c.state && !!errand) || undefined} onClick={() => props.onOpen(c)} onContextMenu={menuOf({ companyId: s.id, cell: c }, c.id)}>
        <div className="min-w-0 flex-1">
          {c.blocks.map((b, i) => (
            <div
              key={i}
              className="co-block"
              data-lifts={b.lift ? '' : undefined}
              data-lifted={(b.lift && lift?.kind === b.lift.kind && lift.id === b.lift.id && (lift.kind === 'contact' ? lift.index === (b.lift as typeof lift).index : lift.kind === 'address' && lift.from === (b.lift as typeof lift).from)) || undefined}
              onPointerDown={b.lift ? (e) => drag.start(e, b.lift!, b.lift!.label) : undefined}
              onContextMenu={(e) => {
                e.stopPropagation();
                menuOf({ companyId: s.id, cell: c, block: b }, c.id)(e);
              }}
            >
              {b.lines.map((pieces, k) => (
                <div key={k} className="co-text">
                  {pieces.map((p, n) => (
                    <Text key={n} piece={p} of={s.short} onCopy={props.onCopy} />
                  ))}
                </div>
              ))}
            </div>
          ))}
          {c.issues.map((i) => (
            <Due key={i.text} issue={i} onRun={() => props.onRun(s.id, i.errand, line.tab, c.id)} />
          ))}
          {!empty ? null : c.state === 'pending' ? (
            <span className="text-idpxyz-breadcrumb">…</span>
          ) : c.state === 'later' ? (
            <span className="text-idpxyz-breadcrumb" title="资料已经登了，还没到生效时间。点开看资料版本">
              待生效
            </span>
          ) : c.state === 'unread' ? (
            <button
              type="button"
              tabIndex={-1}
              className="text-idpxyz-breadcrumb hover:text-idpxyz-accent"
              onClick={(e) => {
                e.stopPropagation();
                props.onRetry();
              }}
            >
              没读到 · 重试
            </button>
          ) : (
            <>
              <span className="co-none">—</span>
              {errand ? (
                <span className="co-fill">
                  <Plus aria-hidden className="h-3.5 w-3.5" />
                  {adds ? '添加' : '填写'}
                </span>
              ) : null}
            </>
          )}
        </div>
        {c.blocks.length ? (
          <span className="co-tools">
            {c.blocks.some((b) => b.text && b.lines.length > 1) || c.blocks.length > 1 ? (
              <button
                type="button"
                tabIndex={-1}
                className="co-tool"
                aria-label={`整段复制${s.short}的${line.label}`}
                title="整段复制（C）"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onCopyCell(c);
                }}
              >
                <Copy aria-hidden className="h-3.5 w-3.5" />
              </button>
            ) : null}
            {errand ? (
              <button
                type="button"
                tabIndex={-1}
                className="co-tool"
                aria-label={`修改${s.short}的${line.label}`}
                title="修改（E）"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onRun(s.id, errand, line.tab, c.id);
                }}
              >
                <Pencil aria-hidden className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </span>
        ) : null}
      </div>
    );
  };

  return (
    <div ref={scroll.ref} style={scroll.style} onScroll={scroll.onScroll} className="co-scroll">
      <div
        ref={stageRef}
        role="grid"
        aria-label="各公司的资料对照"
        aria-activedescendant={at >= 0 ? id + at : undefined}
        tabIndex={0}
        className="co-board"
        style={{ '--co-n': subjects.length } as CSSProperties}
        // 点了哪里焦点都留在整张表上，接着按方向键就从那一格走；要打开表单、菜单的，随后再把焦点拿走。
        onClickCapture={(e) => e.currentTarget.focus({ preventScroll: true })}
        // 键盘上的菜单键落在整张表上，照光标所在的那一格打开。
        onContextMenu={(e) => {
          const box = e.target === e.currentTarget && current ? element(current)?.getBoundingClientRect() : undefined;
          if (!box) return;
          e.preventDefault();
          props.onMenu(targetOf(current!), box.left + 24, box.top + 24, current!);
        }}
      >
        <div role="row" className="co-row co-head">
          <div role="columnheader" className="co-label">
            <button type="button" className="co-fold" title={everyFolded ? '每一组都展开（Shift + →）' : '只留每组一行（Shift + ←）'} onClick={props.onFoldAll}>
              {everyFolded ? <ChevronsUpDown aria-hidden className="h-3.5 w-3.5" /> : <ChevronsDownUp aria-hidden className="h-3.5 w-3.5" />}
              {everyFolded ? '全部展开' : '全部收起'}
            </button>
          </div>
          {subjects.map(head)}
        </div>
        {sections.map((section) => {
          const open = !folded.includes(section.id);
          return (
            <div key={section.id} role="rowgroup" aria-label={groupNames[section.id]}>
              <div role="row" className="co-row co-band">
                <div role="rowheader" className="co-label">
                  <button type="button" tabIndex={-1} className="co-group" aria-expanded={open} onClick={() => props.onFold(section.id)}>
                    {open ? <ChevronDown aria-hidden className="h-3.5 w-3.5" /> : <ChevronRight aria-hidden className="h-3.5 w-3.5" />}
                    {groupNames[section.id]}
                  </button>
                </div>
                {section.heads.map((h) => groupCell(section, h, open))}
              </div>
              {open
                ? section.lines.map(({ line, cells }) => (
                    <div key={line.id} role="row" className="co-row co-line">
                      <div role="rowheader" className="co-label">
                        {line.label}
                      </div>
                      {cells.map(cellView)}
                    </div>
                  ))
                : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
