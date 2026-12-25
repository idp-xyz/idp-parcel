import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { FieldLabel, LabeledField } from '../../components/FieldHelp';
import { primaryActionClass } from '../../components/primary-action';
import { OperatorRefusalNote } from '../../components/states';
import { StatusPill } from '../../components/StatusPill';
import { moduleInfoById } from '../../navigation';
import {
  layoutFieldLabels,
  voucherLayoutTemplates,
  type LayoutColumn,
  type LayoutDateFormat,
  type LayoutEncoding,
  type LayoutField,
  type LayoutFile,
  type LayoutSeparator,
  type VoucherLayout,
} from '../../vocabulary/voucher-layouts';
import type { ApiResult } from '../catalogue-api';
import { ZonePicker } from '../document-numbering/ChangeFields';
import { formatInstant } from '../moment';
import { listBusinessParties } from '../party/api';
import { selectClass } from '../party/PublicationFormFields';
import { listReferenceSeries } from '../pricing/api';
import { listCurrencyEnablements } from '../reference-data/api';
import { enabledCodesOf, enabledCurrencyOptions } from '../reference-data/enabled-codes';
import { useRefdataNames } from '../use-refdata-names';
import { useMayWriteRegistry } from '../use-operator-grants';
import { listSettlementFundsApplications, listSettlementParameters } from './api';
import { feeItemWithCode } from './fee-item-names';
import {
  addedLayout,
  feeItemCostChoices,
  hasLedgerBookProblems,
  ledgerBookAnswerText,
  ledgerBookDocument,
  ledgerBookDraft,
  ledgerBookProblems,
  missingPostingRoles,
  movedColumns,
  postingAccountChoices,
  postingRoles,
  ratesFromOperating,
  voucherKinds,
  type LedgerBookDraft,
  type PostingDraft,
} from './ledger-books';
import { ledgerAccountRows, type LedgerAccountRow } from './ledger-accounts';
import { rowsOfRegister, type SettlementParameterRow } from './parameters';
import { useFeeItemNames } from './use-fee-item-names';
import { vouchersHash } from '../vouchers/vouchers-address';
import { useLedgerEntities } from './use-ledger-entities';
import { listLedgerBooks, registerLedgerBook, type LedgerBookRecord } from './voucher-api';

// 「账务 → 账套设置」（主责：财务、上线实施）。一家公司主体一份：本位币与时区、由本系统出哪几种凭证、往来与银行记哪个科目、外币用
// 哪条汇率、导出文件排成什么样。改一次追加一版；已经生成的凭证不跟着变，只有下载时的文件版式取此刻这一版。
const info = moduleInfoById['ledger-books'];

const inlineField = selectClass.replace('w-full ', '');
const headCell = 'py-1 pr-3 text-left font-normal text-idpxyz-textMuted';

type Option = { value: string; label: string };

interface BookChoices {
  accounts: LedgerAccountRow[];
  feeItems: string[];
  parameterRows: SettlementParameterRow[];
  currencies: Option[];
  series: string[];
  fundsSources: string[];
  externalSystems: string[];
}

const noChoices: BookChoices = { accounts: [], feeItems: [], parameterRows: [], currencies: [], series: [], fundsSources: [], externalSystems: [] };

const distinct = (values: readonly string[]) => [...new Set(values.filter((value) => value !== ''))].sort();

/** 表单各格的候选。读不到的那一本是空：币种、汇率退回只剩已登的那些，来源与系统标识照旧能手填。 */
function useBookChoices(): { choices: BookChoices; accountsRead: boolean } {
  const [loaded, setLoaded] = useState<{ choices: BookChoices; accountsRead: boolean }>({ choices: noChoices, accountsRead: false });
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      listSettlementParameters(),
      listCurrencyEnablements(),
      listReferenceSeries({ filters: { kind: ['EXCHANGE_RATE'] }, pageSize: 200 }),
      listSettlementFundsApplications({ pageSize: 200 }),
      listBusinessParties({ pageSize: 200 }),
    ]).then(([parameters, currencies, series, funds, parties]) => {
      if (cancelled) return;
      const rows = parameters.kind === 'outcome' ? parameters.body.rows : [];
      setLoaded({
        accountsRead: parameters.kind === 'outcome',
        choices: {
          accounts: ledgerAccountRows(rows),
          feeItems: distinct(rowsOfRegister(rows, 'fee-item').map((row) => row.fields.fee_item ?? '')),
          parameterRows: rows,
          currencies: currencies.kind === 'outcome' ? enabledCurrencyOptions(enabledCodesOf(currencies.body.enablements)) : [],
          series: series.kind === 'outcome' ? distinct(series.body.series.map((row) => row.seriesId)) : [],
          fundsSources: funds.kind === 'outcome' ? distinct(funds.body.facts.map((row) => row.source)) : [],
          externalSystems: parties.kind === 'outcome' ? distinct(parties.body.parties.flatMap((row) => (row.externalReferences ?? []).map((reference) => reference.system))) : [],
        },
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return loaded;
}

export function LedgerBooksPage() {
  useRefdataNames();
  const mayWrite = useMayWriteRegistry();
  const { entities, failed, entity, choose } = useLedgerEntities();
  const [answer, setAnswer] = useState<ApiResult<{ outcome: string; books: LedgerBookRecord[] }> | null>(null);
  const load = useCallback(() => {
    void listLedgerBooks().then(setAnswer);
  }, []);
  useEffect(load, [load]);
  const { choices, accountsRead } = useBookChoices();
  const [dirty, setDirty] = useState(false);
  const [leavingFor, setLeavingFor] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const books = answer?.kind === 'outcome' ? answer.body.books : [];
  const book = books.find((row) => row.legalEntity === entity);
  const go = (next: string) => {
    setDirty(false);
    setSaved(null);
    choose(next);
  };

  return (
    <div className="flex-1 overflow-auto bg-idpxyz-editor p-4">
      <div className="mx-auto flex max-w-6xl flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-1 flex-col gap-1">
            <h1 className="type-value font-medium text-idpxyz-textBright">{info.title}</h1>
            <p className="type-body text-idpxyz-textMuted">
              一家公司主体设一份，照它在用友、金蝶等财务系统里的那套账写。设好之后到「记账凭证」按月生成、下载，再导进财务系统。
            </p>
          </div>
          {entity !== '' && book ? (
            <Button variant="outline" onClick={() => (window.location.hash = vouchersHash({ entity }))}>
              去出凭证
            </Button>
          ) : null}
        </div>
        {!mayWrite ? <p className="type-body text-idpxyz-textMuted">保存账套设置要持有「登记册配置写」授予。</p> : null}
        {answer === null || entities === null ? (
          <p className="type-body text-idpxyz-textMuted">正在读取…</p>
        ) : answer.kind === 'loginRequired' || answer.kind === 'notGranted' ? (
          <OperatorRefusalNote kind={answer.kind} what="读账套设置" />
        ) : answer.kind !== 'outcome' || failed ? (
          <p className="type-body text-idpxyz-danger">
            账套设置这次没有读到。
            <Button variant="ghost" size="sm" onClick={load}>
              再读一次
            </Button>
          </p>
        ) : entities.length === 0 ? (
          <p className="rounded border border-idpxyz-border p-4 type-body text-idpxyz-textMuted">
            还没有公司主体。先到
            <a className="mx-1 text-idpxyz-accent hover:underline" href="#/group-legal-entities">
              公司主体
            </a>
            登记。
          </p>
        ) : (
          <>
            <EntityList entities={entities} books={books} entity={entity} onChoose={(next) => (dirty && next !== entity ? setLeavingFor(next) : go(next))} />
            {entity === '' ? (
              <p className="type-body text-idpxyz-textMuted">选一家公司主体。</p>
            ) : !accountsRead ? (
              <p className="type-body text-idpxyz-textMuted">正在读取会计科目…</p>
            ) : choices.accounts.length === 0 ? (
              <p className="rounded border border-idpxyz-border p-4 type-body text-idpxyz-textMuted">
                还没有会计科目，账套没有科目可选。先到
                <a className="mx-1 text-idpxyz-accent hover:underline" href="#/ledger-accounts">
                  会计科目
                </a>
                照财务系统登。
              </p>
            ) : (
              <LedgerBookForm
                key={`${entity}/${book?.revision ?? 0}`}
                entity={entity}
                book={book ?? null}
                choices={choices}
                mayWrite={mayWrite}
                saved={saved}
                onDirty={(next) => {
                  setDirty(next);
                  if (next) setSaved(null);
                }}
                onSaved={(text) => {
                  setSaved(text);
                  setDirty(false);
                  load();
                }}
              />
            )}
          </>
        )}
      </div>
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={leavingFor !== null}
        tone="warning"
        title="放弃修改？"
        message="这家公司的账套设置有改动还没有保存，换一家之后这些改动不会保留。"
        confirmLabel="放弃"
        cancelLabel="继续编辑"
        onConfirm={() => {
          if (leavingFor !== null) go(leavingFor);
          setLeavingFor(null);
        }}
        onCancel={() => setLeavingFor(null)}
      />
    </div>
  );
}

function EntityList({
  entities,
  books,
  entity,
  onChoose,
}: {
  entities: { id: string; name: string }[];
  books: LedgerBookRecord[];
  entity: string;
  onChoose: (id: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="公司主体">
      {entities.map((row) => {
        const book = books.find((candidate) => candidate.legalEntity === row.id);
        return (
          <button
            key={row.id}
            type="button"
            aria-pressed={row.id === entity}
            onClick={() => onChoose(row.id)}
            className={`flex items-center gap-3 rounded border px-3 py-2 text-left type-body ${
              row.id === entity ? 'border-idpxyz-accent bg-idpxyz-bg' : 'border-idpxyz-border hover:bg-idpxyz-hover'
            }`}
          >
            <span>
              <span className="block text-idpxyz-textBright">{row.name}</span>
              <span className="block type-caption text-idpxyz-textMuted">
                {book ? `本位币 ${book.bookCurrency} · 第 ${book.revision} 版 · ${formatInstant(book.registeredAt)}` : row.id}
              </span>
            </span>
            <StatusPill label={book ? '已设置' : '未设置'} tone={book ? 'good' : 'warn'} />
          </button>
        );
      })}
    </div>
  );
}

function Section({ title, note, problems, children }: { title: string; note?: string; problems?: readonly string[]; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded border border-idpxyz-border bg-idpxyz-bg p-4" aria-label={title}>
      <div>
        <h2 className="type-value font-medium text-idpxyz-textBright">{title}</h2>
        {note ? <p className="type-body text-idpxyz-textMuted">{note}</p> : null}
      </div>
      {children}
      {problems && problems.length > 0 ? (
        <ul className="ml-4 list-disc type-body text-idpxyz-danger">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** 选单：值不在候选里（停用了、读不回候选）时照原值留一项，不让已登的值无声变空。 */
function Pick({
  label,
  value,
  options,
  empty,
  disabled,
  className,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly Option[];
  empty: string;
  disabled?: boolean;
  className?: string;
  onChange: (value: string) => void;
}) {
  const listed = value === '' || options.some((option) => option.value === value);
  return (
    <select className={className ?? selectClass} aria-label={label} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      <option value="">{empty}</option>
      {listed ? null : <option value={value}>{value}（现在选不到）</option>}
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

function LedgerBookForm({
  entity,
  book,
  choices,
  mayWrite,
  saved,
  onDirty,
  onSaved,
}: {
  entity: string;
  book: LedgerBookRecord | null;
  choices: BookChoices;
  mayWrite: boolean;
  /** 刚保存成功的那句。表单长，人在底部按保存，话要说在按钮旁边。 */
  saved: string | null;
  onDirty: (dirty: boolean) => void;
  onSaved: (text: string) => void;
}) {
  useFeeItemNames();
  const initial = useMemo(() => ledgerBookDraft(book), [book]);
  const [draft, setDraft] = useState<LedgerBookDraft>(initial);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const problems = ledgerBookProblems(draft);
  const shown = (section: keyof typeof problems) => (attempted ? problems[section] : []);
  const missing = missingPostingRoles(draft);
  const locked = !mayWrite || busy;
  const set = (change: Partial<LedgerBookDraft>) => {
    const next = { ...draft, ...change };
    setDraft(next);
    setRefusal(null);
    onDirty(JSON.stringify(ledgerBookDocument(next)) !== JSON.stringify(ledgerBookDocument(initial)));
  };
  const save = () => {
    setAttempted(true);
    if (busy || hasLedgerBookProblems(problems)) return;
    setBusy(true);
    void registerLedgerBook(entity, ledgerBookDocument(draft)).then((answer) => {
      setBusy(false);
      const said = ledgerBookAnswerText(answer);
      if (said.saved) onSaved(said.text);
      else setRefusal(said.text);
    });
  };
  const foreign = choices.currencies.filter((option) => option.value !== draft.bookCurrency);
  const offered = ratesFromOperating(choices.parameterRows, draft);

  return (
    <>
      <Section title="记账口径" problems={shown('basics')}>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="grid content-start gap-3">
            <LabeledField label="记账本位币" required>
              <Pick label="记账本位币" value={draft.bookCurrency} options={choices.currencies} empty="请选择" disabled={locked} onChange={(value) => set({ bookCurrency: value })} />
              <p className="mt-1 type-caption text-idpxyz-textMuted">生成过凭证之后不能再换。</p>
            </LabeledField>
            <LabeledField label="凭证字" required help="照财务系统里已有的凭证字填写。">
              <input className={selectClass} value={draft.voucherWord} placeholder="如 记" disabled={locked} onChange={(event) => set({ voucherWord: event.target.value })} />
            </LabeledField>
            <LabeledField label="财务系统标识" help="与往来单位外部编码上登记的系统一致。填写后，导入文件里的客户和供应商使用该系统的编码；留空则使用本系统编号。">
              <input
                className={selectClass}
                list="ledger-book-systems"
                value={draft.externalSystem}
                placeholder="如 U8"
                disabled={locked}
                onChange={(event) => set({ externalSystem: event.target.value })}
              />
              <datalist id="ledger-book-systems">
                {choices.externalSystems.map((system) => (
                  <option key={system} value={system} />
                ))}
              </datalist>
            </LabeledField>
          </div>
          <fieldset disabled={locked} className="type-body text-idpxyz-text">
            <ZonePicker label="账套时区 *" zone={draft.timezone} select={(timezone) => set({ timezone })} />
            <p className="mt-1 type-caption text-idpxyz-textMuted">应付审核、收付款只有时刻，按它定落在哪一天、哪个月</p>
          </fieldset>
        </div>
      </Section>

      <Section title="由本系统出的凭证" note="没选的那几种照旧由财务在自己的系统里记。起始月之前的业务不再出，免得与已经记过的重复。" problems={shown('kinds')}>
        <table className="w-full type-body">
          <tbody>
            {voucherKinds.map(({ kind, label, note }) => {
              const from = draft.kinds[kind];
              return (
                <tr key={kind} className="border-t border-idpxyz-border first:border-t-0">
                  <td className="w-28 py-1.5 pr-3">
                    <label className="flex items-center gap-2 text-idpxyz-text">
                      <input
                        type="checkbox"
                        checked={from !== undefined}
                        disabled={locked}
                        onChange={(event) => {
                          const { [kind]: _dropped, ...rest } = draft.kinds;
                          set({ kinds: event.target.checked ? { ...draft.kinds, [kind]: '' } : rest });
                        }}
                      />
                      {label}
                    </label>
                  </td>
                  <td className="py-1.5 pr-3 text-idpxyz-textMuted">{note}</td>
                  <td className="w-56 py-1.5 text-right">
                    {from !== undefined ? (
                      <label className="inline-flex items-center gap-2 text-idpxyz-text">
                        从
                        <input
                          type="month"
                          className={inlineField}
                          aria-label={`${label}从哪个月起`}
                          value={from}
                          disabled={locked}
                          onChange={(event) => set({ kinds: { ...draft.kinds, [kind]: event.target.value } })}
                        />
                        起
                      </label>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Section>

      <Section
        title="往来与银行科目"
        note="收入和成本的科目在「费用代码」上逐个选，这里只选其余几个。同一用途按币种或银行户分明细时加行，越具体的越先用。"
        problems={shown('postings')}
      >
        <PostingTable rows={draft.postings} choices={choices} locked={locked} onChange={(postings) => set({ postings })} />
        {missing.length > 0 ? <p className="type-body text-idpxyz-textMuted">还没选：{missing.join('、')}。可以先保存，但生成时用到它们的凭证会缺着。</p> : null}
      </Section>

      <Section title="人工登记成本的科目" note="凭供应商单据人工登记的成本只有费用项目、没有费用代码，在这里按费用项目选成本科目。没有这种成本就不用填。" problems={shown('costs')}>
        {draft.feeItemCosts.map((row, index) => {
          const change = (next: Partial<typeof row>) => set({ feeItemCosts: draft.feeItemCosts.map((item, at) => (at === index ? { ...item, ...next } : item)) });
          return (
            <div key={index} className="flex items-center gap-2">
              <Pick
                label={`第 ${index + 1} 行费用项目`}
                value={row.feeItem}
                options={choices.feeItems.map((code) => ({ value: code, label: feeItemWithCode(code) }))}
                empty="选费用项目"
                disabled={locked}
                onChange={(feeItem) => change({ feeItem })}
              />
              <Pick label={`第 ${index + 1} 行成本科目`} value={row.account} options={feeItemCostChoices(choices.accounts)} empty="选成本科目" disabled={locked} onChange={(account) => change({ account })} />
              <Remove locked={locked} what={`第 ${index + 1} 行`} onClick={() => set({ feeItemCosts: draft.feeItemCosts.filter((_, at) => at !== index) })} />
            </div>
          );
        })}
        <AddRow locked={locked} onClick={() => set({ feeItemCosts: [...draft.feeItemCosts, { feeItem: '', account: '' }] })}>
          加一个费用项目
        </AddRow>
      </Section>

      <Section title="外币汇率" note="外币业务折成本位币用哪条汇率，取当月第一天的那一个。汇率在「汇率与燃油费率」登记和复核。" problems={shown('rates')}>
        {draft.rates.map((row, index) => {
          const change = (next: Partial<typeof row>) => set({ rates: draft.rates.map((item, at) => (at === index ? { ...item, ...next } : item)) });
          return (
            <div key={index} className="flex items-center gap-2">
              <Pick label={`第 ${index + 1} 行外币`} value={row.currency} options={foreign} empty="选外币" disabled={locked} onChange={(currency) => change({ currency })} />
              <Pick
                label={`第 ${index + 1} 行汇率`}
                value={row.series}
                options={choices.series.map((id) => ({ value: id, label: id }))}
                empty="选汇率"
                disabled={locked}
                onChange={(series) => change({ series })}
              />
              <Remove locked={locked} what={`第 ${index + 1} 行`} onClick={() => set({ rates: draft.rates.filter((_, at) => at !== index) })} />
            </div>
          );
        })}
        <div className="flex flex-wrap items-center gap-2">
          <AddRow locked={locked} onClick={() => set({ rates: [...draft.rates, { currency: '', series: '' }] })}>
            加一种外币
          </AddRow>
          {offered.length > 0 && !locked ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => set({ rates: [...draft.rates, ...offered] })}>
              带入经营核算在用的 {offered.length} 种（{offered.map((row) => row.currency).join('、')}）
            </Button>
          ) : null}
        </div>
      </Section>

      <LayoutSection layouts={draft.layouts} currencies={choices.currencies} problems={shown('layouts')} locked={locked} onChange={(layouts) => set({ layouts })} />

      {mayWrite ? (
        <div className="sticky -bottom-4 flex flex-wrap items-center gap-3 border-t border-idpxyz-border bg-idpxyz-editor py-3">
          <Button variant="default" className={primaryActionClass} disabled={busy} onClick={save}>
            {busy ? '保存中…' : '保存账套设置'}
          </Button>
          {attempted && hasLedgerBookProblems(problems) ? <p className="type-body text-idpxyz-danger">还有没填好的格，见上面标红的几段。</p> : null}
          {saved ? (
            <p role="status" className="type-body text-idpxyz-text">
              {saved}
            </p>
          ) : null}
          {refusal ? (
            <p role="alert" className="type-body text-idpxyz-danger">
              {refusal}
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function AddRow({ locked, onClick, children }: { locked: boolean; onClick: () => void; children: ReactNode }) {
  if (locked) return null;
  return (
    <div>
      <Button type="button" variant="outline" size="sm" onClick={onClick}>
        {children}
      </Button>
    </div>
  );
}

function Remove({ locked, what, onClick }: { locked: boolean; what: string; onClick: () => void }) {
  if (locked) return null;
  return (
    <Button type="button" variant="ghost" size="sm" className="shrink-0 whitespace-nowrap" aria-label={`删掉${what}`} onClick={onClick}>
      删掉
    </Button>
  );
}

function PostingTable({
  rows,
  choices,
  locked,
  onChange,
}: {
  rows: readonly PostingDraft[];
  choices: BookChoices;
  locked: boolean;
  onChange: (rows: PostingDraft[]) => void;
}) {
  const change = (index: number, next: Partial<PostingDraft>) => onChange(rows.map((row, at) => (at === index ? { ...row, ...next } : row)));
  return (
    <table className="w-full type-body">
      <thead>
        <tr>
          <th className={`${headCell} w-64`}>用途</th>
          <th className={headCell}>科目</th>
          <th className={`${headCell} w-40`}>币种</th>
          <th className={`${headCell} w-44`}>资金来源</th>
          <th className="w-32" />
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => {
          const spec = postingRoles.find((item) => item.role === row.role);
          const first = rows.findIndex((item) => item.role === row.role) === index;
          return (
            <tr key={index} className={first ? 'border-t border-idpxyz-border' : ''}>
              <td className="py-1.5 pr-3 align-top">
                {first ? (
                  <FieldLabel className="text-idpxyz-text" label={spec?.label ?? row.role} help={spec?.hint} />
                ) : null}
              </td>
              <td className="py-1.5 pr-3 align-top">
                <Pick label={`${spec?.label}科目`} value={row.account} options={postingAccountChoices(choices.accounts, row.role)} empty={(first && spec?.unset) || '未选'} disabled={locked} onChange={(account) => change(index, { account })} />
              </td>
              <td className="py-1.5 pr-3 align-top">
                <Pick label={`${spec?.label}币种`} value={row.currency} options={choices.currencies} empty="所有币种" disabled={locked} onChange={(currency) => change(index, { currency })} />
              </td>
              <td className="py-1.5 pr-3 align-top">
                {row.role === 'BANK' ? (
                  <>
                    <input
                      className={selectClass}
                      list="ledger-book-funds-sources"
                      aria-label="资金来源"
                      value={row.fundsSource}
                      placeholder="所有来源"
                      disabled={locked}
                      onChange={(event) => change(index, { fundsSource: event.target.value })}
                    />
                    {first ? (
                      <datalist id="ledger-book-funds-sources">
                        {choices.fundsSources.map((source) => (
                          <option key={source} value={source} />
                        ))}
                      </datalist>
                    ) : null}
                  </>
                ) : null}
              </td>
              <td className="whitespace-nowrap py-1.5 text-right align-top">
                {locked ? null : first ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`${spec?.label}加一行`}
                    onClick={() => {
                      const last = rows.reduce((found, item, at) => (item.role === row.role ? at : found), index);
                      onChange([...rows.slice(0, last + 1), { role: row.role, currency: '', fundsSource: '', account: '' }, ...rows.slice(last + 1)]);
                    }}
                  >
                    加一行
                  </Button>
                ) : (
                  <Remove locked={locked} what={`${spec?.label}这一行`} onClick={() => onChange(rows.filter((_, at) => at !== index))} />
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function LayoutSection({
  layouts,
  currencies,
  problems,
  locked,
  onChange,
}: {
  layouts: readonly VoucherLayout[];
  currencies: readonly Option[];
  problems: readonly string[];
  locked: boolean;
  onChange: (layouts: VoucherLayout[]) => void;
}) {
  const [chosen, setChosen] = useState(0);
  const [removing, setRemoving] = useState(false);
  const at = Math.min(chosen, layouts.length - 1);
  const layout = layouts[at];
  return (
    <Section
      title="导出版式"
      note="可以加几套，下载凭证时选用哪一套，默认用头一套。财务系统各产品、各版本的导入模板不一样，加进来后对着贵司系统的模板改表头和列。参考版式按公开资料整理，没有在真系统里导过：正式用之前先拿一张凭证试导。"
      problems={problems}
    >
      {locked ? null : (
        <div className="flex flex-col gap-2">
          <p className="type-body text-idpxyz-textMuted">从参考版式加一套：</p>
          <div className="flex flex-wrap gap-3">
            {voucherLayoutTemplates.map((template) => (
              <button
                key={template.id}
                type="button"
                className="flex max-w-xs flex-col rounded border border-idpxyz-border p-2 text-left hover:bg-idpxyz-hover"
                onClick={() => {
                  onChange(addedLayout(layouts, template.layout));
                  setChosen(layouts.length);
                }}
              >
                <span className="type-body text-idpxyz-textBright">{template.label}</span>
                <span className="type-caption text-idpxyz-textMuted">{template.note}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {layout ? (
        <>
          <div className="flex flex-wrap items-center gap-2 border-t border-idpxyz-border pt-3">
            <div className="flex flex-wrap gap-2" role="group" aria-label="账套的导出版式">
              {layouts.map((row, index) => (
                <Button key={index} type="button" size="sm" variant={index === at ? 'default' : 'outline'} aria-pressed={index === at} onClick={() => setChosen(index)}>
                  {row.name.trim() || '没起名'}
                  {index === 0 && layouts.length > 1 ? '（默认）' : ''}
                </Button>
              ))}
            </div>
            {locked ? null : (
              <span className="ml-auto flex gap-1">
                {at > 0 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      onChange([layout, ...layouts.filter((_, index) => index !== at)]);
                      setChosen(0);
                    }}
                  >
                    设为默认
                  </Button>
                ) : null}
                <Button type="button" variant="ghost" size="sm" onClick={() => setRemoving(true)}>
                  删掉这套
                </Button>
              </span>
            )}
          </div>
          <LayoutEditor key={at} layout={layout} currencies={currencies} locked={locked} onChange={(next) => onChange(layouts.map((row, index) => (index === at ? next : row)))} />
        </>
      ) : null}
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={removing && layout !== undefined}
        tone="warning"
        title={`删掉版式「${layout?.name.trim() || '没起名'}」？`}
        message="它的表头和列会一起去掉。保存之前，册上的版式不变。"
        confirmLabel="删掉"
        cancelLabel="不删"
        onConfirm={() => {
          onChange(layouts.filter((_, index) => index !== at));
          setChosen(Math.max(0, at - 1));
          setRemoving(false);
        }}
        onCancel={() => setRemoving(false)}
      />
    </Section>
  );
}

/** 一套版式的各格与各列。 */
function LayoutEditor({ layout, currencies, locked, onChange }: { layout: VoucherLayout; currencies: readonly Option[]; locked: boolean; onChange: (layout: VoucherLayout) => void }) {
  const set = (change: Partial<VoucherLayout>) => onChange({ ...layout, ...change });
  const setColumn = (index: number, change: Partial<LayoutColumn>) => set({ columns: layout.columns.map((column, at) => (at === index ? { ...column, ...change } : column)) });
  const text = layout.file !== 'XLSX';
  const words = layout.currencyWords ?? [];
  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <LabeledField label="版式名称" required>
          <input className={selectClass} value={layout.name} disabled={locked} onChange={(event) => set({ name: event.target.value })} />
        </LabeledField>
        <LabeledField label="文件" required>
          <select className={selectClass} value={layout.file} disabled={locked} onChange={(event) => set({ file: event.target.value as LayoutFile })}>
            <option value="XLSX">Excel 工作簿（xlsx）</option>
            <option value="CSV">CSV</option>
            <option value="TXT">TXT</option>
          </select>
        </LabeledField>
        <LabeledField label="日期写法" required>
          <select className={selectClass} value={layout.dateFormat} disabled={locked} onChange={(event) => set({ dateFormat: event.target.value as LayoutDateFormat })}>
            <option value="YYYY-MM-DD">2026-12-05</option>
            <option value="YYYY/M/D">2026/12/5</option>
            <option value="YYYYMMDD">20261205</option>
          </select>
        </LabeledField>
        <LabeledField label="分录号" required>
          <select className={selectClass} value={layout.entryFromZero ? '0' : '1'} disabled={locked} onChange={(event) => set({ entryFromZero: event.target.value === '0' })}>
            <option value="1">从 1 起</option>
            <option value="0">从 0 起</option>
          </select>
        </LabeledField>
        {text ? (
          <>
            <LabeledField label="文件编码" required>
              <select className={selectClass} value={layout.encoding ?? ''} disabled={locked} onChange={(event) => set({ encoding: (event.target.value || undefined) as LayoutEncoding | undefined })}>
                <option value="">请选择</option>
                <option value="GB18030">GB18030（兼容 GBK）</option>
                <option value="UTF-8">UTF-8</option>
              </select>
            </LabeledField>
            {layout.file === 'TXT' ? (
              <LabeledField label="分隔符" required>
                <select className={selectClass} value={layout.separator ?? ''} disabled={locked} onChange={(event) => set({ separator: (event.target.value || undefined) as LayoutSeparator | undefined })}>
                  <option value="">请选择</option>
                  <option value="COMMA">逗号</option>
                  <option value="TAB">制表符</option>
                </select>
              </LabeledField>
            ) : null}
            <LabeledField label="首行内容">
              <input className={selectClass} value={layout.preamble ?? ''} placeholder="没有就留空" disabled={locked} onChange={(event) => set({ preamble: event.target.value })} />
            </LabeledField>
            <label className="flex items-center gap-2 self-end pb-2 type-body text-idpxyz-text">
              <input type="checkbox" checked={layout.headerless ?? false} disabled={locked} onChange={(event) => set({ headerless: event.target.checked })} />
              不写表头那一行
            </label>
          </>
        ) : (
          <LabeledField label="工作表名">
            <input className={selectClass} value={layout.sheet ?? ''} placeholder="凭证" disabled={locked} onChange={(event) => set({ sheet: event.target.value })} />
          </LabeledField>
        )}
      </div>

      <table className="w-full type-body">
        <thead>
          <tr>
            <th className={`${headCell} w-10`}>列</th>
            <th className={`${headCell} w-64`}>表头</th>
            <th className={headCell}>放哪一格</th>
            <th className="w-48" />
          </tr>
        </thead>
        <tbody>
          {layout.columns.map((column, index) => (
            <tr key={index} className="border-t border-idpxyz-border">
              <td className="py-1 pr-3 text-idpxyz-textMuted">{index + 1}</td>
              <td className="py-1 pr-3">
                <input className={selectClass} aria-label={`第 ${index + 1} 列表头`} value={column.header} disabled={locked} onChange={(event) => setColumn(index, { header: event.target.value })} />
              </td>
              <td className="py-1 pr-3">
                <div className="flex gap-2">
                  <select className={selectClass} aria-label={`第 ${index + 1} 列放哪一格`} value={column.field} disabled={locked} onChange={(event) => setColumn(index, { field: event.target.value as LayoutField })}>
                    {Object.entries(layoutFieldLabels).map(([field, label]) => (
                      <option key={field} value={field}>
                        {label}
                      </option>
                    ))}
                  </select>
                  {column.field === 'CONSTANT' ? (
                    <input
                      className={selectClass}
                      aria-label={`第 ${index + 1} 列固定内容`}
                      placeholder="每行都写的内容"
                      value={column.constant ?? ''}
                      disabled={locked}
                      onChange={(event) => setColumn(index, { constant: event.target.value })}
                    />
                  ) : null}
                </div>
              </td>
              <td className="whitespace-nowrap py-1 text-right">
                {locked ? null : (
                  <>
                    <Button type="button" variant="ghost" size="sm" aria-label={`第 ${index + 1} 列上移`} disabled={index === 0} onClick={() => set({ columns: movedColumns(layout.columns, index, -1) })}>
                      上移
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`第 ${index + 1} 列下移`}
                      disabled={index === layout.columns.length - 1}
                      onClick={() => set({ columns: movedColumns(layout.columns, index, 1) })}
                    >
                      下移
                    </Button>
                    <Remove locked={locked} what={`第 ${index + 1} 列`} onClick={() => set({ columns: layout.columns.filter((_, at) => at !== index) })} />
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <AddRow locked={locked} onClick={() => set({ columns: [...layout.columns, { header: '', field: 'BLANK' }] })}>
        加一列
      </AddRow>

      <div className="flex flex-col gap-2">
        <p className="type-body text-idpxyz-textMuted">币种在财务系统里不写三位代码时（如「人民币」「RMB」），在这里写它的叫法；没列的照代码写。</p>
        {words.map((row, index) => {
          const change = (next: Partial<typeof row>) => set({ currencyWords: words.map((item, at) => (at === index ? { ...item, ...next } : item)) });
          return (
            <div key={index} className="flex items-center gap-2">
              <Pick label={`第 ${index + 1} 行币种`} value={row.currency} options={currencies} empty="选币种" disabled={locked} onChange={(currency) => change({ currency })} />
              <input className={selectClass} aria-label={`第 ${index + 1} 行写法`} placeholder="如 人民币" value={row.word} disabled={locked} onChange={(event) => change({ word: event.target.value })} />
              <Remove locked={locked} what={`第 ${index + 1} 行`} onClick={() => set({ currencyWords: words.filter((_, at) => at !== index) })} />
            </div>
          );
        })}
        <AddRow locked={locked} onClick={() => set({ currencyWords: [...words, { currency: '', word: '' }] })}>
          加一种币的写法
        </AddRow>
      </div>
    </>
  );
}
