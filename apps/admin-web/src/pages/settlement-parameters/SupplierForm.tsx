import { Truck } from 'lucide-react';
import { enableCurrenciesHint } from '../reference-data/enabled-codes';
import { useCurrencies } from '../ledger-books/BookForms';
import { FormFrame } from '../network/network-fields';
import type { OperatorNames } from '../operator-access/operator-names';
import { linkClass } from '../party/party-workspace-parts';
import { Hint } from '../party/PublicationRun';
import { currencyMinorScale } from '../refdata-names';
import { first } from '../settlement/registration-reading';
import { ReadAgain, useOnce } from '../shipment-request/label-fields';
import { card, PickOne, useTouched } from '../shipment-request/sheet-parts';
import { Line, Note, Results, Sent, type SheetForm } from '../shipment-request/shipment-fields';
import { useRefdataNames } from '../use-refdata-names';
import { auditorOptionsOfNames } from './auditors';
import { Optional, useParameterWrite } from './form-parts';
import type { Names } from './ParameterTables';
import { addedLine, auditorChanged, auditorEntry, auditorIssues, ceilingChanged, ceilingEntry, ceilingIssue, ceilingText, lineIssues, linkEntry, needsAuditor, payableEntry, supplierDraft, supplierSettled, type PayableLine, type SupplierDraft } from './settlement-parameters-draft';
import { entryJob, jobKeys, loadAuditors } from './settlement-parameters-run';
import { suggestAccount, type SupplierRow } from './settlement-parameters-words';

// 一家供应商的应付账户、谁审账单、多少钱以上要升级、升级以后谁再批，一张表单定完、改完。`row` 是打开那一刻的那一行。

export function SupplierForm({ row, all, accounts, operators, names, ...sheet }: SheetForm & { row: SupplierRow; all: readonly SupplierRow[]; /** 用掉的账户编号。 */ accounts: readonly string[]; operators: OperatorNames; names: Names }) {
  const { draft, touched, put } = useTouched<SupplierDraft>(() => supplierDraft(row));
  const write = useParameterWrite(sheet, touched.current);
  const refdata = useRefdataNames();
  const currencies = useCurrencies();
  const roster = useOnce(loadAuditors);
  const auditors = roster.body ?? auditorOptionsOfNames(operators);
  const { lines } = draft;
  const asks = needsAuditor(row);
  const scale = (currency: string) => currencyMinorScale(currency, refdata);
  const known = { parties: [...new Set(all.map(({ supplier }) => supplier))], entities: [...new Set(all.map(({ entity }) => entity))] };
  const edit = (next: Partial<SupplierDraft>) => (write.edited(), put(next));
  const change = (at: number, next: Partial<PayableLine>) => edit({ lines: lines.map((line, index) => (index === at ? { ...line, ...next } : line)) });
  const spareOf = (currency: string) => row.spare.find((each) => each.currency === currency)?.account;
  // 换了币种，编号跟着重起：这家在册上有这种币的账户就用它。
  const pickCurrency = (at: number, currency: string) => change(at, { currency, account: spareOf(currency) ?? (currency ? suggestAccount([...accounts, ...lines.flatMap(({ account }, index) => (index !== at && account ? [account] : []))], { party: row.supplier, entity: row.entity, currency, sibling: row.payables[0] ?? row.spare[0] }, known) : '') });
  // 只剩一行空着、又不是非开不可的，当没写。
  const blank = (line: PayableLine) => !line.currency && !line.account.trim() && !line.ceiling?.trim();
  const written = lines.filter((line) => !blank(line));
  const sentOf = ({ currency }: PayableLine) => ({ payable: currency ? write.sent(jobKeys.payable(currency)) : undefined, link: currency ? write.sent(jobKeys.link(currency)) : undefined, ceiling: currency ? write.sent(jobKeys.ceiling(currency)) : undefined });
  const issuesOf = (line: PayableLine) => {
    const { payable, link } = sentOf(line);
    // 开好了的，册上那一个就是它自己。
    if (payable || link) return { ceiling: ceilingIssue(line.ceiling, scale(line.currency), row.ceilings.has(line.currency)) };
    return lineIssues(line, written, row, { taken: accounts, scale });
  };
  const people = auditorIssues(row, draft);
  const newAuditor = auditorChanged(row, draft);
  // 什么都没动过：一张表单要么定了审核，要么开了账户，要么改了升级金额。
  const still = !newAuditor && !written.some((line) => !line.opened || ceilingChanged(line, row, scale(line.currency)));
  const wrong = Object.values(people).some(Boolean) || written.some((line) => Object.values(issuesOf(line)).some(Boolean)) || still;
  const holder = (value: string) => auditors.find((each) => each.value === value);
  // 册上现在登着的那位不在名册里（停用了、名册没读全），也要列出来：不然一打开就成了没定。
  const optionsOf = (now: string | undefined, not = '') => [...(now && !holder(now) ? [{ value: now, label: names.auditor(now) }] : []), ...auditors.filter(({ value }) => value !== not).map(({ value, label, granted }) => ({ value, label: granted === false ? `${label}（还没有审核账单的权限）` : label }))];
  const powerless = (value: string, usual: string) =>
    holder(value)?.granted === false ? (
      <>
        还没有审核账单的权限，到
        <a className={`${linkClass} mx-1`} href="#/operator-access">
          操作者与授予
        </a>
        里补上才审得了
      </>
    ) : (
      usual
    );
  const nameOf = (value: string) => holder(value)?.label ?? names.auditor(value);
  const auditorSent = write.sent(jobKeys.auditor);
  const submit = () =>
    write.write(wrong, [
      ...(newAuditor || auditorSent ? [entryJob(jobKeys.auditor, '谁来审', auditorEntry(row, draft), asks ? '定好了' : '改好了')] : []),
      ...written.flatMap((line) => [
        ...(line.opened || spareOf(line.currency) === line.account.trim() ? [] : [first(entryJob(jobKeys.payable(line.currency), `${line.currency} 账户`, payableEntry(row, line), '开好了'))]),
        ...(line.opened ? [] : [first(entryJob(jobKeys.link(line.currency), `${line.currency} 应付账户`, linkEntry(row, line), '定好了'))]),
        ...(ceilingChanged(line, row, scale(line.currency)) ? [entryJob(jobKeys.ceiling(line.currency), `${line.currency} 升级金额`, ceilingEntry(row, line, scale(line.currency)!), row.ceilings.has(line.currency) ? '改好了' : '定好了')] : []),
      ]),
    ]);
  const settled = supplierSettled(row);
  return (
    <FormFrame icon={Truck} title={settled ? '改审核与升级' : '定应付与审核'} intro={`${names.party(row.supplier)} · ${names.entity(row.entity)}`} write={write} submit={settled ? '改过来' : '定好了'} onSubmit={() => void submit()} onClose={sheet.onClose}>
      {auditorSent ? (
        <Sent label="谁审这家的账单" value={`${nameOf(draft.auditor)}${draft.approver ? `；超过升级金额的由${nameOf(draft.approver)}再批` : ''}`} by={auditorSent} />
      ) : (
        <>
          {roster.failed && !auditors.length ? <ReadAgain what="操作者" retry={roster.retry} /> : null}
          <PickOne
            label="谁审这家的账单"
            must={false}
            empty="先不定"
            options={optionsOf(row.auditorVoid ? undefined : row.auditor)}
            value={draft.auditor}
            issue={write.tried ? people.auditor : undefined}
            hint={row.auditorVoid && !draft.auditor ? `早先登的是「${row.auditor}」，不是一位操作者，换成操作者` : powerless(draft.auditor, `只有这一位点得了通过、拒绝；换了人，以后的账单由新的这位审，审过的不变${roster.failed ? '。你看不到各人的授予，先问清这一位有没有审核账单的权限' : ''}`)}
            onChange={(auditor) => edit({ auditor })}
          />
          <PickOne
            label="超过升级金额的谁再批"
            must={false}
            empty="先不定"
            options={optionsOf(row.approver, draft.auditor)}
            value={draft.approver}
            issue={write.tried || (draft.approver && draft.approver === draft.auditor) ? people.approver : undefined}
            hint={powerless(draft.approver, '超过升级金额的行审核人通过不了，由这一位定付；没定，那几行就停着')}
            onChange={(approver) => edit({ approver })}
          />
        </>
      )}
      {currencies.missed ? <ReadAgain what="启用着的币种" retry={currencies.retry} /> : null}
      {currencies.none ? <Note>{`本公司还没有启用币种，${enableCurrenciesHint}。`}</Note> : null}
      {lines.map((line, at) => {
        const issues = write.tried && !blank(line) ? issuesOf(line) : {};
        const sent = sentOf(line);
        const fixed = sent.payable ?? sent.link;
        const spare = spareOf(line.currency);
        const title = line.currency ? `${line.currency} 应付账户` : '应付账户';
        return (
          <section key={at} className={card} aria-label={title}>
            {line.opened || fixed ? (
              fixed ? <Sent label={title} value={line.account.trim()} by={fixed} /> : <p className="type-body text-idpxyz-text">{`${title} `}<span className="font-mono">{line.account}</span></p>
            ) : (
              <>
                <PickOne label="什么币种" empty="选一种币" options={currencies.options} value={line.currency} issue={issues.currency} hint="照这家账单上的币种；几种币就开几个" onChange={(currency) => pickCurrency(at, currency)} />
                {line.currency ? <Line label="账户编号" value={line.account} issue={issues.account} hint={spare && spare === line.account.trim() ? '册上已经有这家这种币的账户，直接用它' : '照现有的写法起好了，可以改；登了就不能再改'} onChange={(account) => change(at, { account })} /> : null}
              </>
            )}
            {!line.currency ? null : sent.ceiling ? (
              <Sent label="一行超过多少要升级" value={`${ceilingText(line, row, scale(line.currency)).trim()} ${line.currency}`} by={sent.ceiling} />
            ) : (
              <Optional label="一行超过多少要升级" value={ceilingText(line, row, scale(line.currency))} issue={issues.ceiling} placeholder={`如 1000.00，单位 ${line.currency}`} hint={`账单一行对上的金额超过它，审核人通过不了，由再批的人来定${row.ceilings.has(line.currency) ? '。改了只管以后审的' : '；空着先不定'}`} onChange={(ceiling) => change(at, { ceiling })} />
            )}
            {!line.opened && !fixed && lines.length > 1 ? (
              <button type="button" className={linkClass} aria-label={`去掉${title}`} onClick={() => edit({ lines: lines.filter((_, index) => index !== at) })}>
                去掉
              </button>
            ) : null}
          </section>
        );
      })}
      <button type="button" className={linkClass} onClick={() => edit({ lines: [...lines, addedLine(row, lines)] })}>
        加一种币
      </button>
      {write.tried && still && !Object.values(people).some(Boolean) && !written.some((line) => Object.values(issuesOf(line)).some(Boolean)) ? <Note>{settled ? '还没有改动。' : '一样都还没定。'}</Note> : null}
      {lines.some(({ opened }) => !opened) ? <Hint>应付账户登了就不能改，看准了再登。</Hint> : null}
      <Results results={write.results} />
    </FormFrame>
  );
}
