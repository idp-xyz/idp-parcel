import { useId, useLayoutEffect, useRef, type CSSProperties, type ReactNode, type RefObject, type UIEventHandler } from 'react';
import { Copy, Mail, MessageCircle, Phone, UserPlus } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { CopyText, Logo, outline, useCopy } from './party-workspace-parts';
import { foundPeople, peopleFor, purposeName, purposes, roleName, rolesOf, type Book, type Person, type Purpose, type Unit } from './party-network';

export interface ContactsProps {
  book: Book;
  units: readonly Unit[];
  phrase: string;
  purpose: Purpose | '';
  current: string | null;
  selected: string | null;
  mayWrite: boolean;
  scroll: { ref: RefObject<HTMLDivElement | null>; style?: CSSProperties; onScroll?: UIEventHandler };
  stageRef: RefObject<HTMLDivElement | null>;
  onPurpose: (next: Purpose | '') => void;
  onPick: (unit: Unit, cell: string, person?: Person) => void;
  onAdd: (unit: Unit, purpose: Purpose) => void;
}
/** 光标能停的格子：看全部职能时一家一行、一种职能一格；只看一种时一人一行，没有人的那家也留一行好补。 */
export function contactCells(units: readonly Unit[], purpose: Purpose | ''): string[][] {
  if (!purpose) return units.map((u) => purposes.map((p) => u.id + '|' + p));
  return units.flatMap((u) => (peopleFor(u, purpose).length ? peopleFor(u, purpose).map((p) => [u.id + '|' + purpose + '|' + p.index]) : [[u.id + '|' + purpose]]));
}
export function personAt(book: Book, cell: string): { unit?: Unit; person?: Person; purpose?: Purpose } {
  const [unitId, purpose, index] = cell.split('|');
  const unit = book.byId.get(unitId);
  const own = unit && purpose ? peopleFor(unit, purpose) : [];
  return { unit, purpose: purpose as Purpose, person: own.find((p) => String(p.index) === index) ?? own[0] };
}

/** 职能一排：选一种就只看这一种，电话、邮箱、社交账号各占一列；右端把列出来的邮箱一次全复制走。 */
export function ContactsKey({ units, purpose, onPurpose, phrase, book }: Pick<ContactsProps, 'units' | 'purpose' | 'onPurpose' | 'phrase' | 'book'>) {
  const copy = useCopy();
  const listed = units.flatMap((u) => {
    const found = foundPeople(book, u, phrase);
    return (purpose ? peopleFor(u, purpose) : [...u.people]).filter((p) => !found.size || found.has(p.key));
  });
  const mails = [...new Set(listed.map((p) => p.record.email).filter((m): m is string => !!m))];
  return (
    <div className="sw-levels">
      <span className="mr-1 text-idpxyz-breadcrumb">找谁</span>
      <div role="group" aria-label="职能" className="bp-seg">
        {(['', ...purposes] as const).map((p) => (
          <button key={p} type="button" aria-pressed={purpose === p} onClick={() => onPurpose(p)}>
            {p ? purposeName(p) : '全部职能'}
          </button>
        ))}
      </div>
      <span className="ml-auto flex items-center gap-2">
        <span className="text-idpxyz-breadcrumb">
          {units.length} 家单位，{listed.length} 位联系人
        </span>
        <Button size="sm" variant="ghost" className={outline} disabled={!mails.length} title="用分号隔开，直接贴进邮件的收件人" onClick={() => copy(` ${mails.length} 个邮箱`, mails.join('; '), mails.length > 2 ? mails.slice(0, 2).join('; ') + ' 等' : undefined)}>
          <Copy aria-hidden className="h-3.5 w-3.5" />
          复制这 {mails.length} 个邮箱
        </Button>
      </span>
    </div>
  );
}

export function ContactsView({ book, units, phrase, purpose, current, selected, mayWrite, scroll, stageRef, onPurpose, onPick, onAdd }: ContactsProps) {
  const id = useId();
  const copy = useCopy();
  const shown = useRef(current);
  useLayoutEffect(() => {
    if (shown.current === current) return;
    shown.current = current;
    if (current) document.getElementById(id + current)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current, id]);
  const head = (u: Unit) => (
    <div role="rowheader" className="bp-who" data-selected={selected === 'unit:' + u.id || undefined} title={u.name} onClick={() => onPick(u, u.id + '|')}>
      <Logo of={u} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium leading-[18px] text-idpxyz-textBright">{u.short}</span>
        <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{u.status === 'DEACTIVATED' ? '已停用' : rolesOf(book, u.id).map(roleName).join('、') || '没有在用的合作'}</span>
      </span>
    </div>
  );
  const missing = (u: Unit, p: Purpose, wide = false) =>
    mayWrite && u.status !== 'DEACTIVATED' && !u.nameless ? (
      <button type="button" tabIndex={-1} className={'bp-add' + (wide ? ' bp-add-wide' : '')} onClick={() => onAdd(u, p)}>
        <UserPlus aria-hidden className="h-3.5 w-3.5" />
        补{purposeName(p)}联系人
      </button>
    ) : (
      <span className={'type-body text-idpxyz-breadcrumb' + (wide ? ' bp-add-wide self-center' : '')}>—</span>
    );
  const cell = (u: Unit, p: Purpose, found: ReadonlySet<string>) => {
    const own = peopleFor(u, p);
    // 检索到的那一位不是主要联系人时，格子里显示他。
    const one = own.find((x) => found.has(x.key)) ?? own[0];
    const key = u.id + '|' + p;
    const who = one ? `${u.short} ${one.record.name}的` : '';
    const quick = (what: string, value: string | undefined, Icon: typeof Mail): ReactNode =>
      value ? (
        <button
          key={what + value}
          type="button"
          tabIndex={-1}
          className="bp-quick"
          aria-label={'复制' + who + what}
          title={'复制' + what + '：' + value}
          onClick={(e) => {
            e.stopPropagation();
            copy(who + what, value);
          }}
        >
          <Icon aria-hidden className="h-3.5 w-3.5" />
        </button>
      ) : null;
    return (
      <div key={p} role="gridcell" id={id + key} className="bp-contact" data-cell={key} data-current={current === key || undefined} data-dim={(found.size > 0 && !(one && found.has(one.key))) || undefined} onClick={() => one && onPick(u, key, one)}>
        {one ? (
          <>
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1 leading-[18px]">
                <span className="truncate text-idpxyz-textBright" title={[one.record.name, one.record.department, one.record.position].filter(Boolean).join('\n')}>
                  {one.record.name}
                </span>
                {own.length > 1 ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    className="shrink-0 type-caption text-idpxyz-accent hover:underline"
                    title={own.slice(1).map((x) => x.record.name).join('、')}
                    onClick={(e) => {
                      e.stopPropagation();
                      onPurpose(p);
                    }}
                  >
                    另 {own.length - 1} 位
                  </button>
                ) : null}
              </span>
              <CopyText what={who + '电话'} value={one.record.phone} className="font-mono type-caption leading-4" />
            </span>
            <span className="bp-quicks">
              {quick('邮箱', one.record.email, Mail)}
              {(one.record.socialAccounts ?? []).map((s) => quick(s.platform || '社交账号', s.account, MessageCircle))}
            </span>
          </>
        ) : (
          missing(u, p)
        )}
      </div>
    );
  };
  return (
    <div ref={scroll.ref} style={scroll.style} onScroll={scroll.onScroll} className="sw-scroll bp-book" data-pane="list">
      <div ref={stageRef} role="grid" aria-label="通讯录" tabIndex={0} aria-activedescendant={current ? id + current : undefined} className="bp-grid" data-focus={purpose || undefined}>
        <div role="row" className="bp-line bp-line-head">
          <div role="columnheader">单位</div>
          {purpose ? (
            <>
              <div role="columnheader">{purposeName(purpose)}</div>
              <div role="columnheader" className="flex items-center gap-1.5">
                <Phone aria-hidden className="h-3 w-3" />
                电话
              </div>
              <div role="columnheader" className="flex items-center gap-1.5">
                <Mail aria-hidden className="h-3 w-3" />
                邮箱
              </div>
              <div role="columnheader" className="flex items-center gap-1.5">
                <MessageCircle aria-hidden className="h-3 w-3" />
                社交账号
              </div>
            </>
          ) : (
            purposes.map((p) => (
              <div key={p} role="columnheader">
                <button type="button" className="hover:text-idpxyz-accent" title={`只看${purposeName(p)}，邮箱和社交账号也列出来`} onClick={() => onPurpose(p)}>
                  {purposeName(p)}
                </button>
              </div>
            ))
          )}
        </div>
        {units.map((u) => {
          const found = foundPeople(book, u, phrase);
          if (!purpose)
            return (
              <div key={u.id} role="row" className="bp-line">
                {head(u)}
                {purposes.map((p) => cell(u, p, found))}
              </div>
            );
          const own = peopleFor(u, purpose);
          const wanted = own.filter((p) => !found.size || found.has(p.key));
          if (!own.length)
            return (
              <div key={u.id} role="row" className="bp-line" id={id + u.id + '|' + purpose} data-current={current === u.id + '|' + purpose || undefined}>
                {head(u)}
                {missing(u, purpose, true)}
              </div>
            );
          return (wanted.length ? wanted : own).map((p, i) => {
            const c = p.record;
            const key = u.id + '|' + purpose + '|' + p.index;
            const copyable = (what: string, value?: string) => <CopyText key={what + value} what={`${u.short} ${c.name}的${what}`} value={value} className="font-mono type-body" />;
            return (
              <div key={key} role="row" className="bp-line">
                {i ? <div role="rowheader" aria-label={u.short} className="bp-who bp-who-same" onClick={() => onPick(u, key, p)} /> : head(u)}
                <div role="gridcell" id={id + key} className="bp-contact" data-cell={key} data-current={current === key || undefined} onClick={() => onPick(u, key, p)}>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 leading-[18px]">
                      <span className="truncate text-idpxyz-textBright">{c.name}</span>
                      {own.length > 1 && c.primaryFor?.includes(purpose) ? <span className="shrink-0 rounded bg-idpxyz-hover px-1 type-caption text-idpxyz-text">主要</span> : null}
                    </span>
                    <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{[c.department, c.position].filter(Boolean).join(' · ')}</span>
                  </span>
                </div>
                <div role="gridcell" className="bp-contact">
                  {copyable('电话', c.phone)}
                </div>
                <div role="gridcell" className="bp-contact">
                  {copyable('邮箱', c.email)}
                </div>
                <div role="gridcell" className="bp-contact">
                  <span className="min-w-0">
                    {(c.socialAccounts?.length ? c.socialAccounts : [undefined]).map((s, n) => (
                      <span key={n} className="flex min-w-0 items-baseline gap-1.5">
                        {s ? <span className="shrink-0 type-caption text-idpxyz-breadcrumb">{s.platform}</span> : null}
                        {copyable(s?.platform || '社交账号', s?.account)}
                      </span>
                    ))}
                  </span>
                </div>
              </div>
            );
          });
        })}
      </div>
    </div>
  );
}
