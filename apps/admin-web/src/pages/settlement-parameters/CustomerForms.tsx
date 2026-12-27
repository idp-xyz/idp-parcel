import type { ReactNode } from 'react';
import { Clock3, UserRoundPlus } from 'lucide-react';
import { zoneWords } from '../document-numbering/rows';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { FormFrame } from '../network/network-fields';
import { listScopeNames } from '../party/api';
import { inputClass } from '../party/party-workspace-parts';
import { Hint, Slot, Wrong } from '../party/PublicationRun';
import { first } from '../settlement/registration-reading';
import { ReadAgain, useOnce } from '../shipment-request/label-fields';
import { PickOne, useTouched } from '../shipment-request/sheet-parts';
import { Line, Note, Pick, Results, Sent, type SheetForm } from '../shipment-request/shipment-fields';
import { CutoffFields, Section, useParameterWrite } from './form-parts';
import type { Names } from './ParameterTables';
import { accountEntry, clockText, customerDraft, customerIssues, customerParts, cutoffEntry, firstClosing, habitsOf, keptAlone, minuteOf, momentChoices, partEntry, rowsFor, scopeFixed, type CustomerDraft, type CustomerPart } from './settlement-parameters-draft';
import { entryJob, jobKeys } from './settlement-parameters-run';
import { billingMomentOf, cycleText, momentsText, monthDayChoices, suggestAccount, weekdayChoices, type CustomerRow } from './settlement-parameters-words';

// 客户账户的表单：开户连同几时计费、几点截单、多久出一张账单一次定完；几户一起定；改截单时间。`rows` 是打开那一刻的那几户：登的中途册
// 会重读，要定哪几户、哪几样照打开时的，没等到答复再按一次才是接着办同一件事。

const partTitles: Readonly<Record<CustomerPart, string>> = { moment: '几时计费', estimate: '下单前估价', cutoff: '几点截单', cycle: '多久出一张对账单', reweigh: '实测和申报不一样时自动补收、退还' };
const cycles = [
  { value: 'DAILY', first: '每天一张' },
  { value: 'WEEKLY', first: '每周一张' },
  { value: 'MONTHLY', first: '每月一张' },
];

export function CustomerForm({ rows, all, accounts, payers, names, wanted, ...sheet }: SheetForm & {
  rows: readonly CustomerRow[];
  /** 册上全部的客户账户：别的客户都一样的，照着先填。 */
  all: readonly CustomerRow[];
  /** 用掉的账户编号。 */
  accounts: readonly string[];
  payers: readonly { value: string; label: string }[];
  names: Names;
  wanted?: CustomerPart;
}) {
  const [row] = rows;
  const one = rows.length === 1;
  const opening = one && !row.account;
  const habits = habitsOf(all);
  const { draft, touched, put } = useTouched<CustomerDraft>(() =>
    customerDraft(rows, habits, {
      account: suggestAccount(accounts, { party: row.customer, entity: row.entity, currency: row.currency, sibling: all.flatMap(({ customer, entity, currency, account }) => (account && customer === row.customer && entity === row.entity ? [{ account, currency }] : []))[0] }, { parties: [...new Set(all.map(({ customer }) => customer))], entities: [...new Set(all.map(({ entity }) => entity))] }),
      today: wallTimeOf(new Date(), currentDisplayTimeZone()).slice(0, 10),
      zone: currentDisplayTimeZone(),
      wanted,
    }),
  );
  const write = useParameterWrite(sheet, touched.current || opening);
  const scopes = useOnce(listScopeNames);
  const edit = (next: Partial<CustomerDraft>) => (write.edited(), put(next));
  const sentOf = (part: CustomerPart) => rowsFor(part, rows).flatMap(({ key }) => write.sent(jobKeys.part(part, key)) ?? [])[0];
  const opened = write.sent(jobKeys.account);
  // 开好了的，册上那一个就是它自己。
  const found = customerIssues(rows, draft, opened ? [] : accounts);
  const issues = write.tried ? found : {};
  const parts = customerParts.filter((part) => rowsFor(part, rows).length);
  const nameOf = (each: CustomerRow) => (one ? '' : `${names.party(each.customer)}${rows.filter(({ customer }) => customer === each.customer).length > 1 ? `（${names.entity(each.entity)} ${each.currency}）` : ''} · `);
  const apart = keptAlone(rows);
  const fixedScope = one ? scopeFixed(row) : undefined;
  const asksScope = one && (row.asksScope || !!fixedScope) && (draft.on.moment || draft.on.estimate);
  const submit = () => {
    const parted = customerParts.flatMap((part) => (draft.on[part] ? rowsFor(part, rows).map((each) => entryJob(jobKeys.part(part, each.key), nameOf(each) + partTitles[part], partEntry(part, each.account ?? draft.account.trim(), draft), '定好了')) : []));
    return write.write(Object.keys(found).length > 0, [...(opening ? [first(entryJob(jobKeys.account, '开户', accountEntry(row, draft), '开好了'))] : []), ...parted]);
  };
  /** 这一样只登到其中几户上的，说清楚。 */
  const some = (part: CustomerPart) => (rowsFor(part, rows).length < rows.length ? `${rows.length} 户里 ${rowsFor(part, rows).length} 户缺这一样，只定这几户` : undefined);
  const scopeName = (id: string) => scopes.body?.scopes.find(({ scope }) => scope === id)?.name ?? id;
  const said: Readonly<Record<CustomerPart, string>> = {
    moment: billingMomentOf(draft.moment)?.label ?? '',
    estimate: '照销售价格表逐件试算',
    cutoff: `每天 ${draft.clock}，${zoneWords(draft.zone)}`,
    cycle: cycleText({ kind: draft.kind, weekday: Number(draft.weekday), monthDay: Number(draft.monthDay) }),
    reweigh: `依据 ${draft.reweighBasis.trim()}`,
  };
  const closing = firstClosing(draft);
  const body: Readonly<Record<CustomerPart, ReactNode>> = {
    moment: <Pick label="几时计费" options={momentChoices(rows).map(({ value, label, note }) => ({ value, first: label, second: note }))} chosen={draft.moment ? [draft.moment] : []} issue={issues.moment} onChange={([moment]) => edit({ moment })} />,
    estimate: null,
    cutoff: <CutoffFields draft={draft} issues={issues} hint="过了这个点的费用算到第二天" onChange={edit} />,
    cycle: (
      <>
        <Pick label="多久一张" options={cycles} chosen={draft.kind ? [draft.kind] : []} issue={issues.kind} onChange={([kind]) => edit({ kind })} />
        {draft.kind === 'WEEKLY' ? <PickOne label="截到星期几" empty="选星期几" options={weekdayChoices} value={draft.weekday} issue={issues.day} onChange={(weekday) => edit({ weekday })} /> : null}
        {draft.kind === 'MONTHLY' ? <PickOne label="截到几号" empty="选哪一天" options={monthDayChoices} value={draft.monthDay} issue={issues.day} hint="29 号以后不是每个月都有，要截到月底选「月末」" onChange={(monthDay) => edit({ monthDay })} /> : null}
        <Slot label="从哪天起" must issue={issues.since}>
          <input type="date" className={inputClass} value={draft.since} data-wrong={issues.since ? '' : undefined} onChange={(e) => edit({ since: e.target.value })} />
          <Hint>{closing ? `第一张截到 ${closing}，之前没出过账的费用都收进这一张` : '这一天之后头一个截单的日子出第一张'}</Hint>
        </Slot>
      </>
    ),
    reweigh: <Line label="依据" value={draft.reweighBasis} issue={issues.reweighBasis} placeholder="如 合同条款编号" hint="合同条款，或客户确认的编号" onChange={(reweighBasis) => edit({ reweighBasis })} />,
  };
  const notes: Readonly<Record<CustomerPart, string>> = {
    moment: some('moment') ?? (one && row.waitsMoment && !row.moment ? '停着的这几笔是逐件算的，先定逐件的' : one && (row.moment || row.whole) ? `定过「${momentsText(row, 'label')}」了。价格表两种都有的客户，才要再定${row.moment ? '整票的' : '逐件的'}` : ''),
    estimate: some('estimate') ?? (rows.some(({ controlled }) => controlled) ? '合同要先冻结或占用额度：照销售价格表逐件试算，加起来就是占多少' : '合同现在不要求先占额度，用不到可以不定'),
    cutoff: some('cutoff') ?? '',
    cycle: some('cycle') ?? '到了日子系统自己出，不用人点',
    reweigh: some('reweigh') ?? '费用确认以后又按实测重算过的，差额自动补收或退还',
  };
  return (
    <FormFrame icon={UserRoundPlus} title={opening ? '开结算账户' : '定结算参数'} intro={one ? `${names.party(row.customer)} · ${names.entity(row.entity)} · ${row.currency}` : `${rows.length} 户`} write={write} submit={parts.length || opening ? (opening ? '开户' : one ? '定好了' : '一起定') : null} onSubmit={() => void submit()} onClose={sheet.onClose}>
      {one ? null : <p className="max-h-24 overflow-y-auto type-body text-idpxyz-text">{rows.map((each) => nameOf(each).replace(/ · $/, '')).join('、')}</p>}
      {apart.length ? <Note>{`${apart.map(({ customer }) => names.party(customer)).join('、')} 的合同没写销售价格从哪来，几时计费和估价要一户一户单独定，这次不动。`}</Note> : null}
      {rows.some(({ unsure }) => unsure) ? <Note>客户合同或结算政策没有读到，几时计费和下单前估价要不要带价格范围说不准，这次先不定。</Note> : null}
      {opening ? (
        opened ? (
          <Sent label="账户编号" value={draft.account.trim()} by={opened} />
        ) : (
          <>
            <Line label="账户编号" value={draft.account} issue={issues.account} hint="照现有的写法起好了，可以改；登了就不能再改" onChange={(account) => edit({ account })} />
            <Line label="开户依据" value={draft.basis} issue={issues.basis} hint="合同编号" onChange={(basis) => edit({ basis })} />
            <PickOne label="谁付款" must={false} empty="客户自己付" options={payers.filter(({ value }) => value !== row.customer)} value={draft.payer} onChange={(payer) => edit({ payer })} />
          </>
        )
      ) : null}
      {asksScope && !sentOf('moment') && !sentOf('estimate') ? (
        <>
          {scopes.failed ? <ReadAgain what="价格范围" retry={scopes.retry} /> : null}
          <PickOne label="价格范围" empty="选一个" options={(scopes.body?.scopes ?? []).filter(({ scope }) => !fixedScope || scope === fixedScope).map(({ scope }) => ({ value: scope, label: scopeName(scope) }))} value={draft.scope} issue={issues.scope} hint={fixedScope ? '早先登过的那一样用的就是它，几样要一致' : `${row.contracts.some(({ sellPriceArrangement }) => !sellPriceArrangement) ? '' : '早先的'}合同没写销售价格从哪来，照这个范围找价格表；登了就不能改`} onChange={(scope) => edit({ scope })} />
        </>
      ) : null}
      {parts.map((part) => (
        <Section key={part} title={partTitles[part]} note={notes[part]} on={draft.on[part]} by={sentOf(part)} said={said[part]} onToggle={(on) => edit({ on: { ...draft.on, [part]: on } })}>
          {body[part]}
        </Section>
      ))}
      {issues.none ? <Wrong>{issues.none}</Wrong> : null}
      {habits.moment || habits.cutoff || habits.cycle ? <Hint>别的客户都一样的几格，照着先填好了，核对一下。</Hint> : null}
      <Hint>几点截单以后能改，其余登了就不能改，看准了再登。</Hint>
      <Results results={write.results} />
    </FormFrame>
  );
}

/** 改几点截单。`seen` 是打开时册上那一版。 */
export function CutoffForm({ row, names, ...sheet }: SheetForm & { row: CustomerRow; names: Names }) {
  const cutoff = row.cutoff;
  const { draft, touched, put } = useTouched(() => ({ clock: cutoff ? clockText(cutoff.minute) : '', zone: cutoff?.zone ?? currentDisplayTimeZone() }));
  const write = useParameterWrite(sheet, touched.current);
  if (!cutoff || !row.account) return null;
  const key = jobKeys.part('cutoff', row.key);
  const sent = write.sent(key);
  const minute = minuteOf(draft.clock);
  const same = minute === cutoff.minute && draft.zone === cutoff.zone;
  const issues = write.tried ? { clock: minute === undefined ? '写成几点几分，如 18:00' : undefined, zone: draft.zone ? undefined : '选一个时区' } : {};
  return (
    <FormFrame icon={Clock3} title="改截单时间" intro={`${names.party(row.customer)} · ${row.account}`} write={write} submit="改过来" onSubmit={() => void write.write(minute === undefined || !draft.zone || same, [entryJob(key, undefined, cutoffEntry(row.account!, draft, cutoff.revision), '截单时间改好了')])} onClose={sheet.onClose}>
      {sent ? <Sent label="几点截单" value={`每天 ${draft.clock}，${zoneWords(draft.zone)}`} by={sent} /> : <CutoffFields draft={draft} issues={issues} hint="只管改了以后的费用，已经算好归哪天的不动" onChange={(next) => (write.edited(), put(next))} />}
      {write.tried && same ? <Note>还没有改动。</Note> : null}
      <Results results={write.results} />
    </FormFrame>
  );
}
