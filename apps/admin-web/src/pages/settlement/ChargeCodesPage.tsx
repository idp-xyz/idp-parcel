import { useTabViewState } from '../../templates/workspace-view-state';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { OperatorRefusalNote } from '../../components/states';
import { moduleInfoById } from '../../navigation';
import { hashQueryValue } from '../../templates/address-query';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { fieldLabel, selectClass } from '../party/PublicationFormFields';
import { problemNote as pricingProblemNote } from '../pricing/presentation';
import { refreshChargeCodeCatalogue, useChargeCodeCatalogue } from '../pricing/use-charge-code-catalogue';
import { useMayWriteRegistry } from '../use-operator-grants';
import { chargeCodeLibrary } from '../../vocabulary/charge-code-library';
import { listSettlementParameters, type SettlementParametersResponseBody } from './api';
import {
  allFeeItems,
  allGroups,
  FEE_ITEM_FILTER_PARAM,
  basisSuggestions,
  batchSummary,
  chargeCodeDraftProblems,
  chargeCodeGroupOptions,
  chargeCodeRefusalText,
  chargeCodeRows,
  chargeCodeStandingLabels,
  feeItemChoices,
  filterChargeCodeRows,
  inUseText,
  libraryNameFill,
  librarySelectionDrafts,
  libraryView,
  mappingBatchSummary,
  mappingDraftProblems,
  noChargeCodeFilter,
  normalizeChargeCode,
  registerChargeCode,
  registerChargeCodes,
  registerFeeItemMappings,
  standingCounts,
  type ChargeCodeBatchResult,
  type ChargeCodeDraft,
  type ChargeCodeFilter,
  type ChargeCodeRegistrationAnswer,
  type ChargeCodeRow,
  type ChargeCodeStanding,
  type MappingBatchResult,
  type MappingDraft,
} from './charge-codes';
import { feeItemWithCode } from './fee-item-names';
import {
  ledgerAccountChoices,
  ledgerAccountRows,
  ledgerBatchSummary,
  ledgerSideLabels,
  registerChargeCodeLedgerAccounts,
  type LedgerAccountRow,
  type LedgerBatchResult,
  type LedgerSide,
} from './ledger-accounts';
import { refreshFeeItemNames, useFeeItemNames } from './use-fee-item-names';

// 「账务 → 费用代码」（主责：财务）。费用代码是全公司收付费用的主数据：价卡、仓储计费方案上的每一笔费用用哪个码、叫什么、
// 收付各记哪个会计科目、归入哪个费用项目，都在这一页定。代码目录由计价保管（价卡登记时按它核码），科目与费用项目映射登在结算的
// 两本册上；页面把三边拼成一行。在用又没归类的码排最前、标红：在用的卡一出这笔费用，计费就停在映射不全。
const info = moduleInfoById['charge-codes'];

const emptyDraft: ChargeCodeDraft = { chargeCode: '', name: '' };
const emptyMapping: MappingDraft = { feeItem: '', basisRef: '' };
const feeItemsHash = '#/fee-items';
const ledgerAccountsHash = '#/ledger-accounts';
const standings: readonly (ChargeCodeStanding | 'all')[] = ['all', 'stalling', 'unmapped', 'mapped'];
// 表单格的样式默认占满一行；筛选栏与归入栏里的格要并排，各自给宽度。
const inlineField = selectClass.replace('w-full ', '');

export function ChargeCodesPage() {
  useFeeItemNames();
  const catalogue = useChargeCodeCatalogue();
  const mayWrite = useMayWriteRegistry();
  const [parameters, setParameters] = useState<ApiResult<SettlementParametersResponseBody> | null>(null);
  const loadParameters = useCallback(() => {
    void listSettlementParameters().then(setParameters);
  }, []);
  // 在用数随价卡的发布、截止与退役变：进这一页就重读一次目录，不用别的页早先读回的那一份。
  useEffect(() => {
    refreshChargeCodeCatalogue();
    loadParameters();
  }, [loadParameters]);
  const refresh = () => {
    refreshChargeCodeCatalogue();
    refreshFeeItemNames();
    loadParameters();
  };
  const parameterRows = parameters?.kind === 'outcome' ? parameters.body.rows : [];
  const mappingsLoaded = parameters?.kind === 'outcome';
  const rows = chargeCodeRows(catalogue, parameterRows, mappingsLoaded);
  // 从费用项目页点「归入的费用代码」过来，地址上带着那一项：照它筛。
  const feeItemOfAddress = () => hashQueryValue(window.location.hash, FEE_ITEM_FILTER_PARAM) || allFeeItems;
  const [filter, setFilter] = useTabViewState<ChargeCodeFilter>('ChargeCodesPage.filter', () => ({ ...noChargeCodeFilter, feeItem: feeItemOfAddress() }));
  useOwnAddressChange(() => setFilter((current) => ({ ...current, feeItem: feeItemOfAddress() })));
  const shown = filterChargeCodeRows(rows, filter, (code) => feeItemWithCode(code));
  const counts = standingCounts(rows);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [draft, setDraft] = useState<ChargeCodeDraft | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [picking, setPicking] = useState(false);
  const ledgerRows = ledgerAccountRows(parameterRows);
  const selectable = () => mayWrite && mappingsLoaded;
  const shownSelectable = shown.filter(selectable);
  const allShownOn = shownSelectable.length > 0 && shownSelectable.every((row) => selected.has(row.chargeCode));
  const toggle = (codes: readonly string[], on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      for (const code of codes) {
        if (on) next.add(code);
        else next.delete(code);
      }
      return next;
    });
  // 勾着的码按此刻的表排序交出。
  const selectedRows = rows.filter((row) => selected.has(row.chargeCode));

  return (
    <div className="flex-1 overflow-auto bg-idpxyz-editor p-4">
      <div className="mx-auto flex max-w-6xl flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-1 flex-col gap-1">
            <h1 className="type-value font-medium text-idpxyz-textBright">{info.title}</h1>
            <p className="type-body text-idpxyz-textMuted">
              全公司收付费用的代码、名称，每个代码收付各记哪个会计科目、归入哪个费用项目，都在这里统一定义。价卡、仓储计费方案和结算都只能选这里登过的代码。
            </p>
          </div>
          <Button variant="outline" onClick={refresh}>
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
        {!mayWrite ? <p className="type-body text-idpxyz-textMuted">登记代码、选会计科目和归入费用项目要持有「登记册配置写」授予。</p> : null}
        {picking ? <LibraryPicker onClose={() => setPicking(false)} /> : null}
        {draft !== null ? (
          <RegistrationForm key={`${renaming}-${draft.chargeCode}`} initial={draft} renaming={renaming} onClose={() => setDraft(null)} />
        ) : null}
        <MappingsReadNote answer={parameters} />
        {!catalogue.loaded ? (
          <p className="type-body text-idpxyz-textMuted">正在读取…</p>
        ) : catalogue.entries.length === 0 ? (
          <p className="rounded border border-idpxyz-border p-4 type-body text-idpxyz-textMuted">
            还没有登记任何费用代码。{mayWrite ? '点「从行业参考库添加」勾选要用的，或点「登记费用代码」自己定义。' : ''}
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="按归类状态筛">
              {standings.map((standing) => (
                <Button
                  key={standing}
                  size="sm"
                  variant={filter.standing === standing ? 'default' : 'outline'}
                  aria-pressed={filter.standing === standing}
                  className={standing === 'stalling' && counts.stalling > 0 && filter.standing !== standing ? 'text-idpxyz-danger' : undefined}
                  onClick={() => setFilter((current) => ({ ...current, standing }))}
                >
                  {standing === 'all' ? '全部' : chargeCodeStandingLabels[standing]}（{counts[standing]}）
                </Button>
              ))}
              <select
                className={`${inlineField} ml-auto w-48`}
                aria-label="按费用项目筛"
                value={filter.feeItem}
                onChange={(event) => setFilter((current) => ({ ...current, feeItem: event.target.value }))}
              >
                <option value={allFeeItems}>全部费用项目</option>
                {feeItemChoices(parameterRows).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <select
                className={`${inlineField} w-40`}
                aria-label="按科目筛"
                value={filter.ledger}
                onChange={(event) => setFilter((current) => ({ ...current, ledger: event.target.value as ChargeCodeFilter['ledger'] }))}
              >
                <option value="all">全部科目状态</option>
                <option value="income-missing">收入科目未设</option>
                <option value="cost-missing">成本科目未设</option>
              </select>
              <select
                className={`${inlineField} w-56`}
                aria-label="按参考库分组筛"
                value={filter.group}
                onChange={(event) => setFilter((current) => ({ ...current, group: event.target.value }))}
              >
                <option value={allGroups}>全部分组</option>
                {chargeCodeGroupOptions(rows).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <input
                className={`${inlineField} w-64`}
                value={filter.keyword}
                placeholder="搜代码、名称、英文叫法或费用项目"
                aria-label="搜索费用代码"
                onChange={(event) => setFilter((current) => ({ ...current, keyword: event.target.value }))}
              />
            </div>
            {counts.stalling > 0 ? (
              <p className="type-body text-idpxyz-danger">
                有 {counts.stalling} 个代码正被在用的价卡或仓储计费方案使用，却还没归入费用项目：这些费用一算出来，计费就会停在映射不全。先给它们归类。
              </p>
            ) : null}
            {shown.length === 0 ? (
              <p className="type-body text-idpxyz-textMuted">没有符合条件的代码。</p>
            ) : (
              <table className="w-full type-body">
                <thead className="text-left text-idpxyz-textMuted">
                  <tr>
                    <th className="w-6 py-1 font-normal">
                      {shownSelectable.length > 0 ? (
                        <input
                          type="checkbox"
                          checked={allShownOn}
                          aria-label="勾选列出的全部代码"
                          onChange={(event) => toggle(shownSelectable.map((row) => row.chargeCode), event.target.checked)}
                        />
                      ) : null}
                    </th>
                    <th className="py-1 pr-3 font-normal">代码</th>
                    <th className="py-1 pr-3 font-normal">名称</th>
                    <th className="py-1 pr-3 font-normal">归入费用项目</th>
                    <th className="py-1 pr-3 font-normal">会计科目</th>
                    <th className="py-1 pr-3 font-normal">在用</th>
                    <th className="py-1 pr-3 font-normal">登记时间</th>
                    <th className="py-1 pr-3 font-normal" />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((row) => (
                    <tr key={row.chargeCode} className="border-t border-idpxyz-border align-top">
                      <td className="py-1.5">
                        {selectable() ? (
                          <input
                            type="checkbox"
                            checked={selected.has(row.chargeCode)}
                            aria-label={`勾选 ${row.chargeCode}`}
                            onChange={(event) => toggle([row.chargeCode], event.target.checked)}
                          />
                        ) : null}
                      </td>
                      <td className="py-1.5 pr-3 font-mono">{row.chargeCode}</td>
                      <td className="py-1.5 pr-3">
                        {row.record.name ?? <span className="text-idpxyz-textMuted">还没起名</span>}
                        {row.record.builtIn ? <span className="block type-caption text-idpxyz-breadcrumb">内置：价卡设了总价下限或上限时由系统补这一行</span> : null}
                      </td>
                      <td className="py-1.5 pr-3">
                        <FeeItemCell row={row} loaded={mappingsLoaded} />
                      </td>
                      <td className="py-1.5 pr-3">
                        <LedgerCell row={row} ledgerRows={ledgerRows} loaded={mappingsLoaded} />
                      </td>
                      <td className="py-1.5 pr-3 whitespace-nowrap">{inUseText(row) || <span className="text-idpxyz-textMuted">—</span>}</td>
                      <td className="py-1.5 pr-3 whitespace-nowrap">{row.record.registeredAt ? formatInstant(row.record.registeredAt) : '—'}</td>
                      <td className="py-1.5 pr-3 text-right">
                        {mayWrite ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setPicking(false);
                              setRenaming(true);
                              setDraft({ chargeCode: row.chargeCode, name: row.record.name ?? '' });
                            }}
                          >
                            {row.record.name ? '改名' : '起名'}
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {selectedRows.length > 0 ? (
              <SelectionBar
                rows={selectedRows}
                ledgerRows={ledgerRows}
                parameterRows={parameterRows}
                onClear={() => setSelected(new Set())}
                onDone={(failed) => {
                  // 没办成的留着勾，改一改可以再交；办成了的从勾选里拿掉。
                  setSelected(new Set(failed));
                  loadParameters();
                }}
              />
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

function FeeItemCell({ row, loaded }: { row: ChargeCodeRow; loaded: boolean }) {
  if (!loaded) return <span className="text-idpxyz-textMuted">—</span>;
  if (row.feeItem)
    return (
      <>
        {feeItemWithCode(row.feeItem)}
        {row.basisRef ? <span className="block type-caption text-idpxyz-textMuted">依据 {row.basisRef}</span> : null}
      </>
    );
  if (row.standing === 'stalling') return <span className="text-idpxyz-danger">未归类：在用的卡一出这笔费用，计费就停住</span>;
  return <span className="text-idpxyz-textMuted">未归类</span>;
}

/** 映射册读不回时说清楚：归类一栏这时不判，不把没读到当成没归类。 */
function MappingsReadNote({ answer }: { answer: ApiResult<SettlementParametersResponseBody> | null }) {
  if (answer === null || answer.kind === 'outcome') return null;
  if (answer.kind === 'loginRequired' || answer.kind === 'notGranted') return <OperatorRefusalNote kind={answer.kind} what="读费用项目映射" />;
  return <p className="type-body text-idpxyz-danger">费用项目映射这次没有读到，归入一栏暂不显示；稍后点「刷新」。</p>;
}

function LedgerCell({ row, ledgerRows, loaded }: { row: ChargeCodeRow; ledgerRows: readonly LedgerAccountRow[]; loaded: boolean }) {
  if (!loaded) return <span className="text-idpxyz-textMuted">—</span>;
  const line = (side: LedgerSide, code?: string) => {
    const word = side === 'INCOME' ? '收' : '付';
    if (!code) return <span className="block text-idpxyz-textMuted">{word} 未设</span>;
    const account = ledgerRows.find((candidate) => candidate.code === code);
    // 选过之后科目被停用或又设了明细，凭证就记不上去：标出来，让人改选到在用的末级科目。
    const stale = !account ? '' : !account.active ? '（已停用，改选）' : account.childCount > 0 ? '（下面又设了明细，改选到末级）' : '';
    return (
      <span className={`block ${stale ? 'text-idpxyz-danger' : ''}`}>
        {word} <span className="font-mono">{code}</span> {account?.name ?? ''}
        {stale}
      </span>
    );
  };
  return (
    <>
      {line('INCOME', row.incomeAccount)}
      {line('COST', row.costAccount)}
    </>
  );
}

type SelectionAction = 'fee-item' | LedgerSide;

/**
 * 勾选之后的那条栏：成批归入一个费用项目，或成批给一头选同一个科目。归入登了就不改（改了会让已形成的费用与册上说法对不上），
 * 已归类的码跳过；科目可以改选，改选追加一版、之后生成的凭证用新科目。交之前都再确认一次，结果逐码列出。
 */
function SelectionBar({
  rows,
  ledgerRows,
  parameterRows,
  onClear,
  onDone,
}: {
  rows: readonly ChargeCodeRow[];
  ledgerRows: readonly LedgerAccountRow[];
  parameterRows: SettlementParametersResponseBody['rows'];
  onClear: () => void;
  onDone: (failed: string[]) => void;
}) {
  const unmapped = rows.filter((row) => row.standing !== 'mapped').map((row) => row.chargeCode);
  const [action, setAction] = useState<SelectionAction>(unmapped.length > 0 ? 'fee-item' : 'INCOME');
  return (
    <section className="sticky bottom-0 flex flex-col gap-2 rounded border border-idpxyz-border bg-idpxyz-bg p-3" aria-label="成批设置">
      <div className="flex flex-wrap items-center gap-3">
        <span className="type-body text-idpxyz-text">已勾选 {rows.length} 个代码，</span>
        <div className="flex gap-1" role="radiogroup" aria-label="成批做哪件事">
          {(['fee-item', 'INCOME', 'COST'] as const).map((value) => (
            <Button key={value} size="sm" variant={action === value ? 'default' : 'outline'} aria-pressed={action === value} onClick={() => setAction(value)}>
              {value === 'fee-item' ? '归入费用项目' : `设${ledgerSideLabels[value]}`}
            </Button>
          ))}
        </div>
        <Button variant="outline" size="sm" className="ml-auto" onClick={onClear}>
          取消勾选
        </Button>
      </div>
      {action === 'fee-item' ? (
        <MappingForm key="fee-item" codes={unmapped} skipped={rows.length - unmapped.length} parameterRows={parameterRows} onDone={onDone} />
      ) : (
        <LedgerForm key={action} side={action} codes={rows.map((row) => row.chargeCode)} ledgerRows={ledgerRows} onDone={onDone} />
      )}
    </section>
  );
}

function MappingForm({
  codes,
  skipped,
  parameterRows,
  onDone,
}: {
  codes: readonly string[];
  skipped: number;
  parameterRows: SettlementParametersResponseBody['rows'];
  onDone: (failed: string[]) => void;
}) {
  const [mapping, setMapping] = useState<MappingDraft>(emptyMapping);
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [results, setResults] = useState<MappingBatchResult[] | null>(null);
  const choices = feeItemChoices(parameterRows);
  const problems = mappingDraftProblems(mapping);
  const busy = progress !== null;
  const chosen = choices.find((choice) => choice.value === mapping.feeItem)?.label ?? mapping.feeItem;
  const set = (change: Partial<MappingDraft>) => {
    setMapping((current) => ({ ...current, ...change }));
    setConfirming(false);
    setResults(null);
  };
  const submit = () => {
    setConfirming(false);
    setProgress(0);
    void registerFeeItemMappings(codes, mapping, setProgress).then((done) => {
      setProgress(null);
      setResults(done);
      onDone(mappingBatchSummary(done).failed.map((item) => item.chargeCode));
    });
  };
  if (choices.length === 0)
    return (
      <p className="type-body text-idpxyz-text">
        还没有费用项目，归不了类。先到
        <a className="mx-1 text-idpxyz-link hover:underline" href={feeItemsHash}>
          账务 › 费用项目
        </a>
        登几项归类，再回来归入。
      </p>
    );
  if (codes.length === 0 && results === null)
    return <p className="type-body text-idpxyz-textMuted">勾选的代码都已归类；归入登了不改。</p>;
  return (
    <>
      <div className="flex flex-wrap items-end gap-3">
        <span className="type-body text-idpxyz-text">
          {skipped > 0 ? `其中 ${skipped} 个已归类、跳过，` : ''}把 {codes.length} 个归入
        </span>
        <label className="flex flex-col">
          <span className={fieldLabel}>费用项目 *</span>
          <select className={`${inlineField} w-56`} value={mapping.feeItem} disabled={busy} onChange={(event) => set({ feeItem: event.target.value })}>
            <option value="">选一个费用项目</option>
            {choices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col">
          <span className={fieldLabel}>依据 *</span>
          <input
            className={`${inlineField} w-56`}
            value={mapping.basisRef}
            disabled={busy}
            list="fee-item-mapping-basis"
            placeholder="财务制度或审批单的编号"
            onChange={(event) => set({ basisRef: event.target.value })}
          />
          <datalist id="fee-item-mapping-basis">
            {basisSuggestions(parameterRows).map((basis) => (
              <option key={basis} value={basis} />
            ))}
          </datalist>
        </label>
        {confirming ? (
          <>
            <span className="type-body text-idpxyz-text">
              将把 {codes.length} 个代码归入「{chosen}」，归入后不能改。
            </span>
            <Button variant="default" className={primaryActionClass} onClick={submit}>
              确认归入
            </Button>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              再看看
            </Button>
          </>
        ) : (
          <Button variant="default" className={primaryActionClass} disabled={problems.length > 0 || busy || codes.length === 0} onClick={() => setConfirming(true)}>
            {busy ? `归入中… ${progress} / ${codes.length}` : `归入（${codes.length}）`}
          </Button>
        )}
      </div>
      {results ? <MappingResultNote results={results} /> : null}
    </>
  );
}

function LedgerForm({
  side,
  codes,
  ledgerRows,
  onDone,
}: {
  side: LedgerSide;
  codes: readonly string[];
  ledgerRows: readonly LedgerAccountRow[];
  onDone: (failed: string[]) => void;
}) {
  const [account, setAccount] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [results, setResults] = useState<LedgerBatchResult[] | null>(null);
  const choices = ledgerAccountChoices(ledgerRows, side);
  const busy = progress !== null;
  const chosen = choices.find((choice) => choice.value === account)?.label ?? account;
  const submit = () => {
    setConfirming(false);
    setProgress(0);
    void registerChargeCodeLedgerAccounts(codes, side, account, setProgress).then((done) => {
      setProgress(null);
      setResults(done);
      onDone(ledgerBatchSummary(done).failed.map((item) => item.subject));
    });
  };
  if (choices.length === 0)
    return (
      <p className="type-body text-idpxyz-text">
        还没有可作{ledgerSideLabels[side]}的末级科目。先到
        <a className="mx-1 text-idpxyz-link hover:underline" href={ledgerAccountsHash}>
          账务 › 会计科目
        </a>
        照本公司财务系统登科目，再回来选。
      </p>
    );
  return (
    <>
      <div className="flex flex-wrap items-end gap-3">
        <span className="type-body text-idpxyz-text">把 {codes.length} 个代码的{ledgerSideLabels[side]}设为</span>
        <label className="flex flex-col">
          <span className={fieldLabel}>{ledgerSideLabels[side]} *</span>
          <select
            className={`${inlineField} w-80`}
            value={account}
            disabled={busy}
            onChange={(event) => {
              setAccount(event.target.value);
              setConfirming(false);
              setResults(null);
            }}
          >
            <option value="">选一个末级科目</option>
            {choices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        </label>
        {confirming ? (
          <>
            <span className="type-body text-idpxyz-text">
              将把 {codes.length} 个代码的{ledgerSideLabels[side]}设为「{chosen}」。以后改选追加一版，已导出的凭证不变。
            </span>
            <Button variant="default" className={primaryActionClass} onClick={submit}>
              确认设置
            </Button>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              再看看
            </Button>
          </>
        ) : (
          <Button variant="default" className={primaryActionClass} disabled={account === '' || busy} onClick={() => setConfirming(true)}>
            {busy ? `设置中… ${progress} / ${codes.length}` : `设置（${codes.length}）`}
          </Button>
        )}
      </div>
      {results ? <LedgerResultNote results={results} /> : null}
    </>
  );
}

function LedgerResultNote({ results }: { results: readonly LedgerBatchResult[] }) {
  const summary = ledgerBatchSummary(results);
  return (
    <div className="flex flex-col gap-1 type-body" role="status">
      {summary.done.length > 0 ? <p className="text-idpxyz-text">已设置 {summary.done.length} 个：{summary.done.join('、')}</p> : null}
      {summary.unchanged.length > 0 ? <p className="text-idpxyz-textMuted">本来就是这个科目：{summary.unchanged.join('、')}</p> : null}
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

function MappingResultNote({ results }: { results: readonly MappingBatchResult[] }) {
  const summary = mappingBatchSummary(results);
  return (
    <div className="flex flex-col gap-1 type-body" role="status">
      {summary.mapped.length > 0 ? <p className="text-idpxyz-text">已归入 {summary.mapped.length} 个：{summary.mapped.join('、')}</p> : null}
      {summary.unchanged.length > 0 ? <p className="text-idpxyz-textMuted">本来就归在这一项：{summary.unchanged.join('、')}</p> : null}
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
          没有登记：{pricingProblemNote(answer.code)}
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
          className={`${inlineField} w-64`}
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
