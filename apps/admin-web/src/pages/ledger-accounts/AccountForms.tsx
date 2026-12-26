import { useState } from 'react';
import { Ban, BookPlus, FilePlus2, LibraryBig, PencilLine, RotateCcw, Shuffle } from 'lucide-react';
import { balanceDirectionLabels, ledgerAccountCategoryLabels, ledgerAccountTemplates, type BalanceDirection, type LedgerAccountCategory, type LedgerAccountTemplate } from '../../vocabulary/ledger-account-templates';
import { chargeCodeWithCode } from '../../vocabulary/status';
import { Choice, FormFrame } from '../network/network-fields';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { Hint, Slot } from '../party/PublicationRun';
import { ledgerSideLabels, templatePlan, toggleTemplateEntry, type MappedChargeCode } from '../settlement/ledger-accounts';
import { ledgerBooksHash } from '../ledger-books/ledger-books-address';
import { first } from '../settlement/registration-reading';
import { PickOne, useTouched } from '../shipment-request/sheet-parts';
import { Line, Note, Results, Sent, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { accountCategories } from './accounts-address';
import { registerJob, renameJob, repickJob, standJob, templateJobs } from './accounts-run';
import { nameIssue, newAccountIssues, nextCode, repickChoices, stopBlocks, usualDirection, type Account, type BooksRead, type NewAccount } from './accounts-words';

// 会计科目页的几张表单：加一个科目、改名、停用与启用、给记在上面的改选、从准则模板采用。`row` 都是打开那一刻的那一行：登的中途册会
// 重读，要停还是要启用、原来叫什么、还有哪几处要挪，都照打开时的，没等到答复再按一次才是接着办同一件事。

const directions = (['DEBIT', 'CREDIT'] as const).map((value) => ({ value, label: `${balanceDirectionLabels[value]}方` }));
const useAccountWrite = (sheet: SheetForm, unsaved: boolean, unit = '个') => useShipmentWrite({ unsaved, unit, domain: 'settlement', onDirty: sheet.onDirty, onDone: sheet.onDone });

// ── 加一个 ──

/** 给了上级的是加明细，没给的是加一级科目。 */
export function AddForm({ parent, rows, booksRead, ...sheet }: SheetForm & { parent?: Account; rows: readonly Account[]; booksRead: BooksRead }) {
  const { draft, touched, put } = useTouched<NewAccount & { move: 'here' | 'later' }>(() => ({ code: parent ? nextCode(parent.code, rows) : '', name: '', category: parent?.category ?? '', direction: parent?.direction ?? '', parent: parent?.code ?? '', move: 'here' }));
  const write = useAccountWrite(sheet, touched.current, '样');
  // 登上的那一个随后就在册上了，没等到答复的也可能已经登上：接着办的时候，不能说它登重了。
  const sent = write.sent(draft.code.trim());
  const issues = newAccountIssues(draft, sent ? [] : rows);
  const shown = write.tried ? issues : {};
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  // 头一个明细一加，凭证就记不到上级了：原来记在上级的要跟着挪。
  const eldest = !!parent && !parent.childCount;
  const stranded = eldest ? parent.chargeCodes : [];
  const moved = stranded.some((each) => write.sent(repickJob(each, draft.code.trim(), '').key));
  const booked = eldest && rows.some(({ code, books }) => code === parent.code && books.length > 0);
  const send = () => {
    const { move, category, direction, ...rest } = draft;
    const wrong = Object.values(issues).some(Boolean);
    const code = draft.code.trim();
    void write.write(wrong, category && direction ? [first(registerJob({ ...rest, category, direction })), ...(move === 'here' ? stranded.map((each) => repickJob(each, code, chargeCodeWithCode(each.chargeCode))) : [])] : []);
  };
  return (
    <FormFrame icon={parent ? BookPlus : FilePlus2} title={parent ? '加明细' : '加一级科目'} intro={parent ? `在 ${parent.code} ${parent.fullName} 下面` : '照财务系统里的登，一字不差凭证才导得进去'} write={write} submit="登记" onSubmit={send} onClose={sheet.onClose}>
      {sent ? (
        <Sent label="编码与名称" value={`${draft.code.trim()} ${draft.name.trim()}`} by={sent} />
      ) : (
        <>
          <Line label="编码" value={draft.code} issue={shown.code} placeholder={parent ? `${parent.code}01` : '如 6001'} hint={parent ? '上级编码后面接 1 到 4 位数字，中间有没有点照财务系统的写法' : '会计准则附录上的 4 位编号'} onChange={(code) => edit({ code })} />
          <Line label="名称" value={draft.name} issue={shown.name} placeholder="和财务系统里的一致" onChange={(name) => edit({ name })} />
          {parent ? null : (
            <PickOne
              label="类别"
              empty="未选"
              options={accountCategories.map((value) => ({ value, label: ledgerAccountCategoryLabels[value] }))}
              value={draft.category}
              issue={shown.category}
              onChange={(value) => edit({ category: value as LedgerAccountCategory, direction: usualDirection(value as LedgerAccountCategory) })}
            />
          )}
          <Slot label="余额方向" must as="div" issue={shown.direction}>
            <Choice<BalanceDirection> label="余额方向" options={directions} value={draft.direction} wrong={!!shown.direction} onChange={(direction) => edit({ direction })} />
            {parent || draft.category !== 'PROFIT_LOSS' ? null : <Hint>收入在贷方，成本和费用在借方</Hint>}
          </Slot>
        </>
      )}
      {stranded.length ? (
        <Slot label={`还记在 ${parent?.code} 上的 ${stranded.length} 处费用代码`} must as="div">
          <Choice label="费用代码怎么办" options={[{ value: 'here', label: '改记到这个明细' }, ...(moved ? [] : [{ value: 'later' as const, label: '以后再改选' }])]} value={draft.move} onChange={(move) => edit({ move })} />
          <Hint>{draft.move === 'here' ? `有了明细，凭证就只记到明细上，不再记 ${parent?.code}` : '改选以前，用到这些费用代码的业务出不了凭证'}</Hint>
        </Slot>
      ) : null}
      {parent && booked ? <Note>{`还有账套选着 ${parent.code}。登上以后到账套设置里改选这个明细，不然用到它的业务出不了凭证。`}</Note> : null}
      {eldest && booksRead === 'missed' ? <Note>{`各家公司的账套没有读到。有账套选着 ${parent.code} 的话，登上以后要到账套设置里改选这个明细，不然用到它的业务出不了凭证。`}</Note> : null}
      <Hint>编码、类别、余额方向和上级登了就不能改，名称以后可以改。</Hint>
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 改名、停用、启用 ──

export function RenameForm({ row, ...sheet }: SheetForm & { row: Account }) {
  const { draft, touched, put } = useTouched(() => ({ name: row.name }));
  const write = useAccountWrite(sheet, touched.current);
  const issue = nameIssue(draft.name) ?? (draft.name.trim() === row.name ? '和现在的名称一样' : undefined);
  return (
    <FormFrame icon={PencilLine} title="改名" intro={`${row.code} ${row.fullName}`} write={write} submit="改名" onSubmit={() => void write.write(!!issue, [renameJob(row, draft.name)])} onClose={sheet.onClose}>
      <Line label="名称" value={draft.name} issue={write.tried ? issue : undefined} hint="记在它上面的费用代码和账套不用动；以后出的凭证写新名称" onChange={(name) => (write.edited(), put({ name }))} />
    </FormFrame>
  );
}

/** `now` 是册上此刻的这一行：还有谁记着它照此刻的说。 */
export function StandForm({ row, now, above, booksRead, onRepick, ...sheet }: SheetForm & { row: Account; now: Account; above?: Account; booksRead: BooksRead; onRepick: () => void }) {
  const stopping = row.active;
  const write = useAccountWrite(sheet, false);
  const blocks = stopping && now.active ? stopBlocks(now) : [];
  const held = !stopping && !!above && !above.active;
  return (
    <FormFrame
      icon={stopping ? Ban : RotateCcw}
      title={stopping ? '停用' : '重新启用'}
      intro={`${row.code} ${row.fullName}`}
      write={{ ...write, doing: stopping ? '正在停用…' : '正在启用…' }}
      submit={blocks.length || held ? null : stopping ? '停用' : '启用'}
      onSubmit={() => void write.write(false, [standJob(row, !stopping)])}
      onClose={sheet.onClose}
    >
      {held ? <Note>{`上级 ${above.code} ${above.name} 停用着，先启用上级。`}</Note> : null}
      {blocks.length ? (
        <Note>
          现在还停不了：
          <ul className="mt-1 space-y-1">
            {blocks.map(({ text, fix }) => (
              <li key={fix}>
                {text}
                {fix === 'repick' ? (
                  <button type="button" className={`${linkClass} ml-2`} onClick={onRepick}>
                    去改选
                  </button>
                ) : fix === 'books' ? (
                  <a className={`${linkClass} ml-2`} href={ledgerBooksHash(new Set(now.books.map(({ entity }) => entity)).size === 1 ? now.books[0].entity : '')}>
                    去账套设置
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        </Note>
      ) : null}
      {blocks.length || held ? null : <p className="type-body text-idpxyz-text">{stopping ? '停用以后，费用代码和账套就选不到它了；出过的凭证不受影响。要用时可以再启用。' : '启用以后，费用代码和账套又可以选它。'}</p>}
      {stopping && booksRead === 'missed' && !blocks.length ? <Hint>各家公司的账套这次没有读到；还有账套选着它的话，会停不下来并说明是哪一家。</Hint> : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 改选 ──

export function RepickForm({ row, now, rows, booksRead, nameOf, ...sheet }: SheetForm & { row: Account; now: Account; rows: readonly Account[]; booksRead: BooksRead; nameOf: (entity: string) => string }) {
  const codes = row.chargeCodes;
  const { draft, touched, put } = useTouched<{ to: Readonly<Record<string, string>> }>(() => ({ to: {} }));
  const write = useAccountWrite(sheet, touched.current, '处');
  const keyOf = ({ chargeCode, side }: MappedChargeCode) => `${side}/${chargeCode}`;
  const set = (next: Record<string, string>) => (write.edited(), put({ to: { ...draft.to, ...next } }));
  const jobs = codes.flatMap((each) => (draft.to[keyOf(each)] ? [repickJob(each, draft.to[keyOf(each)], chargeCodeWithCode(each.chargeCode))] : []));
  const entities = [...new Set(now.books.map(({ entity }) => entity))];
  return (
    <FormFrame icon={Shuffle} title="改选科目" intro={`还记在 ${row.code} ${row.fullName} 上的`} write={write} submit={codes.length ? (jobs.length ? `改选 ${jobs.length} 处` : '改选') : null} onSubmit={() => void write.write(!jobs.length, jobs)} onClose={sheet.onClose}>
      {(['INCOME', 'COST'] as const).map((side) => {
        const mine = codes.filter((each) => each.side === side);
        if (!mine.length) return null;
        const choices = repickChoices(rows, row.code, side);
        return (
          <section key={side} aria-label={ledgerSideLabels[side]} className="space-y-2">
            <h3 className="type-value font-semibold text-idpxyz-textBright">{ledgerSideLabels[side]}</h3>
            {choices.length ? (
              <>
                {mine.length > 1 ? <PickOne label={`${mine.length} 个都改到`} must={false} empty="分别选" options={choices} value={mine.every((each) => draft.to[keyOf(each)] === draft.to[keyOf(mine[0])]) ? (draft.to[keyOf(mine[0])] ?? '') : ''} onChange={(to) => set(Object.fromEntries(mine.map((each) => [keyOf(each), to])))} /> : null}
                <ul className="space-y-2">
                  {mine.map((each) => (
                    <li key={keyOf(each)} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] items-center gap-2 type-body text-idpxyz-text">
                      <span className="break-words">{chargeCodeWithCode(each.chargeCode)}</span>
                      <select aria-label={`${each.chargeCode} 改到`} className={inputClass} value={draft.to[keyOf(each)] ?? ''} onChange={(event) => set({ [keyOf(each)]: event.target.value })}>
                        <option value="">先不改</option>
                        {choices.map(({ value, label }) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <Note>{`册上没有别的能作${ledgerSideLabels[side]}的末级科目，先加一个。`}</Note>
            )}
          </section>
        );
      })}
      {write.tried && !jobs.length && codes.length ? <Note>至少给一个选上新的科目。</Note> : null}
      {entities.length ? (
        <Note>
          选着它的账套要到账套设置里改：
          {entities.map((entity) => (
            <a key={entity} className={`${linkClass} ml-2`} href={ledgerBooksHash(entity)}>
              {nameOf(entity)}
            </a>
          ))}
        </Note>
      ) : null}
      {booksRead === 'missed' ? <Hint>{`各家公司的账套没有读到，有没有账套选着 ${row.code} 还不知道。`}</Hint> : null}
      {codes.length ? <Hint>改了以后，还没出的和以后的凭证照新的科目记；出过的不动。</Hint> : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 从准则模板采用 ──

export function TemplateForm({ rows, ...sheet }: SheetForm & { rows: readonly Account[] }) {
  const [id, setId] = useState<LedgerAccountTemplate['id'] | ''>('');
  const { draft, touched, put } = useTouched<{ ticked: ReadonlySet<string> }>(() => ({ ticked: new Set() }));
  const write = useAccountWrite(sheet, touched.current);
  const template = ledgerAccountTemplates.find((each) => each.id === id);
  const plan = template ? templatePlan(template, rows) : [];
  const landed = new Set(write.results.filter(({ done }) => done).map(({ key }) => key));
  const refused = new Map(write.results.flatMap(({ key, done, text }) => (done ? [] : [[key, text] as const])));
  // 登上的随后就在册上了：没办完再按时，它们还算在这一次里，不重复送。
  const chosen = plan.filter(({ entry, state }) => draft.ticked.has(entry.code) && (state === 'new' || landed.has(entry.code))).map(({ entry }) => entry);
  const fresh = plan.filter(({ state }) => state === 'new');
  const choose = (next: LedgerAccountTemplate['id']) => {
    const picked = ledgerAccountTemplates.find((each) => each.id === next);
    write.edited();
    setId(next);
    put({ ticked: new Set(picked ? templatePlan(picked, rows).flatMap(({ entry, state }) => (state === 'new' ? [entry.code] : [])) : []) });
  };
  const nothing = !!template && !fresh.length && !landed.size;
  return (
    <FormFrame icon={LibraryBig} title="从准则模板采用" intro="册上没有的已经勾好，用不到的去掉；登上以后照财务系统改名称、加明细" write={write} submit={nothing ? null : chosen.length ? `登记 ${chosen.length} 个` : '登记'} onSubmit={() => void write.write(!chosen.length, templateJobs(chosen))} onClose={sheet.onClose}>
      <Slot label="公司执行哪一套会计准则" must as="div" issue={write.tried && !template ? '选一套' : undefined}>
        <Choice label="会计准则" options={ledgerAccountTemplates.map(({ id: value, label }) => ({ value, label }))} value={id} wrong={write.tried && !template} onChange={choose} />
        {template ? <Hint>{template.appliesTo}</Hint> : null}
      </Slot>
      {nothing ? <Note good>这一套里的科目册上都有了。</Note> : null}
      {write.tried && template && !chosen.length && !nothing ? <Note>至少勾一个。</Note> : null}
      {plan.length ? (
        <ul aria-label="模板里的科目" className="divide-y divide-idpxyz-border type-body">
          {plan.map(({ entry, state, differences }) => {
            const done = landed.has(entry.code);
            const kept = state !== 'new' && !done;
            return (
              <li key={entry.code} style={{ paddingLeft: entry.parent ? 22 : 0 }}>
                <label className="flex items-start gap-2 py-1.5">
                  <input type="checkbox" className="mt-1" disabled={kept || done} checked={kept || draft.ticked.has(entry.code)} onChange={() => (write.edited(), put({ ticked: toggleTemplateEntry(plan, draft.ticked, entry.code) }))} />
                  <span className="min-w-0 flex-1">
                    <span className={kept ? 'text-idpxyz-breadcrumb' : 'text-idpxyz-textBright'}>
                      <span className="mr-2 font-mono tabular-nums">{entry.code}</span>
                      {entry.name}
                    </span>
                    {entry.note || differences.length ? <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{differences.length ? `册上已有，${differences.join('，')}；照册上的，不动` : entry.note}</span> : null}
                    {refused.has(entry.code) ? <span className="block text-idpxyz-danger">{refused.get(entry.code)}</span> : null}
                  </span>
                  <span className="shrink-0 text-idpxyz-breadcrumb">{done ? '登上了' : kept && !differences.length ? '已有' : `${ledgerAccountCategoryLabels[entry.category]} · ${balanceDirectionLabels[entry.direction]}`}</span>
                </label>
              </li>
            );
          })}
        </ul>
      ) : null}
      {template && !nothing ? <Hint>编码、类别和余额方向登了就不能改，名称以后可以改。</Hint> : null}
    </FormFrame>
  );
}
