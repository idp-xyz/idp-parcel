import { useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { OperatorRefusalNote } from '../../components/states';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { fieldLabel, selectClass } from '../party/PublicationFormFields';
import { problemNote } from './presentation';
import {
  batchSummary,
  chargeCodeDraftProblems,
  chargeCodeRefusalText,
  libraryNameFill,
  librarySelectionDrafts,
  libraryView,
  normalizeChargeCode,
  registerChargeCode,
  registerChargeCodes,
  type ChargeCodeBatchResult,
  type ChargeCodeDraft,
  type ChargeCodeRegistrationAnswer,
} from './charge-codes';
import { chargeCodeLibrary } from '../../vocabulary/charge-code-library';
import { refreshChargeCodeCatalogue, useChargeCodeCatalogue } from './use-charge-code-catalogue';

const emptyDraft: ChargeCodeDraft = { chargeCode: '', name: '' };

/**
 * 「费用代码」签：价卡与仓储计费方案上的费用代码只在这里定义，编辑器、导入检查与结算的费用项目映射都只从这里选。登记挂登记册
 * 配置写；改名照同一个代码再登一次。
 */
export function ChargeCodesPanel({ mayWrite }: { mayWrite: boolean }) {
  const catalogue = useChargeCodeCatalogue();
  const [draft, setDraft] = useState<ChargeCodeDraft | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [picking, setPicking] = useState(false);
  return (
    <div className="flex-1 overflow-auto p-4">
      <div className="mx-auto flex max-w-5xl flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <p className="flex-1 type-body text-idpxyz-textMuted">
            价卡上每一笔费用用哪个代码、叫什么名字，在这里统一定义。新建价卡、导入价卡和结算的费用项目映射都只能选这里登过的代码。
          </p>
          <Button variant="outline" onClick={refreshChargeCodeCatalogue}>
            刷新
          </Button>
          {mayWrite ? (
            <Button
              variant="outline"
              onClick={() => {
                setDraft(null);
                setPicking(true);
              }}
            >
              从行业参考库添加
            </Button>
          ) : null}
          {mayWrite ? (
            <Button
              variant="default"
              className={primaryActionClass}
              onClick={() => {
                setPicking(false);
                setRenaming(false);
                setDraft(emptyDraft);
              }}
            >
              登记费用代码
            </Button>
          ) : null}
        </div>
        {picking ? <LibraryPicker onClose={() => setPicking(false)} /> : null}
        {draft !== null ? (
          <RegistrationForm key={`${renaming}-${draft.chargeCode}`} initial={draft} renaming={renaming} onClose={() => setDraft(null)} />
        ) : null}
        {!catalogue.loaded ? (
          <p className="type-body text-idpxyz-textMuted">正在读取…</p>
        ) : catalogue.entries.length === 0 ? (
          <p className="rounded border border-idpxyz-border p-4 type-body text-idpxyz-textMuted">
            还没有登记任何费用代码。{mayWrite ? '点「从行业参考库添加」勾选要用的，或点「登记费用代码」自己定义。' : ''}
          </p>
        ) : (
          <table className="w-full type-body">
            <thead className="text-left text-idpxyz-textMuted">
              <tr>
                <th className="py-1 pr-3 font-normal">代码</th>
                <th className="py-1 pr-3 font-normal">名称</th>
                <th className="py-1 pr-3 font-normal">版次</th>
                <th className="py-1 pr-3 font-normal">登记时间</th>
                <th className="py-1 pr-3 font-normal" />
              </tr>
            </thead>
            <tbody>
              {catalogue.entries.map((entry) => (
                <tr key={entry.chargeCode} className="border-t border-idpxyz-border">
                  <td className="py-1.5 pr-3 font-mono">{entry.chargeCode}</td>
                  <td className="py-1.5 pr-3">
                    {entry.name ?? <span className="text-idpxyz-textMuted">还没起名</span>}
                    {entry.builtIn ? <span className="ml-2 type-caption text-idpxyz-breadcrumb">内置：价卡设了总价下限或上限时由系统补这一行</span> : null}
                  </td>
                  <td className="py-1.5 pr-3">{entry.revision ?? '—'}</td>
                  <td className="py-1.5 pr-3">{entry.registeredAt ? formatInstant(entry.registeredAt) : '—'}</td>
                  <td className="py-1.5 pr-3 text-right">
                    {mayWrite ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setRenaming(true);
                          setDraft({ chargeCode: entry.chargeCode, name: entry.name ?? '' });
                        }}
                      >
                        {entry.name ? '改名' : '起名'}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function RegistrationForm({ initial, renaming, onClose }: { initial: ChargeCodeDraft; renaming: boolean; onClose: () => void }) {
  const catalogue = useChargeCodeCatalogue();
  const [draft, setDraft] = useState<ChargeCodeDraft>(initial);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<ChargeCodeRegistrationAnswer> | null>(null);
  const problems = chargeCodeDraftProblems(draft);
  const registered = new Set(catalogue.entries.map((entry) => entry.chargeCode));
  const libraryCodes = renaming ? [] : chargeCodeLibrary.flatMap((group) => group.entries).filter((row) => !registered.has(row.code));
  const set = (change: Partial<ChargeCodeDraft>) => {
    setDraft((current) => ({ ...current, ...change }));
    setAnswer(null);
  };
  const submit = () => {
    if (problems.length > 0 || busy) return;
    setBusy(true);
    void registerChargeCode(draft).then((next) => {
      setBusy(false);
      setAnswer(next);
      if (next.kind === 'outcome' && next.body.outcome === 'REGISTERED') refreshChargeCodeCatalogue();
    });
  };
  return (
    <section className="flex flex-col gap-3 rounded border border-idpxyz-border bg-idpxyz-bg p-4" aria-label="登记费用代码">
      <h2 className="type-value font-medium text-idpxyz-textBright">{renaming ? `给 ${initial.chargeCode} 改名` : '登记费用代码'}</h2>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col">
          <span className={fieldLabel}>代码 *</span>
          <input
            className={`${selectClass} font-mono`}
            value={draft.chargeCode}
            disabled={renaming}
            placeholder="如 PEAK_SEASON_SURCHARGE"
            list="charge-code-library-codes"
            onChange={(event) => {
              const chargeCode = normalizeChargeCode(event.target.value);
              set({ chargeCode, name: libraryNameFill(draft, chargeCode) });
            }}
          />
          <datalist id="charge-code-library-codes">
            {libraryCodes.map((row) => (
              <option key={row.code} value={row.code}>
                {row.name}
              </option>
            ))}
          </datalist>
        </label>
        <label className="flex flex-col">
          <span className={fieldLabel}>名称 *</span>
          <input className={selectClass} value={draft.name} placeholder="账单和报价上显示的名字，如 旺季附加费" onChange={(event) => set({ name: event.target.value })} />
        </label>
      </div>
      <p className="type-body text-idpxyz-textMuted">
        {renaming
          ? '改名照同一个代码再登一次，追加一版，旧名称留在记录里。已经发布的价卡不变，下次改出新版时用新名称。'
          : '代码登过就不能删，也不能改写；名称以后可以改。打出行业参考库里的代码会带出参考名称。'}
      </p>
      {problems.length > 0 && (draft.chargeCode !== '' || draft.name !== '') ? (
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
        {answer ? <AnswerNote answer={answer} /> : null}
      </div>
    </section>
  );
}

function AnswerNote({ answer }: { answer: ApiResult<ChargeCodeRegistrationAnswer> }) {
  switch (answer.kind) {
    case 'outcome':
      return <p className="type-body text-idpxyz-text">{chargeCodeRefusalText(answer.body)}</p>;
    case 'loginRequired':
    case 'notGranted':
      return <OperatorRefusalNote kind={answer.kind} what="登记费用代码" />;
    case 'callerProblem':
      return (
        <p className="type-body text-idpxyz-danger">
          没有登记：{problemNote(answer.code)}
          {answer.detail ? `（${answer.detail}）` : ''}
        </p>
      );
    case 'unconfigured':
      return <p className="type-body text-idpxyz-danger">访问通道尚未配置，没有登记。</p>;
    case 'noAnswer':
      return <p className="type-body text-idpxyz-danger">这次没处理完，登没登上还不确定；稍后刷新确认。</p>;
    default:
      return <p className="type-body text-idpxyz-danger">连不上系统，没有登记。</p>;
  }
}

/**
 * 从行业参考代码库勾选、成批登记。参考库只是起点：没勾的不进目录，名称可以先改；登过的标出来、不能再勾（改名在目录表上）。
 * 代码登了不能删，所以登记前再确认一次，结果逐码列出。
 */
function LibraryPicker({ onClose }: { onClose: () => void }) {
  const catalogue = useChargeCodeCatalogue();
  const [keyword, setKeyword] = useState('');
  const [selected, setSelected] = useState<ReadonlyMap<string, string>>(new Map());
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [results, setResults] = useState<ChargeCodeBatchResult[] | null>(null);
  const groups = libraryView(catalogue, keyword);
  const drafts = librarySelectionDrafts(selected);
  const invalid = drafts.filter((draft) => chargeCodeDraftProblems(draft).length > 0);
  const busy = progress !== null;
  const toggle = (code: string, name: string, on: boolean) => {
    setResults(null);
    setConfirming(false);
    setSelected((current) => {
      const next = new Map(current);
      if (on) next.set(code, next.get(code) ?? name);
      else next.delete(code);
      return next;
    });
  };
  const rename = (code: string, name: string) => setSelected((current) => new Map(current).set(code, name));
  const submit = () => {
    setConfirming(false);
    setProgress(0);
    void registerChargeCodes(drafts, setProgress).then((done) => {
      setProgress(null);
      setResults(done);
      const failed = new Set(batchSummary(done).failed.map((item) => item.chargeCode));
      // 没登上的留着勾，改一改可以再登；登上的从勾选里拿掉。
      setSelected((current) => new Map([...current].filter(([code]) => failed.has(code))));
      refreshChargeCodeCatalogue();
    });
  };
  return (
    <section className="flex flex-col gap-3 rounded border border-idpxyz-border bg-idpxyz-bg p-4" aria-label="从行业参考库添加">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex flex-1 flex-col gap-1">
          <h2 className="type-value font-medium text-idpxyz-textBright">行业参考代码库</h2>
          <p className="type-body text-idpxyz-textMuted">
            按业务线整理的跨境物流常见收费与成本项目，随产品发布。勾选本公司实际要收或要付的，名称可以先改，再一次登记进目录；没勾的不会进目录。代码登记后不能删除，只能改名。
          </p>
        </div>
        <input
          className={`${selectClass} w-64`}
          value={keyword}
          placeholder="搜代码、名称或英文叫法"
          aria-label="搜索参考代码"
          onChange={(event) => setKeyword(event.target.value)}
        />
      </div>
      {groups.length === 0 ? <p className="type-body text-idpxyz-textMuted">参考库里没有含「{keyword.trim()}」的代码。</p> : null}
      {groups.map((group) => {
        const open = group.rows.filter((row) => row.registeredAs === undefined);
        const allOn = open.length > 0 && open.every((row) => selected.has(row.code));
        return (
          <fieldset key={group.id} className="flex flex-col gap-1 border-t border-idpxyz-border pt-2">
            <legend className="sr-only">{group.name}</legend>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 type-value font-medium text-idpxyz-textBright">
                <input
                  type="checkbox"
                  checked={allOn}
                  disabled={open.length === 0 || busy}
                  aria-label={`整组勾选：${group.name}`}
                  onChange={(event) => open.forEach((row) => toggle(row.code, row.name, event.target.checked))}
                />
                {group.name}
              </label>
              <span className="type-caption text-idpxyz-breadcrumb">
                已登记 {group.registeredCount} / 共 {group.total}
              </span>
              <span className="type-caption text-idpxyz-textMuted">{group.description}</span>
            </div>
            <table className="w-full type-body">
              <tbody>
                {group.rows.map((row) => {
                  const on = selected.has(row.code);
                  return (
                    <tr key={row.code} className="align-top">
                      <td className="w-6 py-1">
                        <input
                          type="checkbox"
                          checked={on || row.registeredAs !== undefined}
                          disabled={row.registeredAs !== undefined || busy}
                          aria-label={`勾选 ${row.code}`}
                          onChange={(event) => toggle(row.code, row.name, event.target.checked)}
                        />
                      </td>
                      <td className="w-72 py-1 pr-3 font-mono">{row.code}</td>
                      <td className="w-56 py-1 pr-3">
                        {row.registeredAs !== undefined ? (
                          <span className="text-idpxyz-textMuted">已登记：{row.registeredAs}</span>
                        ) : on ? (
                          <input
                            className={selectClass}
                            value={selected.get(row.code) ?? ''}
                            aria-label={`${row.code} 的名称`}
                            disabled={busy}
                            onChange={(event) => rename(row.code, event.target.value)}
                          />
                        ) : (
                          row.name
                        )}
                      </td>
                      <td className="py-1">
                        <span className="text-idpxyz-text">{row.term}</span>
                        <span className="ml-2 type-caption text-idpxyz-textMuted">{row.note}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </fieldset>
        );
      })}
      <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-idpxyz-border bg-idpxyz-bg pt-3">
        <span className="type-body text-idpxyz-text">已勾选 {drafts.length} 个</span>
        {invalid.length > 0 ? (
          <span className="type-body text-idpxyz-danger">名称不能为空、最多 40 个字：{invalid.map((draft) => draft.chargeCode).join('、')}</span>
        ) : null}
        {confirming ? (
          <>
            <span className="type-body text-idpxyz-text">将登记 {drafts.length} 个代码，登记后不能删除。</span>
            <Button variant="default" className={primaryActionClass} onClick={submit}>
              确认登记
            </Button>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              再看看
            </Button>
          </>
        ) : (
          <Button
            variant="default"
            className={primaryActionClass}
            disabled={drafts.length === 0 || invalid.length > 0 || busy}
            onClick={() => setConfirming(true)}
          >
            {busy ? `登记中… ${progress} / ${drafts.length}` : `登记所选（${drafts.length}）`}
          </Button>
        )}
        <Button variant="outline" disabled={busy} onClick={onClose}>
          收起
        </Button>
      </div>
      {results ? <BatchResultNote results={results} /> : null}
    </section>
  );
}

function BatchResultNote({ results }: { results: readonly ChargeCodeBatchResult[] }) {
  const summary = batchSummary(results);
  return (
    <div className="flex flex-col gap-1 type-body" role="status">
      {summary.registered.length > 0 ? <p className="text-idpxyz-text">已登记 {summary.registered.length} 个：{summary.registered.join('、')}</p> : null}
      {summary.unchanged.length > 0 ? <p className="text-idpxyz-textMuted">本来就是这个名称、没有变化：{summary.unchanged.join('、')}</p> : null}
      {summary.failed.length > 0 ? (
        <ul className="ml-4 list-disc text-idpxyz-danger">
          {summary.failed.map((item) => (
            <li key={item.chargeCode}>
              {item.chargeCode}：{item.reason}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
