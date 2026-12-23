import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import { listPriceCards } from '../pricing/api';
import { pricingAnswersDomain } from '../pricing/pricing-writes';
import { commercialPolicyLoaders } from './api';
import { controlPolicyTexts, describedOptions, rulePackageTexts, sellPriceScopeOptions } from './contract-candidates';
import { CONTENT, CONTROL, PRICING } from './contract-book';
import type { CustomerCover } from './customer-cover';
import { contractProductsPath, controlBindingsApply, customerContractDeliveryConditionsPath, emptyBindingDraft, moveSellPriceSource, type ControlBindingDraft, type CustomerContractDraft, type SellPriceMode } from './customer-contract-form';
import { DeliveryConditionFields } from './DeliveryConditionFields';
import { inputClass, linkClass } from './party-workspace-parts';
import { controlRequirementLabels, labelOf } from './presentation';
import { Field, ReferencePickerFor, RowFrame, SearchableSelect, useLoaded, type PickerOption } from './PublicationFormFields';
import { Hint, Slot, Wrong } from './PublicationRun';
import { ChargeScopeInput } from './ReferenceSuggestions';
import { nameWithId, type NameDirectory } from './ref-links';
import { SuggestedInput } from './reference-inputs';
import type { RuleFieldsProps } from './RuleSheet';
import { contractProductChoices } from './contract-products';
import { everyServiceProduct } from './whole-register';

/** 几选一的一排钮；选中的按着。 */
export function Choice<Value extends string>({
  label,
  value,
  options,
  locked,
  issue,
  onChange,
}: {
  label: string;
  value: Value;
  options: readonly { value: Value; label: string }[];
  locked: boolean;
  issue?: string;
  onChange: (value: Value) => void;
}) {
  return (
    <>
      <div role="group" aria-label={label} className="bp-seg w-fit type-body" data-wrong={issue ? '' : undefined}>
        {options.map((o) => (
          <button key={o.value} type="button" aria-pressed={value === o.value} disabled={locked} onClick={() => onChange(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
      {issue ? <Wrong>{issue}</Wrong> : null}
    </>
  );
}

/** 能签合同的账户：停用的不列。 */
export function accountOptions(cover: CustomerCover): PickerOption[] {
  return cover.customers.flatMap((c) => c.accounts.filter((a) => a.state !== 'stopped').map((a) => ({ value: a.key, label: `${c.short} · ${a.key}` })));
}

/** 和谁签：摆在业务范围前面，定了客户才知道这份合同管哪一片业务。 */
export function ContractParty({ cover, draft, patch, problems, locked }: RuleFieldsProps<CustomerContractDraft> & { cover: CustomerCover }) {
  const path = `${CONTENT}.customerAccount`;
  return (
    <Slot label="客户账户" must issue={problems[path]?.[0]} as="div">
      <div data-wrong={problems[path] ? '' : undefined}>
        <SearchableSelect ariaLabel="客户账户" options={accountOptions(cover)} value={draft.customerAccount} disabled={locked} unknownNote="账户册里没有这个编号" onChange={(customerAccount) => patch({ customerAccount })} />
      </div>
    </Slot>
  );
}

const sectionTitle = 'type-value font-medium text-idpxyz-text';
const loadPriceCards = () => listPriceCards({ pageSize: 200 });

/** 合同自己的几段：能用哪些产品、接单前要不要先冻结或查额度、向客户按什么价收、指不指名规则包、交付条件要不要收紧。 */
export function ContractFields({ draft, patch, problems, locked, names }: RuleFieldsProps<CustomerContractDraft> & { names: NameDirectory }) {
  const form = { problems, locked };
  return (
    <>
      <ProductSection {...{ draft, patch, problems, locked, names }} />
      <ControlSection {...{ draft, patch, problems, locked }} />
      <PriceSection {...{ draft, patch, problems, locked, names }} />
      <PackageSection {...{ draft, patch, problems, locked, names }} />
      <DeliveryConditionFields
        root={customerContractDeliveryConditionsPath}
        layer="contract"
        draft={draft.deliveryConditions}
        form={form}
        onPatch={(change) => patch((now) => ({ deliveryConditions: { ...now.deliveryConditions, ...change } }))}
      />
    </>
  );
}

/** 合同谈了哪些产品。写明了，接单时别的产品选不上；不写就由产品、规则包和价卡去定。 */
function ProductSection({ draft, patch, problems, locked, names }: RuleFieldsProps<CustomerContractDraft> & { names: NameDirectory }) {
  const products = useLoaded(everyServiceProduct);
  const choices = products?.kind === 'outcome' ? contractProductChoices(products.body, draft.scope, draft.serviceProducts) : [];
  const issue = Object.entries(problems).find(([path]) => path.startsWith(contractProductsPath))?.[1][0];
  const toggle = (id: string) => patch((now) => ({ serviceProducts: now.serviceProducts.includes(id) ? now.serviceProducts.filter((p) => p !== id) : [...now.serviceProducts, id].sort() }));
  return (
    <section className="space-y-2">
      <h3 className={sectionTitle}>这份合同能用哪些产品</h3>
      <Choice
        label="这份合同能用哪些产品"
        value={draft.productsLimited ? 'named' : 'any'}
        options={[
          { value: 'any', label: '不限' },
          { value: 'named', label: '只限这几个' },
        ]}
        locked={locked}
        issue={issue}
        onChange={(mode) => patch({ productsLimited: mode === 'named' })}
      />
      {!draft.productsLimited ? (
        <Hint>不限时，业务范围里依据齐的产品都能下单。</Hint>
      ) : products === null ? (
        <Hint>正在读服务产品…</Hint>
      ) : products.kind !== 'outcome' ? (
        <Hint>服务产品这次没读到，刷新后再勾。</Hint>
      ) : (
        <>
          <Hint>没勾的产品，接单时这个客户用不了。产品以后有新的，要给合同发新版本才用得上。</Hint>
          {choices.length ? (
            <ul className="max-h-64 overflow-y-auto rounded border border-idpxyz-border">
              {choices.map(({ id, inUse }) => (
                <li key={id}>
                  <label className="flex items-center gap-2 px-3 py-1.5 type-value text-idpxyz-text">
                    <input type="checkbox" checked={draft.serviceProducts.includes(id)} disabled={locked} onChange={() => toggle(id)} />
                    <span className="min-w-0 flex-1 truncate">{nameWithId(names.serviceProducts, id)}</span>
                    {inUse ? null : <span className="shrink-0 type-body text-idpxyz-breadcrumb">这个业务范围里没有在用的版本</span>}
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <Hint>{draft.scope ? '这个业务范围里还没有在用的产品。' : '先选业务范围，再勾产品。'}</Hint>
          )}
        </>
      )}
    </section>
  );
}

function ControlSection({ draft, patch, problems, locked }: RuleFieldsProps<CustomerContractDraft>) {
  const policies = useLoaded(commercialPolicyLoaders.PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY);
  const basisPath = `${CONTROL}.notApplicableBasis`;
  const need = `${CONTROL}.requirement`;
  const patchRow = (index: number, change: Partial<ControlBindingDraft>) => patch((now) => ({ bindings: now.bindings.map((row, i) => (i === index ? { ...row, ...change } : row)) }));
  return (
    <section className="space-y-3">
      <div>
        <h3 className={sectionTitle}>
          接单前的财务控制<span className="ml-0.5 text-idpxyz-danger">*</span>
        </h3>
        <Hint>接单前先冻结预付款，或先查信用额度，钱不够就不接。</Hint>
        <div className="mt-2">
          <Choice
            label="接单前的财务控制"
            value={draft.controlRequirement}
            options={(['REQUIRED', 'NOT_APPLICABLE'] as const).map((value) => ({ value, label: labelOf(controlRequirementLabels, value) }))}
            locked={locked}
            issue={problems[need]?.[0]}
            onChange={(controlRequirement) => patch({ controlRequirement })}
          />
        </div>
      </div>
      {draft.controlRequirement === 'NOT_APPLICABLE' ? (
        <Field label="凭什么不用做 *" path={basisPath} problems={problems}>
          <input className={inputClass} value={draft.controlNotApplicableBasis} disabled={locked} placeholder="合同条款或商业依据" onChange={(e) => patch({ controlNotApplicableBasis: e.target.value })} />
        </Field>
      ) : null}
      {draft.controlRequirement && controlBindingsApply(draft) ? (
        <div className="space-y-2">
          <p className="type-body text-idpxyz-breadcrumb">{draft.bindings.length ? '写了一项，接单用到的费用就都要写上；没写到的接不了单。' : '不分费用写明，就按业务范围去找控制策略。'}</p>
          {draft.bindings.map((row, index) => {
            const at = `${CONTENT}.bindings[${index}]`;
            return (
              <RowFrame key={index} path={at} problems={problems} locked={locked} title={`第 ${index + 1} 项费用`} onRemove={() => patch((now) => ({ bindings: now.bindings.filter((_, i) => i !== index) }))}>
                <ChargeScopeInput label="费用 *" path={`${at}.chargeScope`} problems={problems} value={row.chargeScope} locked={locked} onChange={(chargeScope) => patchRow(index, { chargeScope })} />
                <Slot label="怎么做" must as="div">
                  <Choice
                    label={`第 ${index + 1} 项费用怎么做`}
                    value={row.mode === '' ? 'policy' : row.mode}
                    options={[
                      { value: 'policy', label: '按策略做' },
                      { value: 'inapplicable', label: '不做' },
                    ]}
                    locked={locked}
                    onChange={(mode) => patchRow(index, { mode })}
                  />
                </Slot>
                <div className="col-span-2">
                  {row.mode === 'inapplicable' ? (
                    <Field label="凭什么不做 *" path={`${at}.inapplicabilityBasis`} alsoPaths={[`${at}.policy`]} problems={problems}>
                      <input className={inputClass} value={row.inapplicabilityBasis} disabled={locked} placeholder="合同条款或商业依据" onChange={(e) => patchRow(index, { inapplicabilityBasis: e.target.value })} />
                    </Field>
                  ) : (
                    <ReferencePickerFor
                      answer={policies}
                      label="按哪份控制策略 *"
                      path={`${at}.policy`}
                      problems={problems}
                      value={row.policy}
                      locked={locked}
                      onChange={(policy) => patchRow(index, { policy, mode: 'policy' })}
                      optionsOf={(body) => describedOptions(controlPolicyTexts(body))}
                      emptyNote="还没有控制策略。先写下它的编号，策略以后照这个编号发布。"
                      unknownNote="策略还没发布"
                      manualWhenEmpty
                      manualPlaceholder="控制策略编号"
                      readFace="接受前财务控制策略"
                    />
                  )}
                </div>
              </RowFrame>
            );
          })}
          <button type="button" className={linkClass} disabled={locked} onClick={() => patch((now) => ({ bindings: [...now.bindings, { ...emptyBindingDraft(), mode: 'policy' }] }))}>
            <Plus aria-hidden className="h-3.5 w-3.5" />
            {draft.bindings.length ? '再加一项费用' : '按费用分别写明'}
          </button>
        </div>
      ) : null}
    </section>
  );
}

const priceModes: readonly { value: SellPriceMode; label: string }[] = [
  { value: '', label: '先不写' },
  { value: 'sources', label: '按价卡' },
  { value: 'notPriced', label: '不计价' },
];
function PriceSection({ draft, patch, problems, locked, names }: RuleFieldsProps<CustomerContractDraft> & { names: NameDirectory }) {
  const cards = useLoaded(loadPriceCards, { domain: pricingAnswersDomain });
  const options = cards?.kind === 'outcome' ? sellPriceScopeOptions(cards.body.cards, names) : [];
  const set = (index: number, value: string) => patch((now) => ({ sellPriceSources: now.sellPriceSources.map((s, i) => (i === index ? value : s)) }));
  const move = (index: number, by: -1 | 1) => patch((now) => ({ sellPriceSources: moveSellPriceSource(now.sellPriceSources, index, by) }));
  const several = draft.sellPriceSources.length > 1;
  return (
    <section className="space-y-3">
      <div>
        <h3 className={sectionTitle}>向客户收费按什么价</h3>
        <div className="mt-2">
          <Choice
            label="向客户收费按什么价"
            value={draft.sellPriceMode}
            options={priceModes}
            locked={locked}
            issue={problems[PRICING]?.[0]}
            onChange={(sellPriceMode) => patch((now) => ({ sellPriceMode, sellPriceSources: now.sellPriceSources.length ? now.sellPriceSources : [''] }))}
          />
        </div>
        {draft.sellPriceMode === '' ? <Hint>不写也能签：系统按结算账户上登记的计价范围取价。</Hint> : null}
      </div>
      {draft.sellPriceMode === 'sources' ? (
        <div className="space-y-2">
          {several ? <p className="type-body text-idpxyz-breadcrumb">从上往下找，先找到的先用。</p> : null}
          {draft.sellPriceSources.map((scope, index) => (
            <div key={index} className="flex items-start gap-1">
              <div className="min-w-0 flex-1">
                <SuggestedInput
                  label={several ? `第 ${index + 1} 个计价范围 *` : '计价范围 *'}
                  path={`${PRICING}.sources[${index}].pricingScope`}
                  problems={problems}
                  value={scope}
                  locked={locked}
                  onChange={(next) => set(index, next)}
                  options={options}
                  hint={scope.trim() && options.length ? '还没有发布的售价卡用这个计价范围，核对一下有没有写错；发布以后才算得出价。' : '和价卡上写的一样，系统才找得到价。'}
                />
              </div>
              {several ? (
                <span className="flex shrink-0 pt-6">
                  <button type="button" className="sw-icon" aria-label={`第 ${index + 1} 个往上移`} title="往上移" disabled={locked || index === 0} onClick={() => move(index, -1)}>
                    <ArrowUp aria-hidden className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" className="sw-icon" aria-label={`第 ${index + 1} 个往下移`} title="往下移" disabled={locked || index === draft.sellPriceSources.length - 1} onClick={() => move(index, 1)}>
                    <ArrowDown aria-hidden className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" className={linkClass + ' ml-1 self-center'} disabled={locked} onClick={() => patch((now) => ({ sellPriceSources: now.sellPriceSources.filter((_, i) => i !== index) }))}>
                    去掉
                  </button>
                </span>
              ) : null}
            </div>
          ))}
          <button type="button" className={linkClass} disabled={locked} onClick={() => patch((now) => ({ sellPriceSources: [...now.sellPriceSources, ''] }))}>
            <Plus aria-hidden className="h-3.5 w-3.5" />
            再加一个计价范围
          </button>
        </div>
      ) : null}
      {draft.sellPriceMode === 'notPriced' ? (
        <Field label="为什么不计价 *" path={`${PRICING}.noSellPriceBasis`} problems={problems}>
          <input className={inputClass} value={draft.noSellPriceBasis} disabled={locked} placeholder="合同条款或商业依据" onChange={(e) => patch({ noSellPriceBasis: e.target.value })} />
        </Field>
      ) : null}
    </section>
  );
}

function PackageSection({ draft, patch, problems, locked, names }: RuleFieldsProps<CustomerContractDraft> & { names: NameDirectory }) {
  const packages = useLoaded(commercialPolicyLoaders.ACCEPTANCE_RULE_PACKAGE);
  return (
    <ReferencePickerFor
      answer={packages}
      label="指名接单规则包（选填）"
      path={`${CONTENT}.rulePackage`}
      problems={problems}
      value={draft.rulePackage}
      locked={locked}
      onChange={(rulePackage) => patch({ rulePackage })}
      optionsOf={(body) => describedOptions(rulePackageTexts(body, names))}
      optionsNote="空着就按服务产品选：先用只给这份合同的规则包，没有再用产品通用的。"
      emptyNote="还没有接单规则包，空着就行：以后按服务产品选。"
      unknownNote="规则包还没发布"
      readFace="接单规则包"
    />
  );
}
