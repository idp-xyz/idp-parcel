import type { ReactNode } from 'react';
import { BookCopy, BookOpenCheck, CalendarRange, Coins, PencilLine, Plus } from 'lucide-react';
import { voucherLayoutTemplates } from '../../vocabulary/voucher-layouts';
import { FormFrame, useZoneOptions } from '../network/network-fields';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { Hint, Slot, Wrong } from '../party/PublicationRun';
import type { ReferenceSeriesCoverageRecord } from '../pricing/api';
import { everySeriesCoverage } from '../pricing/series-register';
import { listCurrencyEnablements } from '../reference-data/api';
import { enableCurrenciesHint, enabledCodesOf, enabledCurrencyOptions } from '../reference-data/enabled-codes';
import type { LedgerAccountRow } from '../settlement/ledger-accounts';
import type { SettlementParameterRow } from '../settlement/parameters';
import type { LedgerBookDocument, PostingRole } from '../settlement/voucher-api';
import { ReadAgain, useOnce } from '../shipment-request/label-fields';
import { card, Known, PickOne, useTouched } from '../shipment-request/sheet-parts';
import type { Settled } from '../shipment-request/shipment-draft';
import { Line, Note, Pick, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import {
  accountsChange,
  accountsDraft,
  accountsWrong,
  basicsChange,
  basicsDraft,
  basicsIssues,
  chosenKinds,
  copiedBook,
  costIssue,
  documentOf,
  extraIssue,
  kindsChange,
  kindsDraft,
  kindsWrong,
  layoutDocument,
  monthIssue,
  rateIssue,
  ratesFromOperating,
  toggledKind,
  type AccountsDraft,
  type BasicsDraft,
  type CopiedBook,
  type ExtraDraft,
  type KindsDraft,
  type RateDraft,
} from './ledger-books-draft';
import { bookJob, bookKey, loadSources, loadSystems } from './ledger-books-run';
import { accountText, accountTrouble, feeItemCostChoices, fixText, gapNotes, lackText, missingRoles, postingAccountChoices, postingRoleLabel, postingRoles, rolesFor, voucherKinds, type Company, type PostingRoleSpec } from './ledger-books-words';

// 账套设置页的几张表单：第一次设、改记账口径、改出哪几种凭证、选科目、选外币汇率。`row` 是打开那一刻的那一家：登的中途册会重读，
// 改的是哪一版照打开时的，别人在这以后改过的服务端不收。

export interface BookForm extends SheetForm {
  row: Company;
  /** 选着的科目有用不了的时候，别的几样也存不上：先去改选。 */
  onRepick: () => void;
}
export const useBookWrite = ({ onDirty, onDone }: SheetForm, unsaved: boolean) => {
  const write = useShipmentWrite({ unsaved, domain: 'settlement', onDirty, onDone });
  // 登上了的随后就关上；还留在这里的是没等到答复的那一次。
  return { ...write, lost: write.sent(bookKey) };
};
/** 没等到答复的那一次可能已经登上了：接着办只能照原样再送，先不给改。 */
export const Held = ({ lost, children }: { lost: Settled | undefined; children: ReactNode }) => (
  <>
    {lost ? <Note>刚才送出去的说不准登没登上，先照原样再按一次；登上以后要改，再打开来改。</Note> : null}
    <fieldset disabled={!!lost} className="m-0 min-w-0 space-y-5 border-0 p-0">
      {children}
    </fieldset>
  </>
);
export const Blocked = ({ row, onRepick }: Pick<BookForm, 'row' | 'onRepick'>) =>
  row.bad.length ? (
    <Note>
      {`${fixText({ missing: [], bad: row.bad })}。先把它们改选掉，不然别的改动也存不上。`}
      <button type="button" className={`${linkClass} ml-2`} onClick={onRepick}>
        去选科目
      </button>
    </Note>
  ) : null;
const Drop = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button type="button" className={linkClass} aria-label={label} onClick={onClick}>
    去掉
  </button>
);
const More = ({ name, children, onClick }: { /** 一屏上有几个同名的，念出来要分得开。 */ name?: string; children: ReactNode; onClick: () => void }) => (
  <button type="button" aria-label={name} className={`${linkClass} inline-flex items-center gap-1`} onClick={onClick}>
    <Plus aria-hidden className="h-3.5 w-3.5" />
    {children}
  </button>
);

// ── 记账口径 ──

export function useCurrencies() {
  const read = useOnce(listCurrencyEnablements);
  return { options: read.body ? enabledCurrencyOptions(enabledCodesOf(read.body.enablements)) : [], missed: read.failed, retry: read.retry, none: !!read.body && !enabledCodesOf(read.body.enablements).length };
}
type Currencies = ReturnType<typeof useCurrencies>;

function BasicsFields({ draft, issues, currencies, fixed, onChange }: { draft: BasicsDraft; issues: ReturnType<typeof basicsIssues>; currencies: Currencies; /** 出过凭证的，本位币不能再换。 */ fixed: boolean; onChange: (next: Partial<BasicsDraft>) => void }) {
  const zones = useZoneOptions();
  const systems = useOnce(loadSystems);
  const system = draft.externalSystem.trim();
  return (
    <>
      {currencies.missed ? <ReadAgain what="启用着的币种" retry={currencies.retry} /> : null}
      {fixed ? (
        <Slot label="记账本位币" as="div">
          <span className="block type-body text-idpxyz-textBright">{currencies.options.find(({ value }) => value === draft.bookCurrency)?.label ?? draft.bookCurrency}</span>
          <Hint>已经用它出过凭证，不能再换</Hint>
        </Slot>
      ) : (
        <PickOne label="记账本位币" empty="选一种币" options={currencies.options} value={draft.bookCurrency} issue={issues.bookCurrency} hint={currencies.none ? `本公司还没有启用币种，${enableCurrenciesHint}` : '出过凭证以后不能再换'} onChange={(bookCurrency) => onChange({ bookCurrency })} />
      )}
      <PickOne label="时区" empty="选一个时区" options={zones} value={draft.timezone} issue={issues.timezone} hint="应付审核、收付款按它定落在哪一天、哪个月" onChange={(timezone) => onChange({ timezone })} />
      <Line label="凭证字" value={draft.voucherWord} issue={issues.voucherWord} placeholder="如 记" hint="照财务系统里已经有的那个写" onChange={(voucherWord) => onChange({ voucherWord })} />
      <Known label="往来单位用哪个系统的编码" must={false} value={draft.externalSystem} known={systems.body ?? []} issue={issues.externalSystem} placeholder="如 U8" hint="照往来单位外部编码上写的系统填；空着，导入文件里就写这里的编号" onChange={(externalSystem) => onChange({ externalSystem })} />
      {system && !issues.externalSystem && systems.body && !systems.body.includes(system) ? <Note>{`还没有哪家往来单位登过「${system}」的编码。没登的单位，它的凭证出不来，要先在往来单位的外部编码上登。`}</Note> : null}
    </>
  );
}
export function BasicsForm({ row, onRepick, vouched, ...sheet }: BookForm & { vouched: boolean }) {
  const { draft, touched, put } = useTouched(() => basicsDraft(row.book));
  const write = useBookWrite(sheet, touched.current);
  const currencies = useCurrencies();
  const issues = basicsIssues(draft, row.book?.rates);
  if (!row.book) return null;
  const book = documentOf(row.book);
  return (
    <FormFrame icon={PencilLine} title="改记账口径" intro={row.name} write={write} submit={row.bad.length ? null : '改好了'} onSubmit={() => void write.write(Object.keys(issues).length > 0, [bookJob(row.id, row.book, { ...book, ...basicsChange(draft) }, '记账口径改好了')])} onClose={sheet.onClose}>
      <Blocked row={row} onRepick={onRepick} />
      <Held lost={write.lost}>
        <BasicsFields draft={draft} issues={write.tried ? issues : {}} currencies={currencies} fixed={vouched} onChange={(next) => (write.edited(), put(next))} />
        {book.rates.length && draft.bookCurrency && draft.bookCurrency !== book.bookCurrency ? <Note>{`外币汇率现在选的都是折成 ${book.bookCurrency} 的，换了本位币要去重新选。`}</Note> : null}
      </Held>
    </FormFrame>
  );
}

// ── 出哪几种凭证 ──

function KindsFields({ draft, tried, onChange }: { draft: KindsDraft; tried: boolean; onChange: (draft: KindsDraft) => void }) {
  const none = tried && !chosenKinds(draft).length;
  return (
    <Slot label="由这里出哪几种凭证" must as="div" issue={none ? '至少选一种' : undefined}>
      <span role="group" aria-label="由这里出哪几种凭证" className="block space-y-1.5" data-wrong={none ? '' : undefined}>
        {voucherKinds.map(({ kind, label, note }) => {
          const from = draft[kind];
          const issue = tried && from !== undefined ? monthIssue(from) : undefined;
          return (
            <span key={kind} className={`block rounded-lg border px-3 py-2 type-body ${from === undefined ? 'border-idpxyz-border' : 'border-[color:var(--ds-status-info-border)] bg-[color:var(--ds-status-info-bg-subtle)]'}`}>
              <label className="flex cursor-pointer items-start gap-2">
                <input type="checkbox" className="mt-1" checked={from !== undefined} onChange={() => onChange(toggledKind(draft, kind))} />
                <span className="min-w-0">
                  <span className="block text-idpxyz-text">{label}</span>
                  <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{note}</span>
                </span>
              </label>
              {from === undefined ? null : (
                <span className="mt-1.5 block pl-6">
                  <span className="flex items-center gap-2 text-idpxyz-text">
                    从
                    <input type="month" className={`${inputClass} !w-auto`} aria-label={`${label}从哪个月起`} data-wrong={issue ? '' : undefined} value={from} onChange={(event) => onChange({ ...draft, [kind]: event.target.value })} />
                    起
                  </span>
                  {issue ? <Wrong>{issue}</Wrong> : null}
                </span>
              )}
            </span>
          );
        })}
      </span>
      <Hint>没选的照旧在财务系统里记。起始月以前的不出，免得和已经记过的重复</Hint>
    </Slot>
  );
}
export function KindsForm({ row, onRepick, ...sheet }: BookForm) {
  const { draft, touched, put } = useTouched(() => ({ kinds: kindsDraft(row.book) }));
  const write = useBookWrite(sheet, touched.current);
  if (!row.book) return null;
  const book = documentOf(row.book);
  const before = kindsDraft(book);
  const labels = (keep: (kind: keyof KindsDraft) => boolean) => voucherKinds.filter(({ kind }) => keep(kind)).map(({ label }) => label).join('、');
  const dropped = labels((kind) => before[kind] !== undefined && draft.kinds[kind] === undefined);
  const earlier = labels((kind) => !!before[kind] && !monthIssue(draft.kinds[kind] ?? '') && draft.kinds[kind]! < before[kind]!);
  const later = labels((kind) => !!before[kind] && !monthIssue(draft.kinds[kind] ?? '') && draft.kinds[kind]! > before[kind]!);
  const lacks = missingRoles({ ...book, ...kindsChange(draft.kinds) });
  return (
    <FormFrame icon={CalendarRange} title="改出哪几种凭证" intro={row.name} write={write} submit={row.bad.length ? null : '改好了'} onSubmit={() => void write.write(kindsWrong(draft.kinds), [bookJob(row.id, row.book, { ...book, ...kindsChange(draft.kinds) }, '出哪几种凭证改好了')])} onClose={sheet.onClose}>
      <Blocked row={row} onRepick={onRepick} />
      <Held lost={write.lost}>
        <KindsFields draft={draft.kinds} tried={write.tried} onChange={(kinds) => (write.edited(), put({ kinds }))} />
        {dropped ? <Note>{`${dropped}以后不由这里出，要在财务系统里记；已经出的不变。`}</Note> : null}
        {earlier ? <Note>{`${earlier}往前挪了：多出来的那几个月，财务系统里已经记过的话会重复。`}</Note> : null}
        {later ? <Note>{`${later}往后挪了：中间那几个月还没出的，以后不由这里出。`}</Note> : null}
        {lacks.length ? <Note>{`${lackText(lacks)}。存好以后去选，不然用到它们的凭证出不来。`}</Note> : null}
      </Held>
    </FormFrame>
  );
}

// ── 科目 ──

const NoAccount = ({ label }: { label: string }) => (
  <Note>
    {`册上没有能作${label}的末级科目，先到`}
    <a className={`${linkClass} mx-1`} href="#/ledger-accounts">
      会计科目
    </a>
    里登。
  </Note>
);
const notApart = 'NOT_APART';
function RolePick({ spec: { role, label, hint, unset }, accounts, value, now, ask, issue, onChange }: { spec: PostingRoleSpec; accounts: readonly LedgerAccountRow[]; value: string; /** 写在格子下面的话，不写就照用途本来的那句。 */ now?: string; /** 空着不算数，「不单设」也要人选了才算。 */ ask?: boolean; issue?: string; onChange: (account: string) => void }) {
  const options = postingAccountChoices(accounts, role);
  if (ask) return <PickOne label={label} empty="改选一个" options={[...(unset ? [{ value: notApart, label: unset }] : []), ...options]} value="" issue={issue} hint={now ?? hint} onChange={(account) => account && onChange(account === notApart ? '' : account)} />;
  return options.length ? <PickOne label={label} must={false} empty={unset ?? '没选'} options={options} value={value} hint={now ?? hint} onChange={onChange} /> : <NoAccount label={label} />;
}

export function AccountsForm({ row, accounts, feeItems, ...sheet }: BookForm & { accounts: readonly LedgerAccountRow[]; feeItems: readonly { value: string; label: string }[] }) {
  const { draft, touched, put } = useTouched<AccountsDraft>(() => accountsDraft(row.book, accounts));
  const write = useBookWrite(sheet, touched.current);
  const currencies = useCurrencies();
  const sources = useOnce(loadSources);
  if (!row.book) return null;
  const book = documentOf(row.book);
  const chosen = book.kinds.map(({ kind }) => kind);
  const used = rolesFor(chosen).map(({ role }) => role);
  const held = postingRoles.filter(({ role }) => used.includes(role) || book.postings.some((posting) => posting.role === role));
  const edit = (next: Partial<AccountsDraft>) => (write.edited(), put(next));
  const setExtras = (role: PostingRole, rows: ExtraDraft[]) => edit({ extras: { ...draft.extras, [role]: rows } });
  const troubled = (role: PostingRole) => {
    const on = book.postings.find((posting) => posting.role === role && !posting.currency && !posting.fundsSource);
    const why = on && !draft.base[role] ? accountTrouble(accounts, on.account) : undefined;
    return on && why ? `现在是 ${accountText(accounts, on.account)}，${why}` : undefined;
  };
  const after = { ...book, ...accountsChange(draft) };
  const lacks = missingRoles(after);
  const asks = draft.asks.map(postingRoleLabel);
  const costs = feeItemCostChoices(accounts);
  return (
    <FormFrame icon={BookOpenCheck} title="选科目" intro={row.name} write={write} submit="选好了" onSubmit={() => void write.write(accountsWrong(draft), [bookJob(row.id, row.book, { ...book, ...accountsChange(draft) }, '科目选好了')])} onClose={sheet.onClose}>
      <Held lost={write.lost}>
        {held.map((spec) => {
          const { role, label } = spec;
          const extras = draft.extras[role] ?? [];
          const bank = role === 'BANK';
          return (
            <div key={role} role="group" aria-label={label} className="space-y-2">
              <RolePick spec={spec} accounts={accounts} value={draft.base[role] ?? ''} now={troubled(role)} ask={draft.asks.includes(role)} issue={write.tried && draft.asks.includes(role) ? '原来的科目用不了了，改选一个，或者选不单设' : undefined} onChange={(account) => edit({ base: { ...draft.base, [role]: account }, asks: draft.asks.filter((each) => each !== role) })} />
              {extras.map((extra, index) => {
                const issue = write.tried ? extraIssue(extra, extras) : undefined;
                const change = (next: Partial<ExtraDraft>) => setExtras(role, extras.map((each, at) => (at === index ? { ...each, ...next } : each)));
                return (
                  <div key={index} role="group" aria-label={`${label}另记的第 ${index + 1} 行`} className={card} data-wrong={issue ? '' : undefined}>
                    {bank ? <Known label="哪个账户的" must={false} value={extra.fundsSource} known={sources.body ?? []} placeholder="如 招行基本户" hint="照收付款上写的账户填" onChange={(fundsSource) => change({ fundsSource })} /> : null}
                    <PickOne label={bank ? '哪种币的' : '哪种币另记'} must={!bank} empty={bank ? '不分币种' : '选一种币'} options={currencies.options} value={extra.currency} onChange={(currency) => change({ currency })} />
                    <PickOne label="记哪个科目" empty="选一个科目" options={postingAccountChoices(accounts, role)} value={extra.account} onChange={(account) => change({ account })} />
                    {issue ? <Wrong>{issue}</Wrong> : null}
                    <Drop label={`去掉${label}另记的第 ${index + 1} 行`} onClick={() => setExtras(role, extras.filter((_, at) => at !== index))} />
                  </div>
                );
              })}
              {postingAccountChoices(accounts, role).length ? <More name={`${label}${bank ? '按账户、币种' : '按币种'}分开记`} onClick={() => setExtras(role, [...extras, { currency: '', fundsSource: '', account: '' }])}>{bank ? '按账户、币种分开记' : '按币种分开记'}</More> : null}
            </div>
          );
        })}
        {held.length < postingRoles.length ? <Hint>{`${postingRoles.filter((spec) => !held.includes(spec)).map(({ label }) => label).join('、')}现在用不上，选了由这里出那种凭证以后再选。`}</Hint> : null}
        {chosen.includes('PAYABLE') || draft.costs.length ? (
          <Slot label="人工登记的成本记哪个科目" as="div">
            <span className="block space-y-2">
              {draft.costs.map((cost, index) => {
                const issue = write.tried ? costIssue(cost, draft.costs) : undefined;
                const change = (next: Partial<typeof cost>) => edit({ costs: draft.costs.map((each, at) => (at === index ? { ...each, ...next } : each)) });
                return (
                  <div key={index} role="group" aria-label={`人工成本的第 ${index + 1} 行`} className={card} data-wrong={issue ? '' : undefined}>
                    <PickOne label="哪项费用" empty="选一项费用" options={feeItems} value={cost.feeItem} onChange={(feeItem) => change({ feeItem })} />
                    <PickOne label="成本科目" empty="选一个科目" options={costs} value={cost.account} onChange={(account) => change({ account })} />
                    {issue ? <Wrong>{issue}</Wrong> : null}
                    <Drop label={`去掉人工成本的第 ${index + 1} 行`} onClick={() => edit({ costs: draft.costs.filter((_, at) => at !== index) })} />
                  </div>
                );
              })}
              <More onClick={() => edit({ costs: [...draft.costs, { feeItem: '', account: '' }] })}>加一项费用</More>
            </span>
            <Hint>凭供应商单据人工登记的成本没有费用代码，按费用项目记。没有这种成本就不用选</Hint>
          </Slot>
        ) : null}
        {currencies.missed ? <ReadAgain what="启用着的币种" retry={currencies.retry} /> : null}
        {asks.length ? <Note>{`${asks.join('、')}原来的科目用不了了，要改选一个，或者选不单设。`}</Note> : null}
        {lacks.length ? <Note>{`${lackText(lacks)}。可以先存，用到它们的凭证要等选了才出得来。`}</Note> : null}
        {gapNotes(after).map((note) => (
          <Hint key={note}>{`${note}。`}</Hint>
        ))}
      </Held>
    </FormFrame>
  );
}

// ── 外币汇率 ──

export function rateHint(series: ReferenceSeriesCoverageRecord | undefined, currency: string, bookCurrency: string): string | undefined {
  if (!series) return undefined;
  return series.currentPeriod ? `现在 1 ${currency || '外币'} 折 ${series.currentPeriod.value} ${bookCurrency}，对一下方向` : '现在没有管着今天的汇率，要先登一期并复核';
}
/** 编号里带着这种币的排在前面，多半就是它。 */
export const seriesFor = (known: readonly ReferenceSeriesCoverageRecord[], currency: string): { value: string; label: string }[] =>
  [...known].sort((a, b) => Number(!!currency && b.seriesId.includes(currency)) - Number(!!currency && a.seriesId.includes(currency)) || a.seriesId.localeCompare(b.seriesId)).map(({ seriesId }) => ({ value: seriesId, label: seriesId }));
export function RatesForm({ row, onRepick, parameters, ...sheet }: BookForm & { parameters: readonly SettlementParameterRow[] }) {
  const { draft, touched, put } = useTouched(() => ({ rates: (row.book?.rates ?? []).map((rate): RateDraft => ({ ...rate })) }));
  const write = useBookWrite(sheet, touched.current);
  const currencies = useCurrencies();
  const register = useOnce(everySeriesCoverage);
  if (!row.book) return null;
  const book = documentOf(row.book);
  const { rates } = draft;
  const known = (register.body?.series ?? []).filter(({ kind }) => kind === 'EXCHANGE_RATE');
  const edit = (next: RateDraft[]) => (write.edited(), put({ rates: next }));
  const offered = ratesFromOperating(parameters, { bookCurrency: book.bookCurrency, rates });
  return (
    <FormFrame icon={Coins} title="选外币汇率" intro={row.name} write={write} submit={row.bad.length ? null : '选好了'} onSubmit={() => void write.write(rates.some((rate) => rateIssue(rate, rates, book.bookCurrency)), [bookJob(row.id, row.book, { ...book, rates: rates.map((rate) => ({ ...rate })) }, '外币汇率选好了')])} onClose={sheet.onClose}>
      <Blocked row={row} onRepick={onRepick} />
      <Held lost={write.lost}>
        {currencies.missed ? <ReadAgain what="启用着的币种" retry={currencies.retry} /> : null}
        {register.failed ? <ReadAgain what="登过的汇率" retry={register.retry} /> : null}
        {register.body && !known.length ? (
          <Note>
            还没有登过汇率，先到
            <a className={`${linkClass} mx-1`} href="#/reference-series">
              汇率与燃油费率
            </a>
            里登。
          </Note>
        ) : null}
        {rates.length ? null : <Hint>{`还没有外币。有不是 ${book.bookCurrency} 的业务，就把那种币加上。`}</Hint>}
        {rates.map((rate, index) => {
          const issue = write.tried ? rateIssue(rate, rates, book.bookCurrency) : undefined;
          const change = (next: Partial<RateDraft>) => edit(rates.map((each, at) => (at === index ? { ...each, ...next } : each)));
          return (
            <div key={index} role="group" aria-label={`外币的第 ${index + 1} 行`} className={card} data-wrong={issue ? '' : undefined}>
              <PickOne label="外币" empty="选一种外币" options={currencies.options.filter(({ value }) => value !== book.bookCurrency)} value={rate.currency} onChange={(currency) => change({ currency })} />
              <PickOne label="用哪条汇率" empty="选一条汇率" options={seriesFor(known, rate.currency)} value={rate.series} hint={rateHint(known.find(({ seriesId }) => seriesId === rate.series), rate.currency, book.bookCurrency)} onChange={(series) => change({ series })} />
              {issue ? <Wrong>{issue}</Wrong> : null}
              <Drop label={`去掉外币的第 ${index + 1} 行`} onClick={() => edit(rates.filter((_, at) => at !== index))} />
            </div>
          );
        })}
        <span className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <More onClick={() => edit([...rates, { currency: '', series: '' }])}>加一种外币</More>
          {offered.length ? <More onClick={() => edit([...rates, ...offered])}>{`照经营核算用的加上 ${offered.map(({ currency }) => currency).join('、')}`}</More> : null}
        </span>
        <Hint>折成本位币时，用管着当月 1 日的那一期汇率。</Hint>
      </Held>
    </FormFrame>
  );
}

// ── 第一次设 ──

interface SetupDraft {
  /** 照哪家抄的。 */
  from: string;
  basics: BasicsDraft;
  kinds: KindsDraft;
  base: AccountsDraft['base'];
  template: string;
  copied: CopiedBook | null;
}
/** 会计科目没读到的（`accounts` 是 null），科目以后再选。 */
export function SetupForm({ row, others, accounts, ...sheet }: BookForm & { /** 设好了的别家，能照着抄。 */ others: readonly Company[]; accounts: readonly LedgerAccountRow[] | null }) {
  const { draft, touched, put } = useTouched<SetupDraft>(() => ({ from: '', basics: basicsDraft(), kinds: {}, base: {}, template: '', copied: null }));
  const write = useBookWrite(sheet, touched.current);
  const currencies = useCurrencies();
  const { basics, kinds, copied } = draft;
  const issues = basicsIssues(basics);
  // 抄来的科目，这里的几种凭证用不到的也摆出来：登上去的都要看得见。
  const roles = postingRoles.filter((spec) => rolesFor(chosenKinds(kinds)).includes(spec) || !!copied?.accounts.base[spec.role] || !!copied?.accounts.extras[spec.role]?.length);
  const template = voucherLayoutTemplates.find(({ id }) => id === draft.template);
  // 抄来的汇率是折成那一家本位币的，换了币就用不上。
  const rates = copied && basics.bookCurrency === copied.basics.bookCurrency ? copied.rates : [];
  const layouts = copied ? copied.layouts : template ? [template.layout] : [];
  const edit = (next: Partial<SetupDraft>) => (write.edited(), put(next));
  const copyFrom = (from: string) => {
    const book = others.find(({ id }) => id === from)?.book;
    const next = book ? copiedBook(documentOf(book), accounts) : null;
    edit(next ? { from, copied: next, basics: next.basics, kinds: next.kinds, base: next.accounts.base } : { from: '', copied: null });
  };
  const used = new Set<string>(roles.map(({ role }) => role));
  const { postings, feeItemCosts } = accountsChange({ base: draft.base, extras: copied?.accounts.extras ?? {}, costs: copied?.accounts.costs ?? [] });
  const document: LedgerBookDocument = { ...basicsChange(basics), ...kindsChange(kinds), postings: postings.filter(({ role }) => used.has(role)), feeItemCosts, rates, layouts: layouts.map(layoutDocument) };
  const apart = copied ? postingRoles.flatMap(({ role, label }) => (copied.accounts.extras[role] ?? []).map(({ currency, account }) => `${label}的 ${currency} 另记 ${accountText(accounts ?? [], account)}`)) : [];
  const brought = copied ? [...apart, rates.length ? `外币汇率 ${rates.length} 种` : '', copied.accounts.costs.length ? `人工成本的科目 ${copied.accounts.costs.length} 项` : '', `版式${layouts.map(({ name }) => `「${name}」`).join('')}`].filter(Boolean).join('、') : '';
  const lacks = accounts?.length ? missingRoles(document) : [];
  return (
    <FormFrame icon={BookCopy} title="设账套" intro={row.name} write={write} submit="设好了" onSubmit={() => void write.write(Object.keys(issues).length > 0 || kindsWrong(kinds) || !layouts.length, [bookJob(row.id, undefined, document, '账套设好了')])} onClose={sheet.onClose}>
      <Held lost={write.lost}>
        {others.length ? <PickOne label="照哪家的抄" must={false} empty="不抄，从头设" options={others.map(({ id, name }) => ({ value: id, label: name }))} value={draft.from} hint={copied ? `下面几格照它填好了，一并抄来${brought}${!accounts ? '；科目没读到，都没抄' : copied.left ? `；有 ${copied.left} 处按银行户分的、或用不了的科目没抄` : ''}` : '同一套财务系统的几家公司，设好一家，别的照着抄再改'} onChange={copyFrom} /> : null}
        <BasicsFields draft={basics} issues={write.tried ? issues : {}} currencies={currencies} fixed={false} onChange={(next) => edit({ basics: { ...basics, ...next } })} />
        <KindsFields draft={kinds} tried={write.tried} onChange={(next) => edit({ kinds: next })} />
        {!accounts ? (
          <Hint>会计科目这次没有读到，先设别的，科目以后再选。</Hint>
        ) : !accounts.length ? (
          <Note>
            还没有会计科目，往来与银行没有科目可选。先设别的，到
            <a className={`${linkClass} mx-1`} href="#/ledger-accounts">
              会计科目
            </a>
            照财务系统登好再来选。
          </Note>
        ) : (
          roles.map((spec) => <RolePick key={spec.role} spec={spec} accounts={accounts} value={draft.base[spec.role] ?? ''} now={spec.role === 'BANK' ? '几个银行户各记一个明细的，设好以后再按账户加' : undefined} onChange={(account) => edit({ base: { ...draft.base, [spec.role]: account } })} />)
        )}
        {copied ? null : (
          <Pick
            label="导入文件照哪种版式"
            options={voucherLayoutTemplates.map(({ id, label, note }) => ({ value: id, first: label, second: note }))}
            chosen={draft.template ? [draft.template] : []}
            issue={write.tried && !template ? '选一种，设好以后再照财务系统的模板改列' : undefined}
            onChange={([id]) => edit({ template: id })}
          />
        )}
        {copied ? null : <Hint>参考版式按公开资料整理，没有在真的财务系统里导过。设好以后照自己系统的模板改表头和列，先拿一张凭证试导。</Hint>}
        {lacks.length ? <Note>{`${lackText(lacks)}。可以先存，用到它们的凭证要等选了才出得来。`}</Note> : null}
      </Held>
    </FormFrame>
  );
}
