import { Building2, CirclePlay } from 'lucide-react';
import { feeItemsPage } from '../fee-items/fee-items-address';
import { rateHint, seriesFor, useCurrencies } from '../ledger-books/BookForms';
import { FormFrame } from '../network/network-fields';
import { linkClass } from '../party/party-workspace-parts';
import { Hint } from '../party/PublicationRun';
import { everySeriesCoverage } from '../pricing/series-register';
import { ReadAgain, useOnce } from '../shipment-request/label-fields';
import { PickOne, useTouched } from '../shipment-request/sheet-parts';
import { Note, Pick, Results, Sent, type SheetForm } from '../shipment-request/shipment-fields';
import { useParameterWrite } from './form-parts';
import { stallTitle, type Names } from './ParameterTables';
import { basisEntry, conversionEntry, momentEntry, triggerEntry } from './settlement-parameters-draft';
import { entryJob, jobKeys, resumeJob, resumeOnce } from './settlement-parameters-run';
import { stallCause, type Bases, type CompanyRow, type Conversions, type Stall } from './settlement-parameters-words';

// 全公司定一次的几样，和停着的计费一起续办。`row`、`rows` 都是打开那一刻的。

/** 放行一步：没有什么要填的，说清放行以后会怎样。 */
export function AdmitForm({ row, ...sheet }: SheetForm & { row: CompanyRow }) {
  const write = useParameterWrite(sheet, false);
  const kind = row.kind === 'cut' ? 'cut' : 'confirm';
  return (
    <FormFrame icon={CirclePlay} title={`放行「${row.title}」`} intro="全公司定一次" write={write} submit="放行" onSubmit={() => void write.write(false, [entryJob(jobKeys.company(row.key), undefined, momentEntry(kind), '放行了')])} onClose={sheet.onClose}>
      <p className="type-body text-idpxyz-text">{`${row.why}。`}</p>
      <Note>放行了就收不回来。{kind === 'cut' ? '早到了截单日子还没出的，放行以后跟着出。' : ''}</Note>
      <Results results={write.results} />
    </FormFrame>
  );
}

/** 各种情形的成本记哪项：点开的那一种排头一个，别的没定的一起摆出来，可以先不定。 */
export function TriggerForm({ rows, items, ...sheet }: SheetForm & { rows: readonly CompanyRow[]; items: readonly { value: string; label: string }[] }) {
  const { draft, touched, put } = useTouched<{ to: Readonly<Record<string, string>> }>(() => ({ to: {} }));
  const write = useParameterWrite(sheet, touched.current);
  const chosen = rows.filter(({ key }) => draft.to[key]);
  const labelOf = (value: string) => items.find((each) => each.value === value)?.label ?? value;
  return (
    <FormFrame icon={Building2} title="成本记哪项费用" intro={rows[0].why.split('；')[0]} write={write} submit={items.length ? '定好了' : null} onSubmit={() => void write.write(!chosen.length, chosen.map((row) => entryJob(jobKeys.company(row.key), row.title, triggerEntry(row.reason!, draft.to[row.key]), '定好了')))} onClose={sheet.onClose}>
      {items.length ? null : (
        <Note>
          还没有费用项目，先到
          <a className={`${linkClass} mx-1`} href={`#/${feeItemsPage}`}>
            费用项目
          </a>
          里登。
        </Note>
      )}
      {items.length
        ? rows.map((row, at) => {
            const by = write.sent(jobKeys.company(row.key));
            if (by) return <Sent key={row.key} label={row.title} value={labelOf(draft.to[row.key] ?? '')} by={by} />;
            return <PickOne key={row.key} label={row.title} must={rows.length === 1} empty={rows.length === 1 ? '选一项' : '先不定'} options={items} value={draft.to[row.key] ?? ''} issue={write.tried && !chosen.length && !at ? '选一项' : undefined} onChange={(item) => (write.edited(), put({ to: { ...draft.to, [row.key]: item } }))} />;
          })
        : null}
      {items.length ? <Hint>定了就不能改。因为没定停着的成本，定好以后系统接着算。</Hint> : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

const basisChoices: readonly { value: string; first: string; second: string; bases: Bases }[] = [
  { value: 'both', first: '预估和已确认各算一份', second: '早早看得到大概，确认以后再看准数', bases: { estimated: true, confirmed: true } },
  { value: 'confirmed', first: '只按已确认的算', second: '费用和成本都确认了才出数', bases: { estimated: false, confirmed: true } },
  { value: 'estimated', first: '只按预估算', second: '费用和成本一算出来就出数，确认以后不另出一份', bases: { estimated: true, confirmed: false } },
];
export function BasisForm({ row, ...sheet }: SheetForm & { row: CompanyRow }) {
  const { draft, touched, put } = useTouched(() => ({ value: '' }));
  const write = useParameterWrite(sheet, touched.current);
  const chosen = basisChoices.find(({ value }) => value === draft.value);
  const sent = write.sent(jobKeys.company(row.key));
  return (
    <FormFrame icon={Building2} title={row.title} intro="全公司定一次" write={write} submit="定好了" onSubmit={() => void write.write(!chosen, chosen ? [entryJob(jobKeys.company(row.key), undefined, basisEntry(chosen.bases), '定好了')] : [])} onClose={sheet.onClose}>
      {sent && chosen ? <Sent label="毛利按什么算" value={chosen.first} by={sent} /> : <Pick label="毛利按什么算" options={basisChoices} chosen={draft.value ? [draft.value] : []} issue={write.tried && !chosen ? '选一种' : undefined} onChange={([value]) => (write.edited(), put({ value }))} />}
      <Hint>定了就不能改。</Hint>
      <Results results={write.results} />
    </FormFrame>
  );
}

export function ConversionForm({ now, ...sheet }: SheetForm & { now: Conversions }) {
  const { draft, touched, put } = useTouched<{ reporting: string; more: readonly string[]; to: Readonly<Record<string, string>> }>(() => ({ reporting: now.reporting ?? '', more: [], to: {} }));
  const write = useParameterWrite(sheet, touched.current);
  const currencies = useCurrencies();
  const register = useOnce(everySeriesCoverage);
  const known = (register.body?.series ?? []).filter(({ kind }) => kind === 'EXCHANGE_RATE');
  const { reporting, more, to } = draft;
  const foreign = reporting ? [...now.missing, ...more].filter((currency) => currency !== reporting) : [];
  const spare = currencies.options.filter(({ value }) => value !== reporting && !now.series.has(value) && !foreign.includes(value));
  const chosen = foreign.filter((currency) => to[currency]);
  const key = (currency: string) => jobKeys.company(`conversion/${currency}`);
  const sent = foreign.flatMap((currency) => write.sent(key(currency)) ?? [])[0];
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  return (
    <FormFrame icon={Building2} title="外币折本位币" intro="算毛利时，收的付的币种不同，折成一种币" write={write} submit="定好了" onSubmit={() => void write.write(!chosen.length, chosen.map((currency) => entryJob(key(currency), currency, conversionEntry(currency, reporting, to[currency]), '定好了')))} onClose={sheet.onClose}>
      {register.failed ? <ReadAgain what="登过的汇率" retry={register.retry} /> : null}
      {currencies.missed ? <ReadAgain what="启用着的币种" retry={currencies.retry} /> : null}
      {now.reporting ? null : sent ? <Sent label="折成哪种币" value={reporting} by={sent} /> : <PickOne label="折成哪种币" empty="选一种币" options={currencies.options} value={reporting} issue={write.tried && !reporting ? '选一种币' : undefined} hint="全公司只折成一种，定了不能再换；多半和记账的本位币一样" onChange={(next) => edit({ reporting: next, more: [], to: {} })} />}
      {register.body && !known.length ? (
        <Note>
          还没有登过汇率，先到
          <a className={`${linkClass} mx-1`} href="#/reference-series">
            汇率与燃油费率
          </a>
          里登。
        </Note>
      ) : null}
      {foreign.map((currency, at) => {
        const by = write.sent(key(currency));
        if (by) return <Sent key={currency} label={`${currency} 用哪条汇率`} value={to[currency] ?? ''} by={by} />;
        return <PickOne key={currency} label={`${currency} 用哪条汇率`} must={foreign.length === 1} empty={foreign.length === 1 ? '选一条汇率' : '先不定'} options={seriesFor(known, currency)} value={to[currency] ?? ''} issue={write.tried && !chosen.length && !at ? '选一条汇率' : undefined} hint={rateHint(known.find(({ seriesId }) => seriesId === to[currency]), currency, reporting)} onChange={(series) => edit({ to: { ...to, [currency]: series } })} />;
      })}
      {reporting && spare.length ? <PickOne label="再加一种外币" must={false} empty={foreign.length ? '不加了' : '选一种币'} options={spare} value="" issue={write.tried && !foreign.length ? '选一种币' : undefined} hint="价格表用到、结算账户上还没有的，也可以先定" onChange={(currency) => currency && edit({ more: [...more, currency] })} /> : null}
      <Hint>各笔照它算出来那一刻的汇率折。定了就不能改。</Hint>
      <Results results={write.results} />
    </FormFrame>
  );
}

/** 续办：缺的已经补上，却还停着的，让系统现在再算一次。 */
export function ResumeForm({ rows, names, ...sheet }: SheetForm & { rows: readonly Stall[]; names: Names }) {
  const write = useParameterWrite(sheet, false);
  const once = resumeOnce(rows);
  const dead = rows.filter(({ cause }) => stallCause(cause).fix === 'none').length;
  const nameOf = (stall: Stall) => stallTitle(stall, names);
  return (
    <FormFrame icon={CirclePlay} title="续办" intro={rows.length === 1 ? nameOf(rows[0]) : `${once.length} 件`} write={write} submit={once.length > 1 ? `续办 ${once.length} 件` : '续办'} onSubmit={() => void write.write(false, once.map((stall) => resumeJob(stall, nameOf(stall))))} onClose={sheet.onClose}>
      <p className="type-body text-idpxyz-text">缺的已经补上、却还停着的，让系统现在再算一次。没补上的，会照样再停下来。</p>
      {dead ? <Note>{rows.length === 1 ? stallCause(rows[0].cause).text : `有 ${dead} 笔接下来的时候资料就缺着，补不回去，续办也还是停。`}</Note> : null}
      {rows.length > 1 ? (
        <ul className="max-h-64 space-y-1 overflow-y-auto type-body text-idpxyz-text" aria-label="要续办的">
          {rows.map((stall) => (
            <li key={stall.key}>
              {nameOf(stall)}
              <span className="ml-2 text-idpxyz-breadcrumb">{stallCause(stall.cause).short}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <Results results={write.results} />
    </FormFrame>
  );
}
