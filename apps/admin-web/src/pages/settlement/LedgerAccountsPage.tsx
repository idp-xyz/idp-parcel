import { useTabViewState } from '../../templates/workspace-view-state';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { OperatorRefusalNote } from '../../components/states';
import type { RegistrationResponseBody } from '../../components/registration';
import { moduleInfoById } from '../../navigation';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { fieldLabel, selectClass } from '../party/PublicationFormFields';
import { useMayWriteRegistry } from '../use-operator-grants';
import {
  balanceDirectionLabels,
  ledgerAccountCategoryLabels,
  ledgerAccountTemplates,
  type LedgerAccountCategory,
  type LedgerAccountTemplate,
} from '../../vocabulary/ledger-account-templates';
import { listSettlementParameters, type SettlementParametersResponseBody } from './api';
import {
  adoptTemplateEntries,
  ledgerAccountDraftProblems,
  ledgerAccountRows,
  ledgerAnswerText,
  ledgerBatchSummary,
  ledgerSideLabels,
  registerLedgerAccount,
  reviseLedgerAccount,
  templatePlan,
  toggleTemplateEntry,
  type LedgerAccountDraft,
  type LedgerAccountRow,
  type LedgerBatchResult,
} from './ledger-accounts';

// 「账务 → 会计科目」（主责：财务）。照本公司财务系统里的科目登：编码、名称、类别、余额方向与上级。产品不记账、不算余额，科目只
// 用来给每个费用代码选收入科目与成本科目，往后由结算事实生成凭证导进财务系统——所以编码要与财务系统里的一字不差。两套准则的
// 参考模板随产品发布，勾选采用后照财务系统改。
const info = moduleInfoById['ledger-accounts'];

const inlineField = selectClass.replace('w-full ', '');
const categories = Object.keys(ledgerAccountCategoryLabels) as LedgerAccountCategory[];

type FormState = { mode: 'top' } | { mode: 'child'; parent: LedgerAccountRow } | { mode: 'rename'; row: LedgerAccountRow };

export function LedgerAccountsPage() {
  const mayWrite = useMayWriteRegistry();
  const [answer, setAnswer] = useState<ApiResult<SettlementParametersResponseBody> | null>(null);
  const load = useCallback(() => {
    void listSettlementParameters().then(setAnswer);
  }, []);
  useEffect(load, [load]);
  const rows = answer?.kind === 'outcome' ? ledgerAccountRows(answer.body.rows) : [];
  const [form, setForm] = useState<FormState | null>(null);
  const [picking, setPicking] = useState(false);
  const [category, setCategory] = useTabViewState<LedgerAccountCategory | 'all'>('LedgerAccountsPage.category', 'all');
  const [showInactive, setShowInactive] = useTabViewState('LedgerAccountsPage.showInactive', false);
  const [keyword, setKeyword] = useTabViewState('LedgerAccountsPage.keyword', '');
  const [stopping, setStopping] = useState<string | null>(null);
  const [rowAnswer, setRowAnswer] = useState<{ code: string; text: string; failed: boolean } | null>(null);
  const needle = keyword.trim().toLowerCase();
  const shown = rows.filter(
    (row) =>
      (category === 'all' || row.category === category) &&
      (showInactive || row.active) &&
      (needle === '' || row.code.includes(needle) || row.fullName.toLowerCase().includes(needle)),
  );
  const counted = (value: LedgerAccountCategory) => rows.filter((row) => row.category === value && (showInactive || row.active)).length;
  const revise = (row: LedgerAccountRow, active: boolean) => {
    setStopping(null);
    void reviseLedgerAccount(row, { active }).then((next) => {
      const failed = !(next.kind === 'outcome' && (next.body.outcome === 'REGISTERED' || next.body.outcome === 'ALREADY_REGISTERED'));
      setRowAnswer({ code: row.code, text: `${row.code}${active ? ' 启用' : ' 停用'}：${ledgerAnswerText(next)}`, failed });
      if (!failed) load();
    });
  };

  return (
    <div className="flex-1 overflow-auto bg-idpxyz-editor p-4">
      <div className="mx-auto flex max-w-6xl flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-1 flex-col gap-1">
            <h1 className="type-value font-medium text-idpxyz-textBright">{info.title}</h1>
            <p className="type-body text-idpxyz-textMuted">
              照本公司财务系统里的科目登，编码要一字不差，凭证才导得进去。这里只用来给费用代码选收入科目和成本科目，不记账、不算余额；总账仍在财务系统里。
            </p>
          </div>
          <Button variant="outline" onClick={load}>
            刷新
          </Button>
          {mayWrite ? (
            <Button
              variant="outline"
              onClick={() => {
                setForm(null);
                setPicking(true);
              }}
            >
              从准则模板采用
            </Button>
          ) : null}
          {mayWrite ? (
            <Button
              variant="default"
              className={primaryActionClass}
              onClick={() => {
                setPicking(false);
                setForm({ mode: 'top' });
              }}
            >
              新增一级科目
            </Button>
          ) : null}
        </div>
        {!mayWrite ? <p className="type-body text-idpxyz-textMuted">登记会计科目要持有「登记册配置写」授予。</p> : null}
        {picking ? (
          <TemplatePicker
            rows={rows}
            onClose={() => setPicking(false)}
            onDone={() => {
              load();
            }}
          />
        ) : null}
        {form !== null ? <LedgerAccountForm key={formKey(form)} form={form} rows={rows} onClose={() => setForm(null)} onRegistered={load} /> : null}
        {rowAnswer ? <p className={`type-body ${rowAnswer.failed ? 'text-idpxyz-danger' : 'text-idpxyz-text'}`}>{rowAnswer.text}</p> : null}
        {answer === null ? (
          <p className="type-body text-idpxyz-textMuted">正在读取…</p>
        ) : answer.kind === 'loginRequired' || answer.kind === 'notGranted' ? (
          <OperatorRefusalNote kind={answer.kind} what="读会计科目" />
        ) : answer.kind !== 'outcome' ? (
          <p className="type-body text-idpxyz-danger">会计科目这次没有读到；稍后点「刷新」。</p>
        ) : rows.length === 0 ? (
          <p className="rounded border border-idpxyz-border p-4 type-body text-idpxyz-textMuted">
            还没有会计科目。{mayWrite ? '点「从准则模板采用」按本公司执行的会计准则勾一套，再照财务系统改编码和名称；或者点「新增一级科目」逐个登。' : ''}
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="按科目类别筛">
              <Button size="sm" variant={category === 'all' ? 'default' : 'outline'} aria-pressed={category === 'all'} onClick={() => setCategory('all')}>
                全部（{rows.filter((row) => showInactive || row.active).length}）
              </Button>
              {categories
                .filter((value) => counted(value) > 0)
                .map((value) => (
                  <Button key={value} size="sm" variant={category === value ? 'default' : 'outline'} aria-pressed={category === value} onClick={() => setCategory(value)}>
                    {ledgerAccountCategoryLabels[value]}（{counted(value)}）
                  </Button>
                ))}
              <label className="ml-auto flex items-center gap-1 type-body text-idpxyz-text">
                <input type="checkbox" checked={showInactive} onChange={(event) => setShowInactive(event.target.checked)} />
                显示停用的
              </label>
              <input
                className={`${inlineField} w-64`}
                value={keyword}
                placeholder="搜编码或名称"
                aria-label="搜索会计科目"
                onChange={(event) => setKeyword(event.target.value)}
              />
            </div>
            {shown.length === 0 ? (
              <p className="type-body text-idpxyz-textMuted">没有符合条件的科目。</p>
            ) : (
              <table className="w-full type-body">
                <thead className="text-left text-idpxyz-textMuted">
                  <tr>
                    <th className="py-1 pr-3 font-normal">编码</th>
                    <th className="py-1 pr-3 font-normal">名称</th>
                    <th className="py-1 pr-3 font-normal">类别</th>
                    <th className="py-1 pr-3 font-normal">余额方向</th>
                    <th className="py-1 pr-3 font-normal">记在这里的费用代码</th>
                    <th className="py-1 pr-3 font-normal">登记时间</th>
                    <th className="py-1 pr-3 font-normal" />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((row) => (
                    <tr key={row.code} className={`border-t border-idpxyz-border align-top ${row.active ? '' : 'text-idpxyz-textMuted'}`}>
                      <td className="py-1.5 pr-3 font-mono" style={{ paddingLeft: `${row.level * 16}px` }}>
                        {row.code}
                      </td>
                      <td className="py-1.5 pr-3">
                        {row.name}
                        {!row.active ? <span className="ml-2 type-caption">已停用</span> : null}
                      </td>
                      <td className="py-1.5 pr-3">{ledgerAccountCategoryLabels[row.category]}</td>
                      <td className="py-1.5 pr-3">{balanceDirectionLabels[row.direction]}</td>
                      <td className="py-1.5 pr-3">
                        <ChargeCodesCell row={row} />
                      </td>
                      <td className="py-1.5 pr-3 whitespace-nowrap">{row.registeredAt ? formatInstant(row.registeredAt) : '—'}</td>
                      <td className="py-1.5 pr-3 whitespace-nowrap text-right">
                        {mayWrite ? (
                          stopping === row.code ? (
                            <>
                              <Button variant="ghost" size="sm" className="text-idpxyz-danger" onClick={() => revise(row, false)}>
                                确认停用
                              </Button>
                              <Button variant="ghost" size="sm" onClick={() => setStopping(null)}>
                                不停用
                              </Button>
                            </>
                          ) : (
                            <>
                              {row.active ? (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => {
                                    setPicking(false);
                                    setForm({ mode: 'child', parent: row });
                                  }}
                                >
                                  新增下级
                                </Button>
                              ) : null}
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  setPicking(false);
                                  setForm({ mode: 'rename', row });
                                }}
                              >
                                改名
                              </Button>
                              {row.active ? (
                                <Button variant="ghost" size="sm" onClick={() => setStopping(row.code)}>
                                  停用
                                </Button>
                              ) : (
                                <Button variant="ghost" size="sm" onClick={() => revise(row, true)}>
                                  启用
                                </Button>
                              )}
                            </>
                          )
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function formKey(form: FormState): string {
  return form.mode === 'top' ? 'top' : form.mode === 'child' ? `child-${form.parent.code}` : `rename-${form.row.code}`;
}

function ChargeCodesCell({ row }: { row: LedgerAccountRow }) {
  if (row.chargeCodes.length === 0) return <span className="text-idpxyz-textMuted">—</span>;
  const income = row.chargeCodes.filter((item) => item.side === 'INCOME').length;
  const cost = row.chargeCodes.length - income;
  const words = [income > 0 ? `作收入科目 ${income} 个` : '', cost > 0 ? `作成本科目 ${cost} 个` : ''].filter(Boolean).join('、');
  return <span title={row.chargeCodes.map((item) => `${item.chargeCode}（${ledgerSideLabels[item.side]}）`).join('、')}>{words}</span>;
}

function LedgerAccountForm({
  form,
  rows,
  onClose,
  onRegistered,
}: {
  form: FormState;
  rows: readonly LedgerAccountRow[];
  onClose: () => void;
  onRegistered: () => void;
}) {
  const initial: LedgerAccountDraft =
    form.mode === 'rename'
      ? { code: form.row.code, name: form.row.name, category: form.row.category, direction: form.row.direction, parent: form.row.parent ?? '' }
      : form.mode === 'child'
        ? { code: form.parent.code, name: '', category: form.parent.category, direction: form.parent.direction, parent: form.parent.code }
        : { code: '', name: '', category: 'PROFIT_LOSS', direction: 'CREDIT', parent: '' };
  const [draft, setDraft] = useState<LedgerAccountDraft>(initial);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<RegistrationResponseBody> | null>(null);
  const renaming = form.mode === 'rename';
  const problems = ledgerAccountDraftProblems(draft, rows, renaming);
  const set = (change: Partial<LedgerAccountDraft>) => {
    setDraft((current) => ({ ...current, ...change }));
    setAnswer(null);
  };
  const submit = () => {
    if (problems.length > 0 || busy) return;
    setBusy(true);
    const sent = form.mode === 'rename' ? reviseLedgerAccount(form.row, { name: draft.name }) : registerLedgerAccount(draft);
    void sent.then((next) => {
      setBusy(false);
      setAnswer(next);
      if (next.kind === 'outcome' && next.body.outcome === 'REGISTERED') onRegistered();
    });
  };
  const title =
    form.mode === 'rename' ? `给 ${form.row.code} 改名` : form.mode === 'child' ? `在 ${form.parent.code} ${form.parent.fullName} 下新增明细` : '新增一级科目';
  const failed = answer !== null && !(answer.kind === 'outcome' && (answer.body.outcome === 'REGISTERED' || answer.body.outcome === 'ALREADY_REGISTERED'));
  return (
    <section className="flex flex-col gap-3 rounded border border-idpxyz-border bg-idpxyz-bg p-4" aria-label="登记会计科目">
      <h2 className="type-value font-medium text-idpxyz-textBright">{title}</h2>
      <div className="grid grid-cols-4 gap-3">
        <label className="flex flex-col">
          <span className={fieldLabel}>编码 *</span>
          <input
            className={`${selectClass} font-mono`}
            value={draft.code}
            disabled={renaming}
            placeholder={form.mode === 'child' ? `${form.parent.code}01` : '如 6001'}
            onChange={(event) => set({ code: event.target.value.trim() })}
          />
        </label>
        <label className="flex flex-col">
          <span className={fieldLabel}>名称 *</span>
          <input className={selectClass} value={draft.name} placeholder="与财务系统里的一致" onChange={(event) => set({ name: event.target.value })} />
        </label>
        <label className="flex flex-col">
          <span className={fieldLabel}>类别 *</span>
          <select
            className={selectClass}
            value={draft.category}
            disabled={form.mode !== 'top'}
            onChange={(event) => set({ category: event.target.value as LedgerAccountCategory })}
          >
            {categories.map((value) => (
              <option key={value} value={value}>
                {ledgerAccountCategoryLabels[value]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col">
          <span className={fieldLabel}>余额方向 *</span>
          <select
            className={selectClass}
            value={draft.direction}
            disabled={renaming}
            onChange={(event) => set({ direction: event.target.value as LedgerAccountDraft['direction'] })}
          >
            <option value="DEBIT">借</option>
            <option value="CREDIT">贷</option>
          </select>
        </label>
      </div>
      <p className="type-body text-idpxyz-textMuted">
        {renaming
          ? '改名追加一版，费用代码选的科目不用动。编码、类别、余额方向和上级登了不改。'
          : form.mode === 'child'
            ? '明细科目的类别随上级；编码是上级编码后接 1 到 4 位数字，点可有可无，照财务系统的写法。'
            : '一级科目照会计准则附录的 4 位编号。编码、类别、余额方向登了就不改，名称以后可以改。'}
      </p>
      {problems.length > 0 && (draft.code !== initial.code || draft.name !== initial.name) ? (
        <ul className="ml-4 list-disc type-body text-idpxyz-textMuted">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center gap-3">
        <Button variant="default" className={primaryActionClass} disabled={problems.length > 0 || busy} onClick={submit}>
          {busy ? '登记中…' : '登记'}
        </Button>
        <Button variant="outline" onClick={onClose}>
          收起
        </Button>
        {answer ? <p className={`type-body ${failed ? 'text-idpxyz-danger' : 'text-idpxyz-text'}`}>{ledgerAnswerText(answer)}</p> : null}
      </div>
    </section>
  );
}

/** 从准则模板采用：选执行的准则，册上没有的科目默认勾上，勾明细连带上级；交之前再确认一次，结果逐个列出。 */
function TemplatePicker({ rows, onClose, onDone }: { rows: readonly LedgerAccountRow[]; onClose: () => void; onDone: () => void }) {
  const [templateId, setTemplateId] = useState<LedgerAccountTemplate['id'] | ''>('');
  const template = ledgerAccountTemplates.find((candidate) => candidate.id === templateId);
  const plan = template ? templatePlan(template, rows) : [];
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [results, setResults] = useState<LedgerBatchResult[] | null>(null);
  const busy = progress !== null;
  const choose = (id: LedgerAccountTemplate['id']) => {
    const chosen = ledgerAccountTemplates.find((candidate) => candidate.id === id);
    setTemplateId(id);
    setSelected(new Set(chosen ? templatePlan(chosen, rows).filter((item) => item.state === 'new').map((item) => item.entry.code) : []));
    setConfirming(false);
    setResults(null);
  };
  const picked = plan.filter((item) => selected.has(item.entry.code)).map((item) => item.entry);
  const submit = () => {
    setConfirming(false);
    setProgress(0);
    void adoptTemplateEntries(picked, setProgress).then((done) => {
      setProgress(null);
      setResults(done);
      setSelected(new Set(ledgerBatchSummary(done).failed.map((item) => item.subject)));
      onDone();
    });
  };
  return (
    <section className="flex flex-col gap-3 rounded border border-idpxyz-border bg-idpxyz-bg p-4" aria-label="从准则模板采用">
      <div className="flex items-center gap-3">
        <h2 className="flex-1 type-value font-medium text-idpxyz-textBright">从准则模板采用</h2>
        <Button variant="outline" disabled={busy} onClick={onClose}>
          收起
        </Button>
      </div>
      <p className="type-body text-idpxyz-textMuted">
        模板按会计准则附录的一级科目编号，只收结算对接用得到的科目和物流企业常见的明细，供参考。采用后照本公司财务系统改编码和名称；已登记的科目不会被改动。
      </p>
      <div className="flex flex-wrap gap-4" role="radiogroup" aria-label="本公司执行的会计准则">
        {ledgerAccountTemplates.map((candidate) => (
          <label key={candidate.id} className="flex max-w-md items-start gap-2 type-body text-idpxyz-text">
            <input type="radio" name="ledger-template" checked={templateId === candidate.id} disabled={busy} onChange={() => choose(candidate.id)} />
            <span>
              {candidate.label}
              <span className="block type-caption text-idpxyz-textMuted">{candidate.appliesTo}</span>
            </span>
          </label>
        ))}
      </div>
      {template ? (
        <>
          <table className="w-full type-body">
            <thead className="text-left text-idpxyz-textMuted">
              <tr>
                <th className="w-6 py-1 font-normal" />
                <th className="py-1 pr-3 font-normal">编码</th>
                <th className="py-1 pr-3 font-normal">名称</th>
                <th className="py-1 pr-3 font-normal">类别</th>
                <th className="py-1 pr-3 font-normal">方向</th>
                <th className="py-1 pr-3 font-normal">记什么</th>
              </tr>
            </thead>
            <tbody>
              {plan.map((item) => (
                <tr key={item.entry.code} className="border-t border-idpxyz-border align-top">
                  <td className="py-1">
                    {item.state === 'new' ? (
                      <input
                        type="checkbox"
                        checked={selected.has(item.entry.code)}
                        disabled={busy}
                        aria-label={`采用 ${item.entry.code}`}
                        onChange={() => setSelected((current) => toggleTemplateEntry(plan, current, item.entry.code))}
                      />
                    ) : null}
                  </td>
                  <td className="py-1 pr-3 font-mono" style={{ paddingLeft: item.entry.parent ? '16px' : undefined }}>
                    {item.entry.code}
                  </td>
                  <td className="py-1 pr-3">
                    {item.entry.name}
                    {item.state === 'present' ? <span className="ml-2 type-caption text-idpxyz-textMuted">已登记</span> : null}
                    {item.state === 'differs' ? <span className="ml-2 type-caption text-idpxyz-textMuted">已登记，{item.differences.join('、')}，不动</span> : null}
                  </td>
                  <td className="py-1 pr-3">{ledgerAccountCategoryLabels[item.entry.category]}</td>
                  <td className="py-1 pr-3">{balanceDirectionLabels[item.entry.direction]}</td>
                  <td className="py-1 pr-3 text-idpxyz-textMuted">{item.entry.note ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex flex-wrap items-center gap-3">
            {confirming ? (
              <>
                <span className="type-body text-idpxyz-text">将登记 {picked.length} 个科目。编码、类别和余额方向登了不改，名称以后可以改。</span>
                <Button variant="default" className={primaryActionClass} onClick={submit}>
                  确认登记
                </Button>
                <Button variant="outline" onClick={() => setConfirming(false)}>
                  再看看
                </Button>
              </>
            ) : (
              <Button variant="default" className={primaryActionClass} disabled={picked.length === 0 || busy} onClick={() => setConfirming(true)}>
                {busy ? `登记中… ${progress} / ${picked.length}` : `采用选中的 ${picked.length} 个科目`}
              </Button>
            )}
          </div>
          {results ? <BatchNote results={results} /> : null}
        </>
      ) : null}
    </section>
  );
}

function BatchNote({ results }: { results: readonly LedgerBatchResult[] }) {
  const summary = ledgerBatchSummary(results);
  return (
    <div className="flex flex-col gap-1 type-body" role="status">
      {summary.done.length > 0 ? <p className="text-idpxyz-text">已登记 {summary.done.length} 个：{summary.done.join('、')}</p> : null}
      {summary.unchanged.length > 0 ? <p className="text-idpxyz-textMuted">本来就是这样：{summary.unchanged.join('、')}</p> : null}
      {summary.failed.length > 0 ? (
        <ul className="ml-4 list-disc text-idpxyz-danger">
          {summary.failed.map((item) => (
            <li key={item.subject}>
              {item.subject}：{item.reason}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
