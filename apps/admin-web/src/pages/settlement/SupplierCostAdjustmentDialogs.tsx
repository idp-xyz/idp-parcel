import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { feedbackFor } from '../../components/action-feedback';
import { generateReadableId } from '../../components/guided-form/guided-forms';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneText } from '../../components/status-tone';
import { listCustomsCases, type DeclarationUnitBody } from '../customs/api';
import { useBrokerAgreements } from '../customs/use-broker-agreements';
import { formatInstant } from '../moment';
import { listBusinessParties, type BusinessPartyRecord } from '../party/api';
import { listCurrencies, type CurrencyRecord } from '../reference-data/api';
import { enableCurrenciesHint, selectableCurrencies } from '../reference-data/enabled-codes';
import { listSettlementParameters } from './api';
import { instantToLocalInput } from './dispute-forms';
import { formatMoney } from './ops-ui';
import { feeItemOptions, noParameterReferences } from './parameter-references';
import { rowsOfRegister, type SettlementParameterRow } from './parameters';
import { billCurrencyScale } from './supplier-bills';
import { SupplierPartyOptions } from './SupplierPartyOptions';
import {
  adjustmentDraftProblems,
  adjustmentKindLabels,
  adjustmentKinds,
  adjustmentNameOf,
  adjustmentPayloadOf,
  adjustmentRefusalText,
  adjustmentRegistered,
  adjustmentScopeText,
  customsFeeItemOf,
  draftTotalText,
  emptyAdjustmentDraft,
  isCarrierAdjustment,
  kindChanged,
  parcelsIn,
  registerSupplierCostAdjustment,
  scopeFor,
  SERVICE_FEE,
  sharedWithoutRule,
  withdrawSupplierCostAdjustment,
  CUSTOMS_FEE,
  MEASUREMENT_CORRECTION,
  SURCHARGE,
  type CostScope,
  type SupplierCostAdjustmentDraft,
  type SupplierCostAdjustmentRecord,
} from './supplier-cost-adjustments';
import { useFeeItemNames } from './use-fee-item-names';

const fieldClass =
  'w-full rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 py-1.5 type-body text-idpxyz-text focus:border-idpxyz-accent focus:outline-none';

function Field({ label, problem, hint, children, className }: { label: string; problem?: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={`block ${className ?? ''}`}>
      <span className="mb-0.5 block type-caption text-idpxyz-textMuted">{label}</span>
      {children}
      {hint ? <span className="mt-0.5 block type-caption text-idpxyz-breadcrumb">{hint}</span> : null}
      {problem ? <span className={`mt-0.5 block type-caption ${statusToneText.warning}`}>{problem}</span> : null}
    </label>
  );
}

function Choice({ name, checked, onChange, label, hint }: { name: string; checked: boolean; onChange: () => void; label: string; hint?: string }) {
  return (
    <label className="flex items-start gap-1.5">
      <input type="radio" className="mt-1 accent-idpxyz-accent" name={name} checked={checked} onChange={onChange} />
      <span>
        {label}
        {hint ? <span className="block type-caption text-idpxyz-breadcrumb">{hint}</span> : null}
      </span>
    </label>
  );
}

interface Catalogues {
  parties: BusinessPartyRecord[];
  currencies: CurrencyRecord[];
  /** null 是读不到结算参数：费用项目没有候选，也说不出有没有登分摊规则。 */
  parameters: SettlementParameterRow[] | null;
  problem: string | null;
}

/** 表单要的几本册各读一次。供应商与币种读不到就登不了，说出来；费用项目的候选读不到照样能手填。 */
function useCatalogues(): Catalogues | null {
  const [catalogues, setCatalogues] = useState<Catalogues | null>(null);
  useEffect(() => {
    let cancelled = false;
    void Promise.all([listBusinessParties(), listCurrencies(), listSettlementParameters()]).then(([parties, currencies, parameters]) => {
      if (cancelled) return;
      const failed = [
        parties.kind === 'outcome' ? null : `往来单位（${feedbackFor(parties, '读取').text}）`,
        currencies.kind === 'outcome' ? null : `币种（${feedbackFor(currencies, '读取').text}）`,
      ].filter((item): item is string => item !== null);
      setCatalogues({
        parties: parties.kind === 'outcome' ? parties.body.parties.filter((party) => !party.deactivatedAt) : [],
        currencies: currencies.kind === 'outcome' ? selectableCurrencies(currencies.body.currencies) : [],
        parameters: parameters.kind === 'outcome' ? parameters.body.rows : null,
        problem: failed.length > 0 ? `读不到${failed.join('、')}，这几格没法选。` : null,
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return catalogues;
}

/** 清关单目录头一页上的报关批次，给「报关批次」那一格作候选；读不到（只做财务的人可能看不到关务）就手填，批次在不在由服务端答。 */
function useDeclarationUnits(): readonly DeclarationUnitBody[] {
  const [units, setUnits] = useState<readonly DeclarationUnitBody[]>([]);
  useEffect(() => {
    let cancelled = false;
    void listCustomsCases({ pageSize: 200 }).then((answer) => {
      if (!cancelled && answer.kind === 'outcome') setUnits(answer.body.cases.flatMap((record) => record.units));
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return units;
}

const basisExample: Record<string, string> = {
  [SERVICE_FEE]: '例如：11 月仓租，照合同包月',
  [CUSTOMS_FEE]: '例如：一票一次，照报关行账单',
  [SURCHARGE]: '例如：住宅附加费，照承运商费率表',
  [MEASUREMENT_CORRECTION]: '例如：复称 1.8 kg，按 2 kg 档计',
};

const scopeChoices: readonly { value: CostScope; label: string; hint: string }[] = [
  { value: 'PARCELS', label: '指定的包裹', hint: '进这几件的毛利' },
  { value: 'DECLARATION', label: '一个报关批次', hint: '由这一批的各件分摊' },
  { value: 'NONE', label: '不分到包裹', hint: '整月仓租这类，只供核对账单' },
];

/**
 * 登记一笔人工成本。系统照协议算不出来、却真要付的钱在这里登：登了之后供应商账单的行能选它，审核通过即成应付。标识由系统起，
 * 表单开着时不变，断网再交落回同一笔。
 */
export function SupplierCostRegistrationDialog({
  declaration,
  onClose,
  onRegistered,
}: {
  /** 从报关批次指过来时带着的那一批。 */
  declaration: string;
  onClose: () => void;
  onRegistered: () => void;
}) {
  // 费用项目按目录上的名称显示：名表读回时重绘。
  useFeeItemNames();
  const { addToast } = useToast();
  const catalogues = useCatalogues();
  const units = useDeclarationUnits();
  const agreements = useBrokerAgreements();
  const [draft, setDraft] = useState<SupplierCostAdjustmentDraft>(() => {
    const blank = emptyAdjustmentDraft(generateReadableId('COST'));
    return declaration === '' ? blank : { ...blank, kind: CUSTOMS_FEE, scope: 'DECLARATION', declaration };
  });
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const set = (patch: Partial<SupplierCostAdjustmentDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setRefusal(null);
  };

  const parameters = catalogues?.parameters ?? null;
  const unit = units.find((candidate) => candidate.unit === draft.declaration.trim());
  // 报关费的供应商照这一批写的由谁报关带出来，费用项目照报关的成本触发带出来；人改过的不动。
  const broker = unit?.handling?.agreement === undefined ? undefined : agreements?.find((choice) => choice.agreement === unit.handling?.agreement)?.supplierId;
  const customsFeeItem = customsFeeItemOf(parameters ?? []);
  useEffect(() => {
    if (draft.kind !== CUSTOMS_FEE) return;
    setDraft((current) => ({ ...current, supplier: current.supplier || (broker ?? ''), feeItem: current.feeItem || customsFeeItem }));
  }, [draft.kind, broker, customsFeeItem]);

  const scale = billCurrencyScale(draft.currency);
  const problems = adjustmentDraftProblems(draft, scale, new Date());
  const shown = touched ? problems : {};
  const feeItems = useMemo(() => feeItemOptions({ ...noParameterReferences, rows: parameters ?? [] }), [parameters]);
  const ruled = useMemo(
    () => (parameters === null ? null : new Set(rowsOfRegister([...parameters], 'allocation-fee-item-rule').map((row) => row.fields.fee_item ?? ''))),
    [parameters],
  );
  const members = draft.scope === 'PARCELS' ? parcelsIn(draft.parcels).length : draft.scope === 'DECLARATION' ? (unit?.members.length ?? 0) : 0;
  const total = draftTotalText(draft, scale);
  const carrier = isCarrierAdjustment(draft.kind);

  const save = async () => {
    setTouched(true);
    if (scale === undefined || Object.keys(problems).length > 0) return;
    setBusy(true);
    const answer = await registerSupplierCostAdjustment(adjustmentPayloadOf(draft, scale));
    setBusy(false);
    if (answer.kind === 'outcome' && adjustmentRegistered(answer.body)) {
      addToast({ type: 'success', title: '已登记，登记供应商账单时可以选它了' });
      onRegistered();
      onClose();
      return;
    }
    setRefusal(answer.kind === 'outcome' ? adjustmentRefusalText(answer.body) : feedbackFor(answer, '登记').text);
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="lg" className="max-h-[90vh] overflow-y-auto">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>登记一笔成本</DialogTitle>
            <DialogDescription className="mt-1">
              系统照协议算不出来、但确实要付给供应商的钱，凭单据登一笔。登了之后登记供应商账单时可以选它，审核通过即成应付。
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="space-y-4 type-body leading-5 text-idpxyz-text">
          {catalogues === null ? (
            <p>正在读供应商、币种与费用项目…</p>
          ) : (
            <>
              {catalogues.problem ? <p className={statusToneText.warning}>{catalogues.problem}</p> : null}
              <fieldset>
                <legend className="mb-1 type-caption text-idpxyz-textMuted">是哪一种</legend>
                <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2">
                  {adjustmentKinds.map((kind) => (
                    <Choice
                      key={kind.value}
                      name="cost-kind"
                      checked={draft.kind === kind.value}
                      onChange={() => {
                        setDraft((current) => kindChanged(current, kind.value));
                        setRefusal(null);
                      }}
                      label={kind.label}
                      hint={kind.hint}
                    />
                  ))}
                </div>
              </fieldset>

              {draft.kind === SERVICE_FEE ? (
                <fieldset>
                  <legend className="mb-1 type-caption text-idpxyz-textMuted">算在哪里</legend>
                  <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-3">
                    {scopeChoices.map((scope) => (
                      <Choice
                        key={scope.value}
                        name="cost-scope"
                        checked={draft.scope === scope.value}
                        onChange={() => set({ scope: scopeFor(draft.kind, scope.value) })}
                        label={scope.label}
                        hint={scope.hint}
                      />
                    ))}
                  </div>
                </fieldset>
              ) : null}

              {draft.scope === 'PARCELS' ? (
                <Field
                  label={carrier ? '包裹号' : '包裹号（一行一个，逗号、空格隔开也认）'}
                  problem={shown.parcels}
                  hint={!carrier && members > 1 ? `共 ${members} 件` : undefined}
                >
                  {carrier ? (
                    <input className={`${fieldClass} font-mono`} value={draft.parcels} onChange={(event) => set({ parcels: event.target.value })} />
                  ) : (
                    <textarea className={`${fieldClass} font-mono`} rows={3} value={draft.parcels} onChange={(event) => set({ parcels: event.target.value })} />
                  )}
                </Field>
              ) : null}
              {draft.scope === 'DECLARATION' ? (
                <Field
                  label="报关批次"
                  problem={shown.declaration}
                  hint={unit ? `这一批 ${unit.members.length} 件` : draft.declaration.trim() === '' ? undefined : '近的批次里没有这个号，登记时会核对它在不在'}
                >
                  <input
                    className={`${fieldClass} font-mono`}
                    list="manual-cost-declarations"
                    value={draft.declaration}
                    onChange={(event) => set({ declaration: event.target.value })}
                  />
                  <datalist id="manual-cost-declarations">
                    {units.map((candidate) => (
                      <option key={candidate.unit} value={candidate.unit}>{`${candidate.members.length} 件 · ${formatInstant(candidate.formedAt)}`}</option>
                    ))}
                  </datalist>
                </Field>
              ) : null}

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <Field label="供应商" problem={shown.supplier}>
                  <select className={fieldClass} value={draft.supplier} onChange={(event) => set({ supplier: event.target.value })}>
                    <option value="">选一家</option>
                    <SupplierPartyOptions parties={catalogues.parties} />
                  </select>
                </Field>
                {carrier ? null : (
                  <Field label="服务是什么时候发生的" problem={shown.incurredLocal} hint={draft.scope === 'NONE' ? '整月的费用填那个月的最后一天' : undefined}>
                    <input
                      className={fieldClass}
                      type="datetime-local"
                      max={instantToLocalInput(new Date())}
                      value={draft.incurredLocal}
                      onChange={(event) => set({ incurredLocal: event.target.value })}
                    />
                  </Field>
                )}
                {/* 费用项目只在结算参数的目录上定义：目录读回了只能从中选，读不回照旧可填（登记口照样只收目录里的编码）。 */}
                {parameters !== null ? (
                  <Field
                    label="费用项目"
                    problem={shown.feeItem}
                    hint={feeItems.length === 0 ? '目录里还没有费用项目，先到结算参数「计费」签的「费用项目」登记' : undefined}
                  >
                    <select className={fieldClass} value={draft.feeItem} onChange={(event) => set({ feeItem: event.target.value })}>
                      <option value="">选一项</option>
                      {draft.feeItem !== '' && !feeItems.some((item) => item.value === draft.feeItem) ? (
                        <option value={draft.feeItem}>{draft.feeItem}（不在费用项目目录里）</option>
                      ) : null}
                      {feeItems.map((item) => (
                        <option key={item.value} value={item.value}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                ) : (
                  <Field label="费用项目" problem={shown.feeItem}>
                    <input className={`${fieldClass} font-mono`} value={draft.feeItem} onChange={(event) => set({ feeItem: event.target.value })} />
                  </Field>
                )}
                <Field label="币种" problem={shown.currency} hint={catalogues.currencies.length === 0 ? `没有可选的币种，${enableCurrenciesHint}` : undefined}>
                  <select className={fieldClass} value={draft.currency} onChange={(event) => set({ currency: event.target.value })}>
                    <option value="">选一种</option>
                    {catalogues.currencies.map((currency) => (
                      <option key={currency.code} value={currency.code}>
                        {currency.nameZh}（{currency.code}）
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              {sharedWithoutRule(members, draft.feeItem, ruled) ? (
                <p className={`type-caption ${statusToneText.warning}`}>
                  这一笔由 {members} 件分摊，而「{draft.feeItem.trim()}」还没登怎么分摊，登了之后这几件的毛利先出不来。到
                  <a className="text-idpxyz-link hover:underline" href="#/settlement-parameters?tab=operating">
                    「结算参数 › 经营口径 › 共享金额分摊规则」
                  </a>
                  登一条，毛利会自动补算。
                </p>
              ) : null}

              {carrier ? null : (
                <div className="flex flex-wrap gap-x-5 gap-y-1.5">
                  <Choice name="cost-pricing" checked={draft.pricing === 'AMOUNT'} onChange={() => set({ pricing: 'AMOUNT' })} label="直接填金额" />
                  <Choice name="cost-pricing" checked={draft.pricing === 'UNIT_PRICE'} onChange={() => set({ pricing: 'UNIT_PRICE' })} label="按数量乘单价算" />
                </div>
              )}
              {draft.pricing === 'AMOUNT' ? (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <Field label="金额" problem={shown.amount}>
                    <input className={`${fieldClass} font-mono`} inputMode="decimal" value={draft.amount} onChange={(event) => set({ amount: event.target.value })} />
                  </Field>
                  <Field label={carrier ? '承运商给的理由' : '怎么算出来的'} problem={shown.note} className="sm:col-span-2">
                    <input
                      className={fieldClass}
                      value={draft.note}
                      placeholder={basisExample[draft.kind]}
                      onChange={(event) => set({ note: event.target.value })}
                    />
                  </Field>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-3 gap-2.5">
                    <Field label="数量" problem={shown.quantity}>
                      <input className={`${fieldClass} font-mono`} inputMode="decimal" value={draft.quantity} onChange={(event) => set({ quantity: event.target.value })} />
                    </Field>
                    <Field label="单位" problem={shown.unit}>
                      <input className={fieldClass} value={draft.unit} placeholder="例如：板、小时、票" onChange={(event) => set({ unit: event.target.value })} />
                    </Field>
                    <Field label="单价" problem={shown.unitPrice} hint={total ?? undefined}>
                      <input className={`${fieldClass} font-mono`} inputMode="decimal" value={draft.unitPrice} onChange={(event) => set({ unitPrice: event.target.value })} />
                    </Field>
                  </div>
                  <Field label="补充说明（可不填）">
                    <input className={fieldClass} value={draft.note} onChange={(event) => set({ note: event.target.value })} />
                  </Field>
                </div>
              )}
              <Field label="凭哪份单据" problem={shown.original} hint="账单号、作业单号、通知编号，或原件存放的位置">
                <input className={fieldClass} value={draft.original} onChange={(event) => set({ original: event.target.value })} />
              </Field>
              {refusal ? (
                <p role="alert" className="text-idpxyz-danger">
                  {refusal}
                </p>
              ) : null}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button type="button" className={primaryActionClass} disabled={busy || catalogues === null} onClick={() => void save()}>
            {busy ? '登记中…' : '登记'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 撤下一笔：登错了，或供应商撤回了。已经凭它审核出应付的撤不下，服务端会答。 */
export function SupplierCostWithdrawalDialog({
  row,
  supplier,
  onClose,
  onWithdrawn,
}: {
  row: SupplierCostAdjustmentRecord;
  supplier: string;
  onClose: () => void;
  onWithdrawn: () => void;
}) {
  const { addToast } = useToast();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const withdraw = async () => {
    if (reason.trim() === '') return setProblem('写一句为什么撤下。');
    setBusy(true);
    const answer = await withdrawSupplierCostAdjustment(adjustmentNameOf(row.version), reason.trim());
    setBusy(false);
    if (answer.kind === 'outcome' && (answer.body.outcome === 'ADJUSTMENT_WITHDRAWN' || answer.body.outcome === 'ALREADY_WITHDRAWN')) {
      addToast({ type: 'success', title: '已撤下' });
      onWithdrawn();
      onClose();
      return;
    }
    setProblem(answer.kind === 'outcome' ? adjustmentRefusalText(answer.body) : feedbackFor(answer, '撤下').text);
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="md">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>撤下这一笔成本</DialogTitle>
            <DialogDescription className="mt-1">撤下之后供应商账单选不到它，落在包裹上的会从毛利里拿掉。记录留着，要改就撤下再登一笔。</DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="space-y-3 type-body leading-5 text-idpxyz-text">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-idpxyz-textMuted">供应商</dt>
            <dd>{supplier}</dd>
            <dt className="text-idpxyz-textMuted">费用</dt>
            <dd>
              {adjustmentKindLabels[row.kind] ?? row.kind} · {formatMoney(row.amountMinor, row.currency)}
            </dd>
            <dt className="text-idpxyz-textMuted">算在</dt>
            <dd className="break-all">{adjustmentScopeText(row)}</dd>
          </dl>
          <Field label="为什么撤下" problem={problem ?? undefined}>
            <input
              className={fieldClass}
              value={reason}
              placeholder="例如：登重了"
              onChange={(event) => {
                setReason(event.target.value);
                setProblem(null);
              }}
            />
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button type="button" className={primaryActionClass} disabled={busy} onClick={() => void withdraw()}>
            {busy ? '撤下中…' : '撤下'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
