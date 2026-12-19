import { useCallback, useEffect, useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { OperatorRefusalNote } from '../../components/states';
import type { RegistrationResponseBody } from '../../components/registration';
import { moduleInfoById } from '../../navigation';
import { hashWithQueryValue } from '../../templates/address-query';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { fieldLabel, selectClass } from '../party/PublicationFormFields';
import { refreshChargeCodeCatalogue, useChargeCodeCatalogue } from '../pricing/use-charge-code-catalogue';
import { useMayWriteRegistry } from '../use-operator-grants';
import { listSettlementParameters, type SettlementParametersResponseBody } from './api';
import { feeItemAnswerText, feeItemDraftProblems, feeItemRows, normalizeFeeItem, registerFeeItem, type FeeItemDraft, type FeeItemRow } from './fee-items';
import { parameterCellText } from './parameters';
import { SETTLEMENT_PARAMETERS_TAB_PARAM } from './parameters-address';
import { refreshFeeItemNames } from './use-fee-item-names';

// 「账务 → 费用项目」（主责：财务）。费用项目是结算与经营核算用的费用归类：每个费用代码在「费用代码」页归入这里的一项，确认
// 条件、归属日、分摊规则按项登，经营结果按项归拢。它不是会计科目——科目在「会计科目」页，费用代码另选收入科目与成本科目。
const info = moduleInfoById['fee-items'];

const emptyDraft: FeeItemDraft = { feeItem: '', name: '' };
const confirmationHash = hashWithQueryValue('#/settlement-parameters', SETTLEMENT_PARAMETERS_TAB_PARAM, 'confirmation');

export function FeeItemsPage() {
  const catalogue = useChargeCodeCatalogue();
  const mayWrite = useMayWriteRegistry();
  const [answer, setAnswer] = useState<ApiResult<SettlementParametersResponseBody> | null>(null);
  const load = useCallback(() => {
    void listSettlementParameters().then(setAnswer);
  }, []);
  // 「在用」取目录此刻的在用数：进这一页就重读一次。
  useEffect(() => {
    refreshChargeCodeCatalogue();
    load();
  }, [load]);
  const [draft, setDraft] = useState<FeeItemDraft | null>(null);
  const [renaming, setRenaming] = useState(false);
  const rows = answer?.kind === 'outcome' ? feeItemRows(answer.body.rows, catalogue) : [];
  const gapped = rows.filter((row) => row.gaps.length > 0);
  return (
    <div className="flex-1 overflow-auto bg-idpxyz-editor p-4">
      <div className="mx-auto flex max-w-6xl flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-1 flex-col gap-1">
            <h1 className="type-value font-medium text-idpxyz-textBright">{info.title}</h1>
            <p className="type-body text-idpxyz-textMuted">
              本公司结算用的费用归类：每个费用代码在「费用代码」页归入这里的一项，确认条件、归属日和分摊规则按项登，经营结果按项归拢。记账用的会计科目在「会计科目」页。
            </p>
          </div>
          <Button
            variant="outline"
            onClick={() => {
              refreshChargeCodeCatalogue();
              load();
            }}
          >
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
              登记费用项目
            </Button>
          ) : null}
        </div>
        {!mayWrite ? <p className="type-body text-idpxyz-textMuted">登记费用项目要持有「登记册配置写」授予。</p> : null}
        {draft !== null ? (
          <FeeItemForm
            key={`${renaming}-${draft.feeItem}`}
            initial={draft}
            renaming={renaming}
            onClose={() => setDraft(null)}
            onRegistered={() => {
              refreshFeeItemNames();
              load();
            }}
          />
        ) : null}
        {answer === null ? (
          <p className="type-body text-idpxyz-textMuted">正在读取…</p>
        ) : answer.kind === 'loginRequired' || answer.kind === 'notGranted' ? (
          <OperatorRefusalNote kind={answer.kind} what="读费用项目" />
        ) : answer.kind !== 'outcome' ? (
          <p className="type-body text-idpxyz-danger">费用项目这次没有读到；稍后点「刷新」。</p>
        ) : rows.length === 0 ? (
          <p className="rounded border border-idpxyz-border p-4 type-body text-idpxyz-textMuted">
            还没有费用项目。{mayWrite ? '先登几项归类，例如运费、附加费、报关费，再到「费用代码」页把代码归进来。' : ''}
          </p>
        ) : (
          <>
            {gapped.length > 0 ? (
              <p className="type-body text-idpxyz-danger">
                有 {gapped.length} 个费用项目归入了在用的代码，却还缺确认条件或归属日：缺确认条件的费用确认不了，缺归属日的进不了账期。到
                <a className="mx-1 text-idpxyz-link hover:underline" href={confirmationHash}>
                  结算参数 › 确认与对账
                </a>
                补登。
              </p>
            ) : null}
            <table className="w-full type-body">
              <thead className="text-left text-idpxyz-textMuted">
                <tr>
                  <th className="py-1 pr-3 font-normal">编码</th>
                  <th className="py-1 pr-3 font-normal">名称</th>
                  <th className="py-1 pr-3 font-normal">归入的费用代码</th>
                  <th className="py-1 pr-3 font-normal">确认条件</th>
                  <th className="py-1 pr-3 font-normal">归属日</th>
                  <th className="py-1 pr-3 font-normal">分摊规则</th>
                  <th className="py-1 pr-3 font-normal">登记时间</th>
                  <th className="py-1 pr-3 font-normal" />
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.feeItem} className="border-t border-idpxyz-border align-top">
                    <td className="py-1.5 pr-3 font-mono">{row.feeItem}</td>
                    <td className="py-1.5 pr-3">{row.name ?? <span className="text-idpxyz-textMuted">还没起名</span>}</td>
                    <td className="py-1.5 pr-3">
                      <CodesCell row={row} />
                    </td>
                    <td className="py-1.5 pr-3">
                      <TermCell value={row.confirmation} field="required_basis_kind" missing={row.gaps.includes('确认条件')} />
                    </td>
                    <td className="py-1.5 pr-3">
                      <TermCell value={row.attribution} field="form" missing={row.gaps.includes('归属日')} />
                    </td>
                    <td className="py-1.5 pr-3 font-mono">{row.allocation ?? <span className="text-idpxyz-textMuted">—</span>}</td>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{row.registeredAt ? formatInstant(row.registeredAt) : '—'}</td>
                    <td className="py-1.5 pr-3 text-right">
                      {mayWrite ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setRenaming(true);
                            setDraft({ feeItem: row.feeItem, name: row.name ?? '' });
                          }}
                        >
                          {row.name ? '改名' : '起名'}
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </div>
  );
}

function CodesCell({ row }: { row: FeeItemRow }) {
  if (row.codes.length === 0) return <span className="text-idpxyz-textMuted">还没有代码归入</span>;
  return (
    <a className="text-idpxyz-link hover:underline" href={hashWithQueryValue('#/charge-codes', 'feeItem', row.feeItem)}>
      {row.codes.length} 个{row.codesInUse.length > 0 ? `（${row.codesInUse.length} 个在用）` : ''}
    </a>
  );
}

/** 按项登的一格：登了照词表显示；没登而有在用的码归入时标红，否则只是还没登。 */
function TermCell({ value, field, missing }: { value?: string; field: string; missing: boolean }) {
  if (value) return <>{parameterCellText(field, value)}</>;
  return missing ? <span className="text-idpxyz-danger">未登，在用的费用会停住</span> : <span className="text-idpxyz-textMuted">未登</span>;
}

function FeeItemForm({
  initial,
  renaming,
  onClose,
  onRegistered,
}: {
  initial: FeeItemDraft;
  renaming: boolean;
  onClose: () => void;
  onRegistered: () => void;
}) {
  const [draft, setDraft] = useState<FeeItemDraft>(initial);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<RegistrationResponseBody> | null>(null);
  const problems = feeItemDraftProblems(draft);
  const set = (change: Partial<FeeItemDraft>) => {
    setDraft((current) => ({ ...current, ...change }));
    setAnswer(null);
  };
  const submit = () => {
    if (problems.length > 0 || busy) return;
    setBusy(true);
    void registerFeeItem(draft).then((next) => {
      setBusy(false);
      setAnswer(next);
      if (next.kind === 'outcome' && next.body.outcome === 'REGISTERED') onRegistered();
    });
  };
  const failed = answer !== null && !(answer.kind === 'outcome' && (answer.body.outcome === 'REGISTERED' || answer.body.outcome === 'ALREADY_REGISTERED'));
  return (
    <section className="flex flex-col gap-3 rounded border border-idpxyz-border bg-idpxyz-bg p-4" aria-label="登记费用项目">
      <h2 className="type-value font-medium text-idpxyz-textBright">{renaming ? `给 ${initial.feeItem} 改名` : '登记费用项目'}</h2>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col">
          <span className={fieldLabel}>编码 *</span>
          <input
            className={`${selectClass} font-mono`}
            value={draft.feeItem}
            disabled={renaming}
            placeholder="如 FEE-FREIGHT"
            onChange={(event) => set({ feeItem: normalizeFeeItem(event.target.value) })}
          />
        </label>
        <label className="flex flex-col">
          <span className={fieldLabel}>名称 *</span>
          <input className={selectClass} value={draft.name} placeholder="各页显示的名字，如 运费" onChange={(event) => set({ name: event.target.value })} />
        </label>
      </div>
      <p className="type-body text-idpxyz-textMuted">
        {renaming
          ? '改名照同一个编码再登一次，追加一版，旧名称留在记录里；已归入的代码与按项登的参数不用动。'
          : '编码登过就不能删，也不能改写，要和本公司财务系统里的口径对得上；名称以后可以改。'}
      </p>
      {problems.length > 0 && (draft.feeItem !== '' || draft.name !== '') ? (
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
        {answer ? <p className={`type-body ${failed ? 'text-idpxyz-danger' : 'text-idpxyz-text'}`}>{feeItemAnswerText(answer)}</p> : null}
      </div>
    </section>
  );
}
