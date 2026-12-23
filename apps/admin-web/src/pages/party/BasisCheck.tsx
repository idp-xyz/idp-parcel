// 照接单依据去找，每一种找没找到：右栏里逐条列，「接单核对」里一户一行排开。判法全在服务端，这里只摆。
import type { CSSProperties, RefObject, UIEventHandler } from 'react';
import { Check, CircleSlash, Copy, Hourglass, TriangleAlert } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { basisAddAt, basisBookAt, basisSeenAt } from './basis-places';
import { contractFor } from './basis-start';
import { accountPill, basisName, foundOf, gapText, waivesControl, type AccountNode, type CheckGroup, type CustomerNode, type FoundState } from './customer-cover';
import { linkClass, Logo } from './party-workspace-parts';
import type { NextStep } from './WorkspaceTree';

/** 一组产品里一种依据的样子；各产品找到的可能不是同一份，逐份列。 */
interface Spot {
  state: FoundState;
  found: { objectId: string; version?: string }[];
}
function spotOf(node: AccountNode, group: CheckGroup, kind: string): Spot {
  const all = group.results.map((r) => foundOf(r, node.basis?.version.requiredBases ?? [], kind));
  // 没找齐时服务端不说各找到了哪一份；合同是哪一份、它写没写明不做财务控制，这边认得出来。
  const line = all[0]?.state === 'found' && !all[0].objectId ? contractFor(node, node.basis?.version.scope) : undefined;
  if (kind === 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY' && line && waivesControl(line)) return { state: 'waived', found: [] };
  const contract = kind === 'CUSTOMER_CONTRACT' ? line?.record : undefined;
  if (contract) return { state: 'found', found: [{ objectId: contract.objectId, version: contract.version }] };
  const found = new Map(all.flatMap((f) => (f.objectId ? [[f.objectId + '@' + (f.version ?? ''), { objectId: f.objectId, version: f.version }] as const] : [])));
  return { state: all[0]?.state ?? 'unsure', found: [...found.values()] };
}
const looks: Record<FoundState, { text: string; tone: string; icon: typeof Check | null }> = {
  found: { text: '找到了', tone: 'text-[color:var(--ds-status-success-fg)]', icon: Check },
  missing: { text: '缺', tone: 'text-idpxyz-danger', icon: TriangleAlert },
  unlisted: { text: '没列这些产品', tone: 'text-idpxyz-danger', icon: TriangleAlert },
  conflict: { text: '两份同时在用', tone: 'text-idpxyz-danger', icon: Copy },
  waiting: { text: '等合同', tone: 'text-idpxyz-breadcrumb', icon: Hourglass },
  waived: { text: '合同写明不做', tone: 'text-idpxyz-breadcrumb', icon: CircleSlash },
  unsure: { text: '说不准', tone: 'text-[color:var(--ds-status-warning-fg)]', icon: TriangleAlert },
  unneeded: { text: '不用', tone: 'text-idpxyz-breadcrumb', icon: null },
};
const listed = 3;

/** 右栏里：一组产品一段，要找的每种一行，缺的那行就地去补。 */
export function CheckList({ node, productName, onSign }: { node: AccountNode; productName: (id: string) => string; onSign?: () => void }) {
  const required = node.basis?.version.requiredBases ?? [];
  const contract = contractFor(node, node.basis?.version.scope)?.key ?? '';
  if (node.state === 'stopped' || !node.groups.length) return <p className="type-body text-idpxyz-text">{node.state === 'stopped' ? '账户停用了，不再核对。' : '这会儿没有核到，刷新再看。'}</p>;
  return (
    <div className="space-y-3">
      {node.groups.map((group) => (
        <div key={group.key}>
          {group.products.length ? (
            <p className="mb-1 truncate type-body text-idpxyz-breadcrumb" title={group.products.map(productName).join('、')}>
              {group.products.slice(0, listed).map(productName).join('、')}
              {group.products.length > listed ? ` 等 ${group.products.length} 个产品` : ''}
            </p>
          ) : null}
          <ul className="rounded-lg border border-idpxyz-border">
            {required.map((kind) => (
              <CheckLine key={kind} {...{ kind, contract, onSign }} spot={spotOf(node, group, kind)} />
            ))}
          </ul>
          {!group.ready && !group.results[0].missing.some((kind) => required.includes(kind)) && !group.results[0].conflicting.length ? <p className="mt-1 type-body text-[color:var(--ds-status-warning-fg)]">{gapText(group)}</p> : null}
        </div>
      ))}
      {node.unlisted.length ? <p className="type-body text-idpxyz-breadcrumb">合同里没有、不用核的：{node.unlisted.map(productName).join('、')}</p> : null}
    </div>
  );
}
function CheckLine({ kind, spot, contract, onSign }: { kind: string; spot: Spot; contract: string; onSign?: () => void }) {
  const { text, tone, icon: Icon } = looks[spot.state];
  // 只能看的人不给去补的入口。
  const add = onSign && basisAddAt(kind, contract);
  const book = basisBookAt(kind, contract);
  return (
    <li className="sw-list-item !px-3 !py-1.5">
      <span className={'grid h-4 w-4 shrink-0 place-items-center ' + tone}>{Icon ? <Icon aria-hidden className="h-3.5 w-3.5" /> : null}</span>
      <span className="min-w-0 flex-1 truncate type-value text-idpxyz-text">{basisName(kind)}</span>
      {spot.found.length ? (
        <span className="flex min-w-0 flex-wrap justify-end gap-x-2">
          {spot.found.slice(0, listed).map((f) => {
            const at = basisSeenAt(kind, f.objectId, f.version);
            const code = [f.objectId, f.version].filter(Boolean).join(' ');
            return at ? (
              <a key={code} className={linkClass + ' font-mono'} href={at}>
                {code}
              </a>
            ) : (
              <span key={code} className="font-mono type-body text-idpxyz-text">
                {code}
              </span>
            );
          })}
          {spot.found.length > listed ? <span className="type-body text-idpxyz-breadcrumb">等 {spot.found.length} 份</span> : null}
        </span>
      ) : (
        <span className={'shrink-0 type-body ' + tone}>{text}</span>
      )}
      {spot.state === 'missing' && kind === 'CUSTOMER_CONTRACT' && onSign ? (
        <button type="button" className="bp-next shrink-0" onClick={onSign}>
          签合同
        </button>
      ) : spot.state === 'missing' && add ? (
        <a className="bp-next shrink-0 self-center" href={add}>
          {kind === 'SETTLEMENT_POLICY' ? '去定' : '去补'}
        </a>
      ) : spot.state === 'conflict' && book ? (
        <a className="bp-next shrink-0 self-center" href={book}>
          去看
        </a>
      ) : null}
    </li>
  );
}

/** 「接单核对」里的一行：一个账户，或它的几个产品里缺得一样的那一组。 */
export interface CheckRow {
  key: string;
  node: AccountNode;
  customer: CustomerNode;
  group?: CheckGroup;
  /** 同一账户的头一行才写客户与账户。 */
  first: boolean;
  level: 0;
}
export function checkRowsOf(accounts: readonly { customer: CustomerNode; node: AccountNode }[]): CheckRow[] {
  return accounts
    .filter(({ node }) => node.state !== 'stopped')
    .flatMap(({ customer, node }) =>
      node.groups.length ? node.groups.map((group, i): CheckRow => ({ key: `check:${node.key}:${i}`, node, customer, group, first: i === 0, level: 0 })) : [{ key: `check:${node.key}:0`, node, customer, first: true, level: 0 as const }],
    );
}

/** 一户一行、一种依据一列：哪一格是红的，就是接单时会卡住的那一样。 */
export function CheckTable({
  rows,
  kinds,
  current,
  selected,
  productName,
  nextOf,
  onPick,
  scroll,
  stageRef,
}: {
  rows: readonly CheckRow[];
  kinds: readonly string[];
  current: string | null;
  /** 右栏里看着的账户。 */
  selected: string | null;
  productName: (id: string) => string;
  nextOf: (row: CheckRow) => NextStep | null;
  onPick: (row: CheckRow) => void;
  scroll: { ref: RefObject<HTMLDivElement | null>; style?: CSSProperties; onScroll?: UIEventHandler };
  stageRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div ref={scroll.ref} style={scroll.style} onScroll={scroll.onScroll} className="cc-check min-h-0 flex-1 overflow-auto">
      <div ref={stageRef} role="grid" aria-label="接单核对" tabIndex={0} aria-activedescendant={current ? 'cc-' + current : undefined} className="outline-none" style={{ '--cc-n': kinds.length } as CSSProperties}>
        <div role="row" className="cc-check-row cc-check-head type-body text-idpxyz-breadcrumb">
          <span role="columnheader" className="cc-check-name">
            客户与账户
          </span>
          {kinds.map((kind) => (
            <span key={kind} role="columnheader" className="truncate" title={basisName(kind)}>
              {basisName(kind)}
            </span>
          ))}
          <span role="columnheader">结果</span>
          <span role="columnheader" aria-label="接着办" />
        </div>
        {rows.map((row) => {
          const { node, customer, group } = row;
          const next = nextOf(row);
          const names = group?.products.map(productName) ?? [];
          const pill = group ? (group.ready ? { label: '依据齐了', tone: 'good' as const } : { label: '依据没齐', tone: 'bad' as const }) : accountPill(node);
          return (
            <div
              key={row.key}
              id={'cc-' + row.key}
              role="row"
              data-first={row.first || undefined}
              data-current={current === row.key || undefined}
              aria-selected={selected === node.key}
              className="cc-check-row cc-check-line type-body"
              onClick={(e) => {
                if (!(e.target instanceof Element && e.target.closest('a,button'))) onPick(row);
              }}
            >
              <span role="rowheader" className="cc-check-name flex min-w-0 items-center gap-2">
                {row.first ? <Logo of={customer.unit ?? { short: customer.short }} /> : <span aria-hidden className="w-6 shrink-0" />}
                <span className="min-w-0">
                  {row.first ? (
                    <span className="block truncate leading-[18px] text-idpxyz-textBright" title={`${customer.name}\n${node.key}`}>
                      {customer.short} <span className="text-idpxyz-breadcrumb">{node.key}</span>
                    </span>
                  ) : null}
                  {names.length ? (
                    <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb" title={names.join('、')}>
                      {names.length > 1 ? `${names[0]} 等 ${names.length} 个产品` : names[0]}
                    </span>
                  ) : null}
                </span>
              </span>
              {kinds.map((kind) => {
                if (!group)
                  return (
                    <span key={kind} role="gridcell" className="text-idpxyz-breadcrumb">
                      —
                    </span>
                  );
                const { state, found } = spotOf(node, group, kind);
                const { text, tone, icon: Icon } = looks[state];
                const one = found.length === 1 ? found[0] : undefined;
                const at = one && basisSeenAt(kind, one.objectId, one.version);
                const said = found.length > 1 ? `${found.length} 份` : one ? one.objectId : text;
                return (
                  <span key={kind} role="gridcell" data-state={state} className={'flex min-w-0 items-center gap-1 ' + (found.length ? 'text-idpxyz-text' : tone)} title={`${basisName(kind)}：${found.length ? found.map((f) => [f.objectId, f.version].filter(Boolean).join(' ')).join('、') : text}`}>
                    {Icon ? <Icon aria-hidden className={'h-3.5 w-3.5 shrink-0 ' + tone} /> : null}
                    {at ? (
                      <a className="truncate hover:text-idpxyz-accent hover:underline" href={at}>
                        {said}
                      </a>
                    ) : (
                      <span className="truncate">{said}</span>
                    )}
                  </span>
                );
              })}
              <span role="gridcell" className="min-w-0" title={group ? undefined : node.why || undefined}>
                <StatusPill label={pill.label} tone={pill.tone} />
              </span>
              <span role="gridcell" className="text-right">
                {next ? (
                  <button type="button" className="bp-next" title={next.title} onClick={next.run}>
                    {next.label}
                  </button>
                ) : null}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
