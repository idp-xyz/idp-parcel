import { useEffect, useMemo, useRef, type MouseEvent, type RefObject } from 'react';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { StateSlot } from '../../templates/state-slot';
import { useTabScroll, useTabViewState } from '../../templates/workspace-view-state';
import { moduleInfoById } from '../../navigation';
import { catalogueViewState } from '../catalogue-view';
import { treeStep } from '../party/party-network';
import { keysTaken, Two } from '../party/party-workspace-parts';
import { Quiet, toneText, WorkspaceTree, type LineLook, type NextStep, type TreeColumn } from '../party/WorkspaceTree';
import { NoResults } from '../../components/states';
import { labelPage } from './label-address';
import { labelSourcingRegistration, type LabelForm, type LabelPicked } from './label-book';
import { scopeRows, type ScopeRow } from './label-sourcing';
import type { MenuRow } from './LabelTables';
import type { LabelNames, useRouteBooks } from './use-label-books';

const columnsAt = (width: number): TreeColumn[] => [
  { key: 'state', header: '走不走得通', width: width >= 720 ? 210 : 170 },
  ...(width >= 760 ? [{ key: 'account', header: '账号', width: 150 }] : []),
  ...(width >= 940 ? [{ key: 'agreement', header: '供应商协议', width: 170 }] : []),
  ...(width >= 1130 ? [{ key: 'plan', header: '采购价卡', width: 176 }] : []),
  ...(width >= 1250 ? [{ key: 'way', header: '面单怎么出', width: 104 }] : []),
];
const module = moduleInfoById[labelPage];
const pickOf = (row: ScopeRow): LabelPicked => (row.kind === 'scope' ? { kind: 'scope', id: row.scope } : { kind: 'route', id: `${row.scope}|${row.route.candidate}` });

/** 一个业务范围能从哪几家渠道里选、各家走不走得通。上下键换行，右栏跟着换。 */
export function ChannelTree({ books, names, may, connected, search, onSearch, searchRef, picked, onPick, onForm, onMenu, width, blocked, following }: {
  books: ReturnType<typeof useRouteBooks>;
  names: LabelNames;
  may: (decision: string) => boolean;
  connected: (account: string) => boolean;
  search: string;
  onSearch: (search: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  picked: LabelPicked | null;
  onPick: (picked: LabelPicked) => void;
  onForm: (form: LabelForm, from: LabelPicked) => void;
  onMenu: (event: Pick<MouseEvent, 'clientX' | 'clientY' | 'preventDefault'>, picked: LabelPicked, row: MenuRow) => void;
  width: number;
  /** 开着菜单、对话框时不接键盘。 */
  blocked: boolean;
  /** 右栏正看着一行：光标走到哪跟到哪。 */
  following: boolean;
}) {
  const active = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const [shut, setShut] = useTabViewState<ReadonlySet<string>>('labels.scopes.shut', () => new Set(), false);
  const [current, setCurrent] = useTabViewState<string | null>('labels.scopes.row', null, false);
  const scroll = useTabScroll('labels.scopes', books.sourcings !== null);
  const stageRef = useRef<HTMLDivElement>(null);
  const mine = may(labelSourcingRegistration);
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const unsure = books.unread.some((name) => name !== '接单依据' && name !== '产品走哪些渠道');
  const rows = useMemo(
    () =>
      books.ready && books.sourcings
        ? scopeRows(books.sourcings, books.keys ?? [], books.books, new Date(), {
            shut: words.length ? new Set() : shut,
            matches: (codes) => {
              const text = codes.flatMap((code) => [code, names.scope(code), names.party(code)]).join('\n').toLowerCase();
              return words.every((word) => text.includes(word));
            },
          })
        : [],
    [books.ready, books.sourcings, books.keys, books.books, shut, words.join(' '), names],
  );
  const nextOf = (row: ScopeRow): NextStep | null => {
    if (!mine) return null;
    const run = (form: LabelForm) => () => (setCurrent(row.key), onForm(form, pickOf(row)));
    if (row.kind === 'route') return row.route.issues.length && !unsure ? { label: '改', title: '换账号、协议或价卡，或者去掉这一家', run: run({ kind: 'sourcing', scope: row.scope, candidate: row.route.candidate }) } : null;
    return row.sourcing ? { label: '加一家', title: '再加一家渠道参加比价', run: run({ kind: 'sourcing', scope: row.scope, candidate: '' }) } : { label: '定渠道', title: '定这个业务范围从哪几家渠道里选', run: run({ kind: 'sourcing', scope: row.scope }) };
  };
  const look = (row: ScopeRow): LineLook => {
    const base = { selectable: true, next: nextOf(row) };
    if (row.kind === 'scope') {
      const bad = unsure ? 0 : row.routes.filter((route) => route.issues.length).length;
      return {
        ...base,
        kind: 'customer',
        folds: true,
        spaced: true,
        name: (
          <b className="truncate font-semibold text-idpxyz-textBright" title={`${names.scope(row.scope)}　${row.scope}`}>
            {names.scope(row.scope)}
          </b>
        ),
        words: row.sourcing ? (
          <span className="truncate">
            <Quiet>{row.routes.length ? `从 ${row.sourcing.candidates.length} 家里选最便宜的` : '一家都没定，比不了价'}</Quiet>
            {bad ? <span className={'ml-2 ' + toneText.warn}>{bad} 家走不通</span> : null}
          </span>
        ) : (
          <span className={toneText.warn}>已经能下单，还没定从哪几家渠道里选</span>
        ),
      };
    }
    const { route } = row;
    return {
      ...base,
      kind: 'agreement',
      name: <Two first={route.name} second={names.party(route.provider) || route.candidate} />,
      cell: (column) => {
        if (column === 'account') return <span className="block truncate font-mono" title={route.account}>{route.account || '—'}</span>;
        if (column === 'agreement') return <Two first={route.source.agreement} second={route.source.agreementVersion ? `锁定 ${route.source.agreementVersion}` : '随协议换版'} />;
        if (column === 'plan') return <Two first={route.source.buyPlan} second={route.source.buyPlanVersion ? `锁定 ${route.source.buyPlanVersion}` : '随价卡调价'} />;
        if (column === 'way') return <Quiet>{connected(route.account) ? '系统下单' : '人去下单'}</Quiet>;
        const text = unsure ? '没读全，说不准' : route.issues.length ? route.issues.join('；') : route.allowed ? '走得通' : '客户不许走这家';
        return (
          <span className={'line-clamp-2 ' + (route.issues.length && !unsure ? toneText.warn : '')} title={text}>
            {text}
          </span>
        );
      },
    };
  };
  const toggle = (row: ScopeRow) => {
    setCurrent(row.key);
    if (row.open === undefined || words.length) return;
    setShut((before) => {
      const after = new Set(before);
      if (!after.delete(row.scope)) after.add(row.scope);
      return after;
    });
  };
  const pick = (row: ScopeRow) => (setCurrent(row.key), onPick(pickOf(row)));

  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || blocked) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (keysTaken(target)) return;
    if (event.key === '/') return event.preventDefault(), searchRef.current?.focus();
    if (target && target !== document.body && !stageRef.current?.contains(target)) return;
    const row = rows.find((each) => each.key === current);
    if (event.key === 'Enter' && row && !target?.closest('button,a')) return event.preventDefault(), pick(row);
    const step = treeStep(rows, current, event.key, Math.max(1, Math.floor((scroll.ref.current?.clientHeight ?? 440) / 46) - 2));
    if (!step) return;
    event.preventDefault();
    if ('toggle' in step) return toggle(step.toggle);
    setCurrent(step.focus);
    stageRef.current?.focus({ preventScroll: true });
    const to = rows.find((each) => each.key === step.focus);
    if (following && to) onPick(pickOf(to));
  };
  const handler = useRef(onKey);
  handler.current = onKey;
  useEffect(() => {
    if (!active) return;
    const listener = (event: KeyboardEvent) => handler.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [active]);

  if (!rows.length) {
    if (books.ready && books.sourcings && words.length) return <NoResults message="没有匹配的业务范围或渠道" onClear={() => onSearch('')} />;
    const state = catalogueViewState(books.ready ? books.answer : null, 0, books.refresh, {
      module,
      endpoint: 'GET /channel-selection-sourcings',
      emptyTitle: '还没定从哪几家渠道里选',
      emptyDescription: '一个业务范围定一份：能走哪几家渠道，各用哪个账号、哪份供应商协议、哪张采购价卡。出面单时系统就在这几家里选最便宜的。',
      emptyAction: mine ? { label: '定渠道', onClick: () => onForm({ kind: 'sourcing', scope: '' }, { kind: 'scope', id: '' }) } : undefined,
      narrowed: false,
    });
    return state.kind === 'ready' ? null : <StateSlot state={state} />;
  }
  return (
    <WorkspaceTree
      label="各业务范围从哪几家渠道里选"
      heading="业务范围和渠道"
      rows={rows}
      columns={columnsAt(width)}
      nameWidth={236}
      endWidth={96}
      current={current}
      selected={picked?.kind === 'scope' ? `scope|${picked.id}` : picked?.kind === 'route' ? `route|${picked.id}` : null}
      scroll={scroll}
      stageRef={stageRef}
      look={look}
      onPick={pick}
      onToggle={toggle}
      onMenu={(row, x, y) => {
        setCurrent(row.key);
        const step = nextOf(row);
        const account = row.kind === 'route' ? row.route.account : '';
        onMenu({ clientX: x, clientY: y, preventDefault: () => undefined }, pickOf(row), {
          forms: mine
            ? [
                ...(row.kind === 'scope' && row.sourcing ? [{ label: '改这几家', form: { kind: 'sourcing', scope: row.scope } as const }] : []),
                { label: step?.label ?? '改', form: row.kind === 'route' ? { kind: 'sourcing', scope: row.scope, candidate: row.route.candidate } : { kind: 'sourcing', scope: row.scope, ...(row.sourcing ? { candidate: '' } : {}) } },
              ]
            : [],
          copies: account ? [{ what: '渠道账号', value: account }] : [],
        });
      }}
    />
  );
}
