import { useState, type ReactNode } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { accessRefusalTitle } from '../../auth/access-refusal';
import type { ApiResult } from '../catalogue-api';
import { fetchPublicationVocabulary, type PublicationVocabularyResponseBody } from './publication-draft-api';
import { Field, Problems, ReferencePicker, RowFrame, fieldLabel, selectClass, useLoaded } from './PublicationFormFields';
import { ScopePicker } from './ScopePicker';
import { Plus } from 'lucide-react';
import { legalEntityPickerOptions } from './party-registration-fields';
import { linkClass } from './party-workspace-parts';
import type { RuleFieldsProps } from './RuleSheet';
import {
  listCustomerContracts,
  listGroupLegalEntities,
  listProductTemplates,
  listReferenceConfigurations,
  listServiceProducts,
  type ReferenceConfigurationListResponseBody,
} from './api';
import { applyProductTemplate, productTemplateCarries, productTemplateOptions, type AppliedProductTemplate } from './product-template';
import {
  asOfSemanticsOptions,
  customerContractObjectOptions,
  referenceConfigurationOptionsIn,
  serviceProductObjectOptions,
} from './picker-options';
import { SuggestInput } from './reference-inputs';
import {
  durationOf,
  durationParts,
  emptyAcceptanceRulePackageDraft,
  emptyAmendmentRuleDraft,
  emptyAsOfPolicyDraft,
  emptyAssembledRuleDraft,
  emptyFinalRuleDraft,
  sectionDeclared,
  setOptionsOf,
  vocabularyStateOf,
  type AcceptanceRulePackageDraft,
  type ClosedDraft,
  type DeclarationSection,
  type RulePackageBodyDraft,
  type SetOptionsState,
  type VocabularySetName,
  type VocabularyState,
} from './acceptance-rule-package-form';

// 随产品发布的参考配置里，跨字段条件引的是提交条件那个目录。
const crossFieldCondition = 'CROSS_FIELD_CONDITION';
function submissionConditionOptions(body: ReferenceConfigurationListResponseBody) {
  return referenceConfigurationOptionsIn(body, 'parcel-shipment/submission-conditions/');
}

const rulePackageContractNote = '空着就给没有专门绑规则包的合同用；选了就只管那份合同。';
const sectionTitle = 'type-value font-medium text-idpxyz-text';
const hint = 'type-body text-idpxyz-breadcrumb';
const root = 'acceptanceRulePackage';

type Update = (mutate: (current: AcceptanceRulePackageDraft) => AcceptanceRulePackageDraft) => void;

function replaceAt<Row>(rows: Row[], index: number, change: Partial<Row>): Row[] {
  return rows.map((row, at) => (at === index ? { ...row, ...change } : row));
}

function removeAt<Row>(rows: Row[], index: number): Row[] {
  return rows.filter((_, at) => at !== index);
}

/** 接单规则包的格子：哪个产品、哪家公司、要满足哪些规则，再加六段可以不写的。没写的一段接单时按未配置处理，不当成「没有要求」。 */
export function RulePackageFields({ draft, patch, problems, locked }: RuleFieldsProps<AcceptanceRulePackageDraft>) {
  const vocabulary = useVocabulary();
  const update: Update = (mutate) => patch(mutate);
  const form = { problems, locked };
  return (
    <>
      <VocabularyNotice vocabulary={vocabulary} />
      <ProductTemplateFields {...{ draft, update, locked }} />
      <RulePackageBodyFields {...{ draft, update, form, vocabulary }} />
      <div className="space-y-3 border-t border-idpxyz-border pt-4">
        <p className="type-body text-idpxyz-breadcrumb">下面几段用得上才写；没写的，接单到那一步会停下来说没有配置。</p>
        <AcceptanceContentFields {...{ draft, update, form, vocabulary }} />
        <AsOfPolicyFields {...{ draft, update, form, vocabulary }} />
        <IntakeQualificationFields {...{ draft, update, form, vocabulary }} />
        <FinalRuleFields {...{ draft, update, form, vocabulary }} />
        <SourceDataAmendmentFields {...{ draft, update, form, vocabulary }} />
      </div>
    </>
  );
}

// ——产品模板：随产品发布的几类服务产品的规则包起点。它只带与租户无关的三张表（引哪一版提交条件、哪些校验组适用、
// 各类判断的时点语义），带出是往草稿里添，添完每一格照旧可改；租户自己的那些格它一格不带。读不到模板时这一块不出现：
// 它是起草的捷径，不是发布的前提，那堵墙前的原因由词表那句提示说。

function ProductTemplateFields({ draft, update, locked }: { draft: AcceptanceRulePackageDraft; update: Update; locked: boolean }) {
  const answer = useLoaded(listProductTemplates);
  const [chosen, setChosen] = useState('');
  const [applied, setApplied] = useState<AppliedProductTemplate | null>(null);
  if (answer?.kind !== 'outcome' || answer.body.templates.length === 0) return null;
  const templates = answer.body.templates;
  const template = templates.find((candidate) => candidate.citation === chosen) ?? null;
  return (
    <section className="flex flex-col gap-2 rounded border border-idpxyz-border p-3">
      <h3 className={sectionTitle}>照模板起头</h3>
      <p className={hint}>带出常用的规则、要查的几样和时点，再补自己公司的。已经填的不会清掉。</p>
      <div className="flex items-end gap-2">
        <label className="flex-1">
          <span className={fieldLabel}>哪一类服务</span>
          <select className={selectClass} value={chosen} disabled={locked} onChange={(event) => setChosen(event.target.value)}>
            <option value="">未选</option>
            {productTemplateOptions(templates).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <Button
            type="button"
          variant="outline"
          disabled={locked || template === null}
          onClick={() => {
            if (template === null) return;
            // 草稿照例函数式更新；这次带出添了什么按眼前这份草稿记，供换模板时撤。
            update((current) => applyProductTemplate(current, template, applied).draft);
            setApplied(applyProductTemplate(draft, template, applied).applied);
          }}
        >
          带出
        </Button>
      </div>
      {applied ? (
        <p className="type-body text-idpxyz-text" role="status">
          带出了{productTemplateCarries(applied.template)}。其余的自己补，成员基线和接受前财务控制要不要查也自己勾。
        </p>
      ) : null}
      {template ? (
        <details className="type-body text-idpxyz-breadcrumb">
          <summary className="cursor-pointer">这份模板带什么</summary>
          <p className="mt-1">{template.note}</p>
        </details>
      ) : null}
    </section>
  );
}

interface SectionProps {
  draft: AcceptanceRulePackageDraft;
  update: Update;
  form: Pick<RuleFieldsProps<unknown>, 'problems' | 'locked'>;
  vocabulary: VocabularyState;
}

// ——词表：一口读回本册十个封闭集（票 20）。读不到时只在表单顶上说一次为什么，各下拉自己显短占位、不可选、不内置码回退
// ——那堵墙前发布各口也答 403，这张表单本来就提交不了。

// 稳定的函数引用：useLoaded 以它为依赖，写成内联箭头会每次渲染重取。
function loadRulePackageVocabulary(): Promise<ApiResult<PublicationVocabularyResponseBody>> {
  return fetchPublicationVocabulary('ACCEPTANCE_RULE_PACKAGE');
}

function useVocabulary(): VocabularyState {
  return vocabularyStateOf(useLoaded(loadRulePackageVocabulary));
}

function VocabularyNotice({ vocabulary }: { vocabulary: VocabularyState }) {
  if (vocabulary.kind === 'listed') return null;
  return (
    <p className={hint}>
      {vocabulary.kind === 'loading'
        ? '正在读取各节的可选项；读到之前下拉暂时选不了。'
        : vocabulary.kind === 'unconfigured'
          ? '暂时读不到可选项：接入渠道还没有配置。配置好之前这张表单也提交不了。'
          : vocabulary.kind === 'unavailable'
            ? '暂时读不到可选项，请稍后重新打开本页签再试。'
            : `暂时读不到可选项（${accessRefusalTitle(vocabulary.kind)}）。`}
    </p>
  );
}

const setPlaceholder: Record<Exclude<SetOptionsState['kind'], 'options'>, string> = {
  loading: '正在读取可选项…',
  unconfigured: '暂时读不到可选项（接入渠道未配置）',
  loginRequired: `暂时读不到可选项（${accessRefusalTitle('loginRequired')}）`,
  notGranted: `暂时读不到可选项（${accessRefusalTitle('notGranted')}）`,
  unavailable: '暂时读不到可选项',
};

/** 一个封闭集的下拉：选项 = 服务端码 × 本页中文；首项是空的「未选」，不预选任何一格。 */
function CodeSelect({
  value,
  set,
  vocabulary,
  locked,
  onChange,
}: {
  value: string;
  set: VocabularySetName;
  vocabulary: VocabularyState;
  locked: boolean;
  onChange: (code: string) => void;
}) {
  const options = setOptionsOf(vocabulary, set);
  if (options.kind !== 'options') {
    return (
      <select className={selectClass} value="" disabled>
        <option value="">{setPlaceholder[options.kind]}</option>
      </select>
    );
  }
  return (
    <select className={selectClass} value={value} disabled={locked} onChange={(event) => onChange(event.target.value)}>
      <option value="">未选</option>
      {options.options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

/**
 * 一个封闭集的多选：每个码一格勾选，选中的按服务端顺序成列表送上去。没有一格默认勾上；词表读不到时只显占位，
 * 没有任何码可勾。
 */
function CodeChecklist({
  selected,
  set,
  vocabulary,
  locked,
  onChange,
}: {
  selected: string[];
  set: VocabularySetName;
  vocabulary: VocabularyState;
  locked: boolean;
  onChange: (codes: string[]) => void;
}) {
  const options = setOptionsOf(vocabulary, set);
  if (options.kind !== 'options') {
    return <span className={hint}>{setPlaceholder[options.kind]}</span>;
  }
  const toggle = (code: string, checked: boolean) => {
    const next = new Set(selected);
    if (checked) next.add(code);
    else next.delete(code);
    onChange(options.options.map((option) => option.value).filter((candidate) => next.has(candidate)));
  };
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      {options.options.map((option) => (
        <label key={option.value} className="inline-flex items-center gap-1 type-value text-idpxyz-text">
          <input
            type="checkbox"
            checked={selected.includes(option.value)}
            disabled={locked}
            onChange={(event) => toggle(option.value, event.target.checked)}
          />
          {option.label}
        </label>
      ))}
    </div>
  );
}

// ——正文（0014）：五维适用性 + 按分类归档的规则引用表。本节不可缺；零行由领域拒（空规则包等于无条件接受）。

function RulePackageBodyFields({ draft, update, form, vocabulary }: SectionProps) {
  const [apart] = useState(draft.body.scope !== '' && draft.body.scope !== draft.scope);
  const path = `${root}.rulePackageBody`;
  const patchBody = (change: Partial<RulePackageBodyDraft>) =>
    update((current) => ({ ...current, body: { ...current.body, ...change } }));
  return (
    <section className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-3">
        {/* 三项都从各自的册里选，不手敲标识（票 party-commercial-uiux/13）；正文引用的是对象本身，候选一对象一项、写出它有哪几版。 */}
        <ReferencePicker
          label="哪个产品 *"
          path={`${path}.serviceProduct`}
          problems={form.problems}
          value={draft.body.serviceProduct}
          locked={form.locked}
          onChange={(serviceProduct) => patchBody({ serviceProduct })}
          load={listServiceProducts}
          optionsOf={serviceProductObjectOptions}
          emptyNote="还没有发布产品，先去「产品与渠道」新增。"
          readFace="服务产品"
        />
        {/* 合同可以不选：不选的是本产品默认，没有专门绑合同的客户都用它；选了就只对那份合同适用。 */}
        <ReferencePicker
          label="只给哪份合同用"
          path={`${path}.contract`}
          problems={form.problems}
          value={draft.body.contract}
          locked={form.locked}
          onChange={(contract) => patchBody({ contract })}
          load={listCustomerContracts}
          optionsOf={customerContractObjectOptions}
          optionsNote={rulePackageContractNote}
          emptyNote={`还没有发布任何客户合同。${rulePackageContractNote}`}
          readFace="客户合同"
        />
        <ReferencePicker
          label="哪家公司接单 *"
          path={`${path}.legalEntity`}
          problems={form.problems}
          value={draft.body.legalEntity}
          locked={form.locked}
          onChange={(legalEntity) => patchBody({ legalEntity })}
          load={listGroupLegalEntities}
          optionsOf={legalEntityPickerOptions}
          emptyNote="还没有登记公司主体，先去「公司主体」登记。"
          readFace="公司主体"
        />
      </div>
      {apart ? (
        <ScopePicker label="规则管哪个范围" must path={`${path}.scope`} problems={form.problems} value={draft.body.scope} locked={form.locked} note="上一版在这里记的范围和业务范围不同，照原样带过来。" onChange={(scope) => patchBody({ scope })} />
      ) : null}
      <h3 className={sectionTitle + ' mt-2'}>接单要满足哪些规则</h3>
      <p className={hint}>这里只写用哪条规则，规则本身由执行的那边维护。跨字段条件可以选随产品发布的提交条件，选了还要在下面勾「必要单证」。</p>
      <Problems lines={form.problems[path]} />
      <div className="flex flex-col gap-2">
        {draft.body.rules.map((rule, index) => {
          const row = `${path}.rules[${index}]`;
          const setReference = (reference: string) => patchBody({ rules: replaceAt(draft.body.rules, index, { reference }) });
          return (
            <RowFrame key={index} path={row} problems={form.problems} locked={form.locked} onRemove={() => patchBody({ rules: removeAt(draft.body.rules, index) })}>
              <Field label="哪一类 *" path={`${row}.category`} problems={form.problems}>
                <CodeSelect
                  value={rule.category}
                  set="category"
                  vocabulary={vocabulary}
                  locked={form.locked}
                  onChange={(category) => patchBody({ rules: replaceAt(draft.body.rules, index, { category }) })}
                />
              </Field>
              {rule.category === crossFieldCondition ? (
                <SuggestInput
                  label="哪条规则 *"
                  path={`${row}.reference`}
                  problems={form.problems}
                  value={rule.reference}
                  locked={form.locked}
                  onChange={setReference}
                  load={listReferenceConfigurations}
                  optionsOf={submissionConditionOptions}
                  readFace="随产品发布的提交条件"
                />
              ) : (
                <Field label="哪条规则 *" path={`${row}.reference`} problems={form.problems}>
                  <Input
                    value={rule.reference}
                    readOnly={form.locked}
                    className="font-mono type-body"
                    placeholder="规则的名称或编号"
                    onChange={(event) => setReference(event.target.value)}
                  />
                </Field>
              )}
            </RowFrame>
          );
        })}
        <button type="button" className={linkClass} disabled={form.locked} onClick={() => patchBody({ rules: [...draft.body.rules, emptyAssembledRuleDraft()] })}>
          <Plus aria-hidden className="h-3.5 w-3.5" />
          再加一条
        </button>
      </div>
    </section>
  );
}

// ——时点锚（0005）：每项判断适用哪种时点语义、依据该政策的哪个版本。同一判断两条由服务端拒。

function AsOfPolicyFields({ draft, update, form, vocabulary }: SectionProps) {
  const path = `${root}.asOfPolicies`;
  const rows = draft.asOfPolicies;
  const setRows = (next: typeof rows) => update((current) => ({ ...current, asOfPolicies: next }));
  return (
    <DeclarationSectionFrame
      title="各项判断按哪个时点算"
      blankRow
      section="asOfPolicies"
      draft={draft}
      update={update}
      locked={form.locked}
      onAdd={() => setRows([...rows, emptyAsOfPolicyDraft()])}
    >
      <p className={hint}>每项判断只写一行。</p>
      {rows.map((row, index) => {
        const rowPath = `${path}[${index}]`;
        return (
          <RowFrame key={index} path={rowPath} problems={form.problems} locked={form.locked} onRemove={() => setRows(removeAt(rows, index))} title={`第 ${index + 1} 项`}>
            <Field label="哪项判断 *" path={`${rowPath}.judgment`} problems={form.problems}>
              <CodeSelect
                value={row.judgment}
                set="judgment"
                vocabulary={vocabulary}
                locked={form.locked}
                onChange={(judgment) => setRows(replaceAt(rows, index, { judgment }))}
              />
            </Field>
            <ReferencePicker
              label="按哪个时点 *"
              path={`${rowPath}.semantics`}
              problems={form.problems}
              value={row.semantics}
              locked={form.locked}
              onChange={(semantics) => setRows(replaceAt(rows, index, { semantics }))}
              load={listReferenceConfigurations}
              optionsOf={asOfSemanticsOptions}
              emptyNote="没有读到随产品发布的时点"
              readFace="随产品发布的时点"
            />
            <Field label="时点规则的版本 *" path={`${rowPath}.policyVersion`} problems={form.problems}>
              <Input
                value={row.policyVersion}
                readOnly={form.locked}
                className="font-mono type-body"
                placeholder="例如 v1"
                onChange={(event) => setRows(replaceAt(rows, index, { policyVersion: event.target.value }))}
              />
            </Field>
          </RowFrame>
        );
      })}
    </DeclarationSectionFrame>
  );
}

// ——接受内容：哪些下游校验组适用、要不要人工复核。空组由服务端拒；「要不要」不是「谁有权」。

function AcceptanceContentFields({ draft, update, form, vocabulary }: SectionProps) {
  const path = `${root}.acceptanceContent`;
  const content = draft.acceptanceContent;
  const patchContent = (change: Partial<typeof content>) =>
    update((current) => ({ ...current, acceptanceContent: { ...current.acceptanceContent, ...change } }));
  const groupPaths = content.applicableGroups.map((_, index) => `${path}.applicableGroups[${index}]`);
  return (
    <DeclarationSectionFrame title="接单时查哪几样" section="acceptanceContent" draft={draft} update={update} locked={form.locked}>
      <Problems lines={form.problems[path]} />
      <p className={hint}>人工复核说的是这类单要不要人看一眼；谁有权看，在授权规则里定。</p>
      {/* 多选是一排各带 label 的勾选框，外层用 div：label 套 label 会让点标题变成点第一格。 */}
      <Field
        label="查哪几样"
        path={groupPaths[0] ?? `${path}.applicableGroups[0]`}
        alsoPaths={groupPaths.slice(1)}
        problems={form.problems}
        as="div"
      >
        <CodeChecklist
          selected={content.applicableGroups}
          set="applicableGroups"
          vocabulary={vocabulary}
          locked={form.locked}
          onChange={(applicableGroups) => patchContent({ applicableGroups })}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="要不要人工复核" path={`${path}.manualReview`} problems={form.problems}>
          <CodeSelect
            value={content.manualReview}
            set="manualReview"
            vocabulary={vocabulary}
            locked={form.locked}
            onChange={(manualReview) => patchContent({ manualReview })}
          />
        </Field>
      </div>
    </DeclarationSectionFrame>
  );
}

// ——收寄资格（0013）：允许的来源与硬资格清单。真没有硬资格也要声明来源允许——来源在、清单显式为空，整节在场。

function IntakeQualificationFields({ draft, update, form, vocabulary }: SectionProps) {
  const path = `${root}.intakeQualification`;
  const intake = draft.intakeQualification;
  const patchIntake = (change: Partial<typeof intake>) =>
    update((current) => ({ ...current, intakeQualification: { ...current.intakeQualification, ...change } }));
  const sourcePaths = intake.sources.map((_, index) => `${path}.sources[${index}]`);
  return (
    <DeclarationSectionFrame
      title="收件要什么条件"
      section="intakeQualification"
      draft={draft}
      update={update}
      locked={form.locked}
      addLabel="加一个必须满足的条件"
      onAdd={() => patchIntake({ qualifications: [...intake.qualifications, ''] })}
    >
      <Problems lines={form.problems[path]} />
      <Field
        label="从哪些地方收"
        path={sourcePaths[0] ?? `${path}.sources[0]`}
        alsoPaths={sourcePaths.slice(1)}
        problems={form.problems}
        as="div"
      >
        <CodeChecklist
          selected={intake.sources}
          set="sources"
          vocabulary={vocabulary}
          locked={form.locked}
          onChange={(sources) => patchIntake({ sources })}
        />
      </Field>
      {intake.qualifications.map((qualification, index) => {
        const rowPath = `${path}.qualifications[${index}]`;
        return (
          <RowFrame
            key={index}
            path={rowPath}
            problems={form.problems}
            locked={form.locked}
            columns="grid-cols-[1fr_auto]"
            onRemove={() => patchIntake({ qualifications: removeAt(intake.qualifications, index) })}
          >
            <Field label="必须满足的条件 *" path={rowPath} problems={form.problems} silent>
              <Input
                value={qualification}
                readOnly={form.locked}
                className="font-mono type-body"
                placeholder="例如 实名"
                onChange={(event) =>
                  patchIntake({ qualifications: intake.qualifications.map((item, at) => (at === index ? event.target.value : item)) })
                }
              />
            </Field>
          </RowFrame>
        );
      })}
    </DeclarationSectionFrame>
  );
}

// ——终局规则（0013）：责任结果 × 终局种类，可加行；面单有效期（ADR-0119）是同一通道上的一格，随终局规则一起声明。
// 只填有效期不填终局行由服务端整项拒；整格留空 = 未声明有效期（成功结果不失效），表单不给默认时长。

function FinalRuleFields({ draft, update, form, vocabulary }: SectionProps) {
  const path = `${root}.finalRules`;
  const validityPath = `${root}.finalRuleValidity`;
  const rows = draft.finalRules;
  const setRows = (next: typeof rows) => update((current) => ({ ...current, finalRules: next }));
  const validity = draft.finalRuleValidity;
  const patchValidity = (change: Partial<typeof validity>) =>
    update((current) => ({ ...current, finalRuleValidity: { ...current.finalRuleValidity, ...change } }));
  return (
    <DeclarationSectionFrame
      title="什么结果算完结"
      blankRow
      also="finalRuleValidity"
      tail={
        <div className="flex flex-col gap-2 pt-1">
          <div className="flex items-center justify-between">
            <span className={fieldLabel}>面单多久失效（空着就一直有效）</span>
          </div>
          <Problems lines={form.problems[validityPath]} />
          <div className="grid grid-cols-2 gap-3">
            <Field label="从什么时候起算" path={`${validityPath}.anchor`} problems={form.problems}>
              <CodeSelect
                value={validity.anchor}
                set="anchor"
                vocabulary={vocabulary}
                locked={form.locked}
                onChange={(anchor) => patchValidity({ anchor })}
              />
            </Field>
            <ValidityFor value={validity.duration} problems={form.problems} locked={form.locked} onChange={(duration) => patchValidity({ duration })} />
          </div>
        </div>
      }
      section="finalRules"
      draft={draft}
      update={update}
      locked={form.locked}
      onAdd={() => setRows([...rows, emptyFinalRuleDraft()])}
    >
      {rows.map((row, index) => {
        const rowPath = `${path}[${index}]`;
        return (
          <RowFrame key={index} path={rowPath} problems={form.problems} locked={form.locked} onRemove={() => setRows(removeAt(rows, index))}>
            <Field label="哪种结果 *" path={`${rowPath}.outcome`} problems={form.problems}>
              <CodeSelect
                value={row.outcome}
                set="outcome"
                vocabulary={vocabulary}
                locked={form.locked}
                onChange={(outcome) => setRows(replaceAt(rows, index, { outcome }))}
              />
            </Field>
            <Field label="算哪种完结 *" path={`${rowPath}.finalKind`} problems={form.problems}>
              <Input
                value={row.finalKind}
                readOnly={form.locked}
                className="font-mono type-body"
                placeholder="例如 签收"
                onChange={(event) => setRows(replaceAt(rows, index, { finalKind: event.target.value }))}
              />
            </Field>
          </RowFrame>
        );
      })}
    </DeclarationSectionFrame>
  );
}

// ——资料修订允许（ADR-0120）：closed 一格 + 资料组 × 阶段 × 意图 × 允许性的表。closed 是登记方自己说的一句话，表单不给默认。

function SourceDataAmendmentFields({ draft, update, form, vocabulary }: SectionProps) {
  const path = `${root}.sourceDataAmendment`;
  const amendment = draft.sourceDataAmendment;
  const patchAmendment = (change: Partial<typeof amendment>) =>
    update((current) => ({ ...current, sourceDataAmendment: { ...current.sourceDataAmendment, ...change } }));
  // 「缺格」是表里没写到的（资料组 × 阶段 × 意图）那一格；closed = false 读作转复核，true 读作不允许（ADR-0120）。
  const closedChoices: { value: Exclude<ClosedDraft, ''>; label: string }[] = [
    { value: 'false', label: '转人工复核' },
    { value: 'true', label: '一律不让改' },
  ];
  return (
    <DeclarationSectionFrame
      title="接单后资料还能不能改"
      addLabel="写一项资料怎么改"
      section="sourceDataAmendment"
      draft={draft}
      update={update}
      locked={form.locked}
      onAdd={() => patchAmendment({ rules: [...amendment.rules, emptyAmendmentRuleDraft()] })}
    >
      <Problems lines={form.problems[path]} />
      <Field label="没写到的怎么算 *" path={`${path}.closed`} problems={form.problems} as="div">
        <div className="bp-seg w-fit type-body">
          {closedChoices.map((choice) => (
            <button key={choice.value} type="button" aria-pressed={amendment.closed === choice.value} disabled={form.locked} onClick={() => patchAmendment({ closed: choice.value })}>
              {choice.label}
            </button>
          ))}
        </div>
      </Field>
      {amendment.rules.map((rule, index) => {
        const rowPath = `${path}.rules[${index}]`;
        return (
          <RowFrame
            key={index}
            path={rowPath}
            problems={form.problems}
            locked={form.locked}
            title={`第 ${index + 1} 项`}
            onRemove={() => patchAmendment({ rules: removeAt(amendment.rules, index) })}
          >
            <Field label="哪项资料 *" path={`${rowPath}.dataGroup`} problems={form.problems}>
              <Input
                value={rule.dataGroup}
                readOnly={form.locked}
                className="font-mono type-body"
                placeholder="例如 收件地址"
                onChange={(event) => patchAmendment({ rules: replaceAt(amendment.rules, index, { dataGroup: event.target.value }) })}
              />
            </Field>
            <Field label="到了哪一步 *" path={`${rowPath}.stage`} problems={form.problems}>
              <CodeSelect
                value={rule.stage}
                set="stage"
                vocabulary={vocabulary}
                locked={form.locked}
                onChange={(stage) => patchAmendment({ rules: replaceAt(amendment.rules, index, { stage }) })}
              />
            </Field>
            <Field label="怎么改 *" path={`${rowPath}.intent`} problems={form.problems}>
              <CodeSelect
                value={rule.intent}
                set="intent"
                vocabulary={vocabulary}
                locked={form.locked}
                onChange={(intent) => patchAmendment({ rules: replaceAt(amendment.rules, index, { intent }) })}
              />
            </Field>
            <Field label="让不让 *" path={`${rowPath}.allowance`} problems={form.problems}>
              <CodeSelect
                value={rule.allowance}
                set="allowance"
                vocabulary={vocabulary}
                locked={form.locked}
                onChange={(allowance) => patchAmendment({ rules: replaceAt(amendment.rules, index, { allowance }) })}
              />
            </Field>
          </RowFrame>
        );
      })}
    </DeclarationSectionFrame>
  );
}

// ——一节声明的外框：标题、此刻是留空还是会随发布登记（从草稿算出的事实）、「加一行」与「清空本节」。清空把这一节
// 退回留空——那是回到「未声明」的路，不是把它写成「无」。

function DeclarationSectionFrame({
  title,
  section,
  draft,
  update,
  locked,
  addLabel = '再加一条',
  onAdd,
  blankRow = false,
  also,
  tail,
  children,
}: {
  title: string;
  section: DeclarationSection;
  draft: AcceptanceRulePackageDraft;
  update: Update;
  locked: boolean;
  addLabel?: string;
  onAdd?: () => void;
  /** 这一段就是一张表：打开就摆好头一行。 */
  blankRow?: boolean;
  /** 同在这一段里填的另一节：不写这一段时一并清掉。 */
  also?: DeclarationSection;
  /** 排在「再加一条」后面的格子。 */
  tail?: ReactNode;
  children: ReactNode;
}) {
  const declared = sectionDeclared(draft, section) || (also !== undefined && sectionDeclared(draft, also));
  const [opened, setOpened] = useState(declared);
  const open = opened || declared;
  const clear = () => {
    const blank = emptyAcceptanceRulePackageDraft();
    setOpened(false);
    update((current) => ({ ...current, [section]: blank[section], ...(also ? { [also]: blank[also] } : {}) }) as AcceptanceRulePackageDraft);
  };
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className={sectionTitle}>{title}</h3>
        <button
          type="button"
          className={linkClass}
          disabled={locked}
          onClick={() => {
            if (open) return clear();
            setOpened(true);
            if (blankRow) onAdd?.();
          }}
        >
          {open ? '不写这段' : '写上'}
        </button>
      </div>
      {open ? (
        <>
          {children}
          {onAdd ? (
            <button type="button" className={linkClass} disabled={locked} onClick={onAdd}>
              <Plus aria-hidden className="h-3.5 w-3.5" />
              {addLabel}
            </button>
          ) : null}
          {tail}
        </>
      ) : null}
    </section>
  );
}

/** 有效期按几天几小时填；旧版带着分、秒的照原文改。 */
function ValidityFor({ value, problems, locked, onChange }: { value: string; problems: Record<string, string[]>; locked: boolean; onChange: (duration: string) => void }) {
  const [typed, setTyped] = useState(() => durationParts(value));
  const put = (change: Partial<{ days: string; hours: string }>) => {
    const next = { ...(typed ?? { days: '', hours: '' }), ...change };
    setTyped(next);
    onChange(durationOf(next.days, next.hours));
  };
  return (
    <Field label="多久以后失效" path={`${root}.finalRuleValidity.duration`} problems={problems} as="div">
      {typed ? (
        <span className="flex items-center gap-1.5 whitespace-nowrap type-body text-idpxyz-text">
          <Input value={typed.days} disabled={locked} inputMode="numeric" aria-label="天" className="type-value" onChange={(e) => put({ days: e.target.value })} />
          天
          <Input value={typed.hours} disabled={locked} inputMode="numeric" aria-label="小时" className="type-value" onChange={(e) => put({ hours: e.target.value })} />
          小时
        </span>
      ) : (
        <Input value={value} disabled={locked} className="font-mono type-value" onChange={(e) => onChange(e.target.value)} />
      )}
    </Field>
  );
}
