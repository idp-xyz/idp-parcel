import { useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { OperatorRefusalNote } from '../../components/states';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { fieldLabel, selectClass } from '../party/PublicationFormFields';
import { problemNote } from './presentation';
import {
  chargeCodeDraftProblems,
  chargeCodeRefusalText,
  normalizeChargeCode,
  registerChargeCode,
  suggestedChargeCodes,
  type ChargeCodeDraft,
  type ChargeCodeRegistrationAnswer,
} from './charge-codes';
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
              variant="default"
              className={primaryActionClass}
              onClick={() => {
                setRenaming(false);
                setDraft(emptyDraft);
              }}
            >
              登记费用代码
            </Button>
          ) : null}
        </div>
        {draft !== null ? (
          <RegistrationForm key={`${renaming}-${draft.chargeCode}`} initial={draft} renaming={renaming} onClose={() => setDraft(null)} />
        ) : null}
        {!catalogue.loaded ? (
          <p className="type-body text-idpxyz-textMuted">正在读取…</p>
        ) : catalogue.entries.length === 0 ? (
          <p className="rounded border border-idpxyz-border p-4 type-body text-idpxyz-textMuted">
            还没有登记任何费用代码。{mayWrite ? '点「登记费用代码」，常用的可以直接选。' : ''}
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
  const suggestions = renaming ? [] : suggestedChargeCodes(catalogue);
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
      {suggestions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 type-body">
          <span className="text-idpxyz-breadcrumb">常用：</span>
          {suggestions.map((suggestion) => (
            <Button key={suggestion.code} variant="outline" size="sm" onClick={() => set({ chargeCode: suggestion.code, name: suggestion.name })}>
              {suggestion.name}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col">
          <span className={fieldLabel}>代码 *</span>
          <input
            className={`${selectClass} font-mono`}
            value={draft.chargeCode}
            disabled={renaming}
            placeholder="如 PEAK_SEASON_SURCHARGE"
            onChange={(event) => set({ chargeCode: normalizeChargeCode(event.target.value) })}
          />
        </label>
        <label className="flex flex-col">
          <span className={fieldLabel}>名称 *</span>
          <input className={selectClass} value={draft.name} placeholder="账单和报价上显示的名字，如 旺季附加费" onChange={(event) => set({ name: event.target.value })} />
        </label>
      </div>
      <p className="type-body text-idpxyz-textMuted">
        {renaming
          ? '改名照同一个代码再登一次，追加一版，旧名称留在记录里。已经发布的价卡不变，下次改出新版时用新名称。'
          : '代码登过就不能删，也不能改写；名称以后可以改。'}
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
