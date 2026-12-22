import { MasterCodeField } from '../document-numbering/MasterCodeField';
import { SystemVersionField } from './SystemVersionField';
import { useState, type ReactNode } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { accessRefusalTitle, isOperatorRefusal, type OperatorRefusal } from '../../auth/access-refusal';
import type { ApiResult } from '../catalogue-api';
import { currentDisplayTimeZone } from '../moment';
import { commercialPolicyLoaders, listCommercialPolicies, type CommercialPolicyListResponseBody, listCustomerContracts } from './api';
import { ExistingVersionsNote } from './ExistingVersionsNote';
import { contractKnownVersions } from './known-versions';
import { controlRequirementLabels, labelOf } from './presentation';
import { DeliveryConditionFields } from './DeliveryConditionFields';
import type { NewVersionStart } from './new-version';
import type { NameDirectory } from './ref-links';
import { PublicationDraftFlow, type PublicationFormContext } from './PublicationDraftFlow';
import { Field, RowFrame, SearchableSelect, fieldLabel, selectClass, useLoaded, type PickerOption } from './PublicationFormFields';
import { useCommercialNameDirectory } from './RefLink';
import { controlPolicyTexts, describedOptions, rulePackageTexts, sellPriceScopeOptions } from './contract-candidates';
import { listPriceCards } from '../pricing/api';
import { pricingAnswersDomain } from '../pricing/pricing-writes';
import { ChargeScopeInput } from './ReferenceSuggestions';
import { ScopePicker } from './ScopePicker';
import type { DeliveryConditionDraft } from './delivery-condition-section';
import { WallTimeField, customerAccountPickerOptions } from './party-registration-fields';
import { SuggestInput, SuggestedInput, loadCustomerAccountSuggestions } from './reference-inputs';
import {
  customerContractDeliveryConditionsPath,
  customerContractFieldPaths,
  customerContractLocalProblems,
  controlBindingsApply,
  emptyBindingDraft,
  emptyCustomerContractDraft,
  moveSellPriceSource,
  payloadOf,
  type BindingMode,
  type ControlBindingDraft,
  type ControlRequirementDraft,
  type CustomerContractDraft,
  type SellPriceMode,
} from './customer-contract-form';

const loadKnownVersions = () => listCustomerContracts();

/**
 * 客户合同版本的逐字段发布表单（票 admin-write-faces/10；ADR-0101 决定八自裁为逐字段表单 + 约定表可加行）。
 * 五步「表单 → 预览摘要 → 存为待批准 → 批准 → 发布」由 PublicationDraftFlow 走，本组件只摆本册的几格并把
 * 草稿组成载荷（纯函数在 customer-contract-form.ts）。
 *
 * **财务控制一节里有两层话，各用各的词**（ADR-0115）：先问整份合同要不要做（0007 的合同级声明），要做才按费用范围说用哪份策略、
 * 哪个范围不做（0012 正文的约定表）。整份不做时约定表不摆也不送：结算读到「不做」就不再看它，摆着只会让人白填。最后一节是合同
 * 单独约定的交付条件（0030，票 admin-write-faces/25）：可缺，一格都不填即这一版没有声明；字段组与产品版本表单共用
 * DeliveryConditionFields。
 *
 * **表单不算摘要、不裁任何门、不代判**（伞票 07 硬句；票 10 硬句）：约定行的「按策略做 / 不做」与合同级的「要做 / 不用做」
 * 都是二选一控件，没选、选了没填照样送上去，答回来的是构造门对那一行 / 那一节的拒绝；同一范围约定两次、`不适用`缺依据由领域在
 * 预览上答成`未受理`带成因。**策略侧没有「无控制」选项**（ADR-0115 Decision 一）：「明确无控制」只能经这两层声明表达。
 *
 * 规则包从接单规则包册选、策略从接受前财务控制策略册选，都走既有的 listCommercialPolicies 读面（票 06 落的
 * 第九册），不新开口；读面在未配置那堵墙前时退回手填（判据同 pricing 的 QuoteBasisField），表单不因此变死。
 */
export interface CustomerContractPublicationFormProps {
  /** 载体到达「发布」那一步时回调，页面借它刷同页目录读面（含绑定列）。 */
  onPublished?: () => void;
  /** 基于目录里某一版预填（票 party-commercial-uiux/14）；换一次预填由页面换 key 重建本表单。 */
  start?: NewVersionStart<CustomerContractDraft>;
  /** 从往来单位过来给哪个客户账户签；基于某一版的照那一版，不看它。 */
  account?: string;
}

const sectionTitle = 'type-value font-medium text-idpxyz-text';
const note = 'mt-1 block type-body text-idpxyz-breadcrumb';

export function CustomerContractPublicationForm({ onPublished, start, account = '' }: CustomerContractPublicationFormProps) {
  const [draft, setDraft] = useState<CustomerContractDraft>(() => start?.draft ?? { ...emptyCustomerContractDraft(), customerAccount: account });
  const names = useCommercialNameDirectory();
  const rulePackages = useObjectCandidates(loadRulePackages, (body) => describedOptions(rulePackageTexts(body, names)));
  const controlPolicies = useObjectCandidates(loadControlPolicies, (body) => describedOptions(controlPolicyTexts(body)));

  const patch = (change: Partial<CustomerContractDraft>) => setDraft((current) => ({ ...current, ...change }));
  const patchBinding = (index: number, change: Partial<ControlBindingDraft>) =>
    patch({ bindings: draft.bindings.map((binding, at) => (at === index ? { ...binding, ...change } : binding)) });
  const patchDeliveryConditions = (change: Partial<DeliveryConditionDraft>) =>
    setDraft((current) => ({ ...current, deliveryConditions: { ...current.deliveryConditions, ...change } }));
  // 时刻按操作者的显示时区填、送出 UTC（票 party-commercial-uiux/10），与登记表单同一条换算。
  const timeZone = currentDisplayTimeZone();
  // 这个对象已有哪些版本（票 party-commercial-uiux/15）：读不到就不提示，不报错。
  const knownAnswer = useLoaded(loadKnownVersions);
  const known = knownAnswer?.kind === 'outcome' ? contractKnownVersions(knownAnswer.body) : null;

  return (
    <PublicationDraftFlow
      kind="CUSTOMER_CONTRACT"
      title="发布客户合同版本"
      assemblePayload={() => payloadOf(draft, timeZone)}
      localProblems={customerContractLocalProblems(draft, timeZone)}
      fieldPaths={customerContractFieldPaths(draft)}
      onPublished={onPublished}
      prefilledFrom={start?.from}
      prefilledCaution={start?.caution}
      versionNote={
        <ExistingVersionsNote
          known={known}
          objectId={draft.objectId}
          version={draft.version}
          startsAt={draft.effectiveStartsAt}
          endsAt={draft.effectiveEndsAt}
          timeZone={timeZone}
        />
      }
    >
      {(form) => (
        <div className="flex flex-col gap-5">
          <ShellFields draft={draft} patch={patch} form={form} timeZone={timeZone} />
          <ContractSubjectFields draft={draft} patch={patch} form={form} rulePackages={rulePackages} />
          <PreAcceptanceControlFields draft={draft} patch={patch} form={form}>
            <ControlBindingFields draft={draft} patch={patch} patchBinding={patchBinding} form={form} controlPolicies={controlPolicies} />
          </PreAcceptanceControlFields>
          <SellPriceFields draft={draft} patch={patch} form={form} names={names} />
          <DeliveryConditionFields
            root={customerContractDeliveryConditionsPath}
            layer="contract"
            draft={draft.deliveryConditions}
            form={form}
            onPatch={patchDeliveryConditions}
          />
        </div>
      )}
    </PublicationDraftFlow>
  );
}

// ——版本壳：身份三元（对象标识 / 版本号 / 适用范围）与有效区间。租户不在这里：它从操作者信封来。

function ShellFields({
  draft,
  patch,
  form,
  timeZone,
}: {
  draft: CustomerContractDraft;
  patch: (change: Partial<CustomerContractDraft>) => void;
  form: PublicationFormContext;
  timeZone: string;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className={sectionTitle}>版本信息</h3>
      <div className="grid grid-cols-2 gap-3">
        <Field label="合同编号 *" path="objectId" problems={form.problems} as="div">
          <MasterCodeField kind="CUSTOMER_CONTRACT" label="合同编号" value={draft.objectId} disabled={form.locked} onChange={(objectId) => patch({ objectId })} />
        </Field>
        <SystemVersionField />
        {/* 范围独占一行：格里除了选单还有就地登记的两只输入框。 */}
        <div className="col-span-2">
          <ScopePicker
            label="适用范围 *"
            path="scope"
            problems={form.problems}
            value={draft.scope}
            locked={form.locked}
            onChange={(scope) => patch({ scope })}
          />
        </div>
        <WallTimeField
          label="开始时间 *"
          path="effectiveStartsAt"
          problems={form.problems}
          value={draft.effectiveStartsAt}
          locked={form.locked}
          timeZone={timeZone}
          plain
          onChange={(value) => patch({ effectiveStartsAt: value })}
        />
        <WallTimeField
          label="结束时间"
          path="effectiveEndsAt"
          problems={form.problems}
          value={draft.effectiveEndsAt}
          locked={form.locked}
          timeZone={timeZone}
          plain
          note="留空即长期有效。"
          onChange={(value) => patch({ effectiveEndsAt: value })}
        />
      </div>
      {form.versionNote}
      <p className="type-caption text-idpxyz-textMuted">
        开始时间晚于现在也可以先保存和批准；到了开始时间再发布即可。
      </p>
    </section>
  );
}

// ——合同正文（0012）的前一半：客户账户与接单规则包（可缺，ADR-0376 决定三）。规则包填了同时进壳上的指名引用与正文，两处必须相等
// 由服务端核。

function ContractSubjectFields({
  draft,
  patch,
  form,
  rulePackages,
}: {
  draft: CustomerContractDraft;
  patch: (change: Partial<CustomerContractDraft>) => void;
  form: PublicationFormContext;
  rulePackages: ObjectCandidates;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className={sectionTitle}>客户与接单规则</h3>
      {/* 解析时只有键上那一个客户账户的合同参选。账户册读口分页，所以是能直接输入的格、带第一页候选作提示，不做成
          只列得出第一页的选单（票 party-commercial-uiux/13）。 */}
      <SuggestInput
        label="客户账户 *"
        path="customerContract.contractContent.customerAccount"
        problems={form.problems}
        value={draft.customerAccount}
        locked={form.locked}
        onChange={(customerAccount) => patch({ customerAccount })}
        load={loadCustomerAccountSuggestions}
        optionsOf={customerAccountPickerOptions}
        readFace="货主客户账户册"
        placeholder="这份合同属于哪个客户账户"
      />
      <Field
        label="接单规则包"
        path="customerContract.contractContent.rulePackage"
        alsoPaths={['references.ACCEPTANCE_RULE_PACKAGE', 'customerContract.contractContent']}
        problems={form.problems}
      >
        <ObjectPicker
          value={draft.rulePackage}
          candidates={rulePackages}
          locked={form.locked}
          registerName="接单规则包册"
          emptyLabel="不指定，按服务产品选"
          onChange={(rulePackage) => patch({ rulePackage })}
        />
        <span className={note}>不指定时，先用只给这份合同的规则包；没有，就用服务产品通用的那一份。</span>
      </Field>
    </section>
  );
}

// ——合同正文（0012）的后一半：按费用范围的约定表。两格都空、同一范围写两行、策略填了册上没有的标识，都照样送上去由服务端答，
// 表单不代判。

function ControlBindingFields({
  draft,
  patch,
  patchBinding,
  form,
  controlPolicies,
}: {
  draft: CustomerContractDraft;
  patch: (change: Partial<CustomerContractDraft>) => void;
  patchBinding: (index: number, change: Partial<ControlBindingDraft>) => void;
  form: PublicationFormContext;
  controlPolicies: ObjectCandidates;
}) {
  const bindingsBase = 'customerContract.contractContent.bindings';
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className={fieldLabel}>按哪份控制策略做，一个费用范围写一行</span>
        <Button
          variant="outline"
          disabled={form.locked}
          onClick={() => patch({ bindings: [...draft.bindings, emptyBindingDraft()] })}
        >
          加一行
        </Button>
      </div>
      <p className="type-body text-idpxyz-breadcrumb">
        {draft.bindings.length === 0
          ? '一行都不写，系统就按合同的适用范围去找控制策略。'
          : '系统照客户「接单依据」上的费用范围找对应的一行。写了行，用到的范围就都要写上，没写到的接不了单。'}
      </p>
      {draft.bindings.map((binding, index) => {
        const row = `${bindingsBase}[${index}]`;
        return (
          <RowFrame
            key={index}
            path={row}
            problems={form.problems}
            locked={form.locked}
            columns="grid-cols-[1fr_auto_1fr_auto]"
            onRemove={() => patch({ bindings: draft.bindings.filter((_, at) => at !== index) })}
          >
            <ChargeScopeInput
              label="费用范围 *"
              path={`${row}.chargeScope`}
              problems={form.problems}
              value={binding.chargeScope}
              locked={form.locked}
              onChange={(chargeScope) => patchBinding(index, { chargeScope })}
            />
            <div>
              <span className={fieldLabel}>怎么做 *</span>
              <BindingModePicker value={binding.mode} locked={form.locked} onChange={(mode) => patchBinding(index, { mode })} />
            </div>
            {/* 两格只显一格，隐着的那格认领了就要有处显（票 22 判据 3）：它的问题由显着的那格代显，服务端点到哪一格都不被吞。 */}
            {binding.mode === 'inapplicable' ? (
              <Field label="为什么不做 *" path={`${row}.inapplicabilityBasis`} alsoPaths={[`${row}.policy`]} problems={form.problems}>
                <Input
                  value={binding.inapplicabilityBasis}
                  readOnly={form.locked}
                  className="type-value"
                  placeholder="合同条款或商业依据"
                  onChange={(event) => patchBinding(index, { inapplicabilityBasis: event.target.value })}
                />
              </Field>
            ) : (
              <Field label="控制策略 *" path={`${row}.policy`} alsoPaths={[`${row}.inapplicabilityBasis`]} problems={form.problems}>
                <ObjectPicker
                  value={binding.policy}
                  candidates={controlPolicies}
                  locked={form.locked || binding.mode !== 'policy'}
                  registerName="接受前财务控制策略册"
                  onChange={(policy) => patchBinding(index, { policy })}
                />
              </Field>
            )}
          </RowFrame>
        );
      })}
    </div>
  );
}

// 行的二选一。第三个选项不存在——策略侧不得出现「无控制」（ADR-0115 Decision 一），不适用是另一格而不是一种策略。
function BindingModePicker({
  value,
  locked,
  onChange,
}: {
  value: BindingMode;
  locked: boolean;
  onChange: (mode: BindingMode) => void;
}) {
  const modes: { mode: Exclude<BindingMode, ''>; label: string }[] = [
    { mode: 'policy', label: '按策略做' },
    { mode: 'inapplicable', label: '不做' },
  ];
  return (
    <div className="flex items-center gap-1">
      {modes.map(({ mode, label }) => (
        <Button
          key={mode}
          variant={value === mode ? 'default' : 'outline'}
          disabled={locked}
          onClick={() => onChange(mode)}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}

// ——合同级声明（0007）：整份合同「要不要接受前财务控制」，依据只在`不适用`时在场；`children` 是要做时才摆的约定表。

function PreAcceptanceControlFields({
  draft,
  patch,
  form,
  children,
}: {
  draft: CustomerContractDraft;
  patch: (change: Partial<CustomerContractDraft>) => void;
  form: PublicationFormContext;
  children: ReactNode;
}) {
  const requirements: Exclude<ControlRequirementDraft, ''>[] = ['REQUIRED', 'NOT_APPLICABLE'];
  const basisPath = 'customerContract.preAcceptanceControl.notApplicableBasis';
  const basisShown = draft.controlRequirement === 'NOT_APPLICABLE';
  return (
    <section className="flex flex-col gap-2">
      <h3 className={sectionTitle}>接单前的财务控制</h3>
      {/* 「不用做」必带依据：缺依据的不适用与一次默认放行分不开；「要做」不得带依据。两条都由服务端裁。 */}
      <p className="type-body text-idpxyz-breadcrumb">接单前先冻结预付款，或先查信用额度，钱不够就不接。不用做的，要写明凭什么。</p>
      <div className="grid grid-cols-[auto_1fr] gap-3 items-start">
        {/* 依据格只在「不用做」时显；隐着时它认领的路径由这一格代显（票 22 判据 3），显着时各显各的、不重复。 */}
        <Field
          label="这份合同要不要做 *"
          path="customerContract.preAcceptanceControl.requirement"
          alsoPaths={basisShown ? [] : [basisPath]}
          problems={form.problems}
          as="div"
        >
          <div className="flex items-center gap-1">
            {requirements.map((requirement) => (
              <Button
                key={requirement}
                variant={draft.controlRequirement === requirement ? 'default' : 'outline'}
                disabled={form.locked}
                onClick={() => patch({ controlRequirement: requirement })}
              >
                {labelOf(controlRequirementLabels, requirement)}
              </Button>
            ))}
          </div>
        </Field>
        {basisShown ? (
          <Field label="为什么不用做 *" path={basisPath} problems={form.problems}>
            <Input
              value={draft.controlNotApplicableBasis}
              readOnly={form.locked}
              className="type-value"
              placeholder="合同条款或商业依据"
              onChange={(event) => patch({ controlNotApplicableBasis: event.target.value })}
            />
          </Field>
        ) : null}
      </div>
      {controlBindingsApply(draft) ? children : null}
    </section>
  );
}

// ——候选：两本册都走 listCommercialPolicies。选单按对象标识去重——约定指名的是策略**对象**，不是某一版
// （FinancialControlBinding.policy 是 CommercialObjectID），哪一版适用由解析按时点定。

type ObjectCandidates =
  | { kind: 'loading' }
  | { kind: 'listed'; options: PickerOption[] }
  | { kind: 'unconfigured' }
  | OperatorRefusal
  | { kind: 'unavailable' };

// 稳定的函数引用：useLoaded 按函数身份认键，写成内联箭头每次渲染都是新键、永远读不完。两册各一个，不由 kind 现拼。
const loadRulePackages = commercialPolicyLoaders.ACCEPTANCE_RULE_PACKAGE;

const loadControlPolicies = commercialPolicyLoaders.PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY;

/** 合同能取价的计价范围从价卡目录里来；一次取读口收的最大一档，翻不到的照样能写。 */
const loadPriceCards = () => listPriceCards({ pageSize: 200 });

function SellPriceFields({
  draft,
  patch,
  form,
  names,
}: {
  draft: CustomerContractDraft;
  patch: (change: Partial<CustomerContractDraft>) => void;
  form: PublicationFormContext;
  names: NameDirectory;
}) {
  const locked = form.locked;
  const cards = useLoaded(loadPriceCards, { domain: pricingAnswersDomain });
  const scopeOptions = cards?.kind === 'outcome' ? sellPriceScopeOptions(cards.body.cards, names) : [];
  const scopeHint = (scope: string) =>
    scope.trim() !== '' && scopeOptions.length > 0
      ? '还没有向客户收费的价卡用这个计价范围，先核对是不是写错了；价卡没发之前算不出价。'
      : '和价卡上写的计价范围一样，系统才找得到价。';
  const root = 'customerContract.sellPriceArrangement';
  const setMode = (sellPriceMode: SellPriceMode) => patch({ sellPriceMode });
  return (
    <section className="flex flex-col gap-2">
      <h3 className={sectionTitle}>向客户收费按什么价</h3>
      <Field
        label="怎么计价 *"
        path={root}
        alsoPaths={[`${root}.noSellPriceBasis`, ...draft.sellPriceSources.map((_, index) => `${root}.sources[${index}].pricingScope`)]}
        problems={form.problems}
      >
        <select className={selectClass} value={draft.sellPriceMode} disabled={locked} onChange={(event) => setMode(event.target.value as SellPriceMode)}>
          <option value="">还没选</option>
          <option value="sources">按价卡计价</option>
          <option value="notPriced">不向客户计价</option>
        </select>
      </Field>
      {draft.sellPriceMode === '' ? (
        <p className="type-body text-idpxyz-breadcrumb">不选也能发布，那样合同上没写按什么价，系统按结算账户上登记的计价范围取价。</p>
      ) : null}
      {draft.sellPriceMode === 'sources' ? (
        <p className="type-body text-idpxyz-breadcrumb">写了几个计价范围时，从上往下找，先找到的先用。</p>
      ) : null}
      {draft.sellPriceMode === 'sources' ? (
        <div className="flex flex-col gap-2">
          {draft.sellPriceSources.map((scope, index) => (
            <div key={index} className="grid grid-cols-[auto_1fr_auto] items-end gap-2">
              <span className="type-caption text-idpxyz-textMuted pb-2">{index + 1}</span>
              <SuggestedInput
                label="计价范围 *"
                path={`${root}.sources[${index}].pricingScope`}
                problems={form.problems}
                value={scope}
                locked={locked}
                onChange={(next) => patch({ sellPriceSources: draft.sellPriceSources.map((item, at) => (at === index ? next : item)) })}
                options={scopeOptions}
                hint={scopeHint(scope)}
              />
              <div className="flex gap-1 pb-0.5">
                <Button type="button" variant="outline" disabled={locked || index === 0} onClick={() => patch({ sellPriceSources: moveSellPriceSource(draft.sellPriceSources, index, -1) })}>
                  上移
                </Button>
                <Button type="button" variant="outline" disabled={locked || index === draft.sellPriceSources.length - 1} onClick={() => patch({ sellPriceSources: moveSellPriceSource(draft.sellPriceSources, index, 1) })}>
                  下移
                </Button>
                <Button type="button" variant="outline" disabled={locked} onClick={() => patch({ sellPriceSources: draft.sellPriceSources.filter((_, at) => at !== index) })}>
                  删除
                </Button>
              </div>
            </div>
          ))}
          <Button type="button" variant="outline" disabled={locked} onClick={() => patch({ sellPriceSources: [...draft.sellPriceSources, ''] })}>
            再加一个计价范围
          </Button>
        </div>
      ) : null}
      {draft.sellPriceMode === 'notPriced' ? (
        <Field label="为什么不计价 *" path={`${root}.noSellPriceBasis`} problems={form.problems}>
          <Input value={draft.noSellPriceBasis} disabled={locked} onChange={(event) => patch({ noSellPriceBasis: event.target.value })} />
        </Field>
      ) : null}
    </section>
  );
}

function useObjectCandidates(
  load: () => Promise<ApiResult<CommercialPolicyListResponseBody>>,
  optionsOf: (body: CommercialPolicyListResponseBody) => PickerOption[],
): ObjectCandidates {
  const answer = useLoaded(load);
  if (answer === null) return { kind: 'loading' };
  if (answer.kind === 'unconfigured') return { kind: 'unconfigured' };
  if (isOperatorRefusal(answer)) return { kind: answer.kind };
  if (answer.kind !== 'outcome') return { kind: 'unavailable' };
  return { kind: 'listed', options: optionsOf(answer.body) };
}

/** 从册选；册读不到时退回手填，并说清为什么（判据同 pricing 的 QuoteBasisField）。 */
function ObjectPicker({
  value,
  candidates,
  locked,
  registerName,
  emptyLabel,
  onChange,
}: {
  value: string;
  candidates: ObjectCandidates;
  locked: boolean;
  registerName: string;
  /** 空着本身有意思的格（「不指定」）给；不给就是「未选」。 */
  emptyLabel?: string;
  onChange: (objectId: string) => void;
}) {
  if (candidates.kind === 'listed') {
    return (
      <>
        {/* 手填过、册上又没有的标识由选单保留为一项，免得它被静默吞掉——它对不对由服务端答。 */}
        <SearchableSelect
          options={candidates.options}
          value={value}
          disabled={locked}
          emptyLabel={emptyLabel}
          onChange={onChange}
        />
        {candidates.options.length === 0 ? (
          <span className="block type-caption text-idpxyz-textMuted mt-1">
            {registerName}还是空的；先去「商业规则与策略」发布一份，再回来选。
          </span>
        ) : null}
      </>
    );
  }
  return (
    <>
      <Input
        value={value}
        readOnly={locked || candidates.kind === 'notGranted'}
        className="font-mono type-value"
        placeholder="对象标识"
        onChange={(event) => onChange(event.target.value)}
      />
      <span className="block type-caption text-idpxyz-textMuted mt-1">
        {candidates.kind === 'loading'
          ? `正在读${registerName}…`
          : candidates.kind === 'unconfigured'
            ? `暂时读不到${registerName}（接入渠道未配置），先手填标识；标识是否在册由服务端在发布时核对。`
            : candidates.kind === 'unavailable'
              ? `暂时读不到${registerName}，先手填标识；标识是否在册由服务端在发布时核对。`
              : candidates.kind === 'notGranted'
                ? `没有查看${registerName}的权限，不能从名册里选。请管理员在「操作者与授予」里加上查阅权限。`
                : `暂时读不到${registerName}（${accessRefusalTitle(candidates.kind)}），先手填标识；标识是否在册由服务端在发布时核对。`}
      </span>
    </>
  );
}