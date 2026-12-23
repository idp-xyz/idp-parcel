import { useMemo, useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { Button, Input } from '@idpxyz/ui-primitives';
import type { ApiResult } from '../catalogue-api';
import type { ClaimTermRecord } from '../visibility/claim-api';
import { ClaimTermAdder } from '../visibility/ClaimTermAdder';
import { claimMaterialOptions, titlesWithClaimTerms } from '../visibility/claim-terms';
import { useRefdataNames } from '../use-refdata-names';
import { useClaimTerms } from '../visibility/use-claim-terms';
import { claimDeadlineKindLabels } from './presentation';
import { fetchPublicationVocabulary, type PublicationVocabularyResponseBody } from './publication-draft-api';
import { Field, Problems, ProblemText, ReferencePicker, SearchableSelect, VocabularySelect, selectClass, useLoaded, type PickerOption } from './PublicationFormFields';
import { PickedItemProblems, PickMany } from './ReferenceChoices';
import { ResponsiblePartyInput } from './ReferenceSuggestions';
import { ScopePicker } from './ScopePicker';
import { listCustomerContracts, listReferenceConfigurations, listServiceProducts } from './api';
import {
  claimMaterialDirectory,
  claimDeadlineExample,
  lossStartsOnDelivery,
  naturalDaysZoneOf,
  rowLeavingLossUncovered,
  startEventDirectoryOf,
} from './claim-deadline-terms';
import type { ClaimCompensationDraft } from './claim-compensation-form';
import { ClaimCompensationRow, customerCompensationWords } from './ClaimCompensationRow';
import { ClaimKindField, termsUnreadNote, useClaimKinds, type ClaimKinds } from './ClaimKindField';
import { calendarOptions } from './natural-days-options';
import { linesOf } from './picked-lines';
import { latestReferenceOptionsIn, noReferenceTitles, referenceTitlesOf, type ReferenceTitles } from './reference-titles';
import { customerContractObjectOptions, serviceProductObjectOptions } from './picker-options';
import { fieldProblemText } from './field-problem-text';
import { linkClass } from './party-workspace-parts';
import { Hint } from './PublicationRun';
import type { RuleFieldsProps } from './RuleSheet';
import {
  claimDeadlineTermsOf,
  deadlineRowNamesClaimKind,
  serviceRuleCodesOf,
  serviceRuleTightenOnlyNote,
  withClaimCompensationRowAdded,
  withClaimCompensationRowPatched,
  withClaimCompensationRowRemoved,
  withClaimDeadlineRowAdded,
  withClaimDeadlineRowPatched,
  withClaimDeadlineRowRemoved,
  withLossDeadlineRowAdded,
  withMinimumMaterialsRowAdded,
  withMinimumMaterialsRowPatched,
  withMinimumMaterialsRowRemoved,
  type ClaimDeadlineDraft,
  type MinimumMaterialsDraft,
  type ServiceRuleAppliesTo,
  type ServiceRuleDraft,
} from './customer-service-rule-form';


const bodyPath = 'customerServiceRule';
const kind = 'CUSTOMER_SERVICE_RULE';
const targets = [
  { value: 'serviceProduct', label: '按产品定', shellKey: 'SERVICE_PRODUCT' },
  { value: 'customerContract', label: '按合同定', shellKey: 'CUSTOMER_CONTRACT' },
] as const;

/** 三张表各一段：没有行就只剩标题和「加」，空着算什么写在标题下。 */
const Part = ({ title, note, add, locked, onAdd, children }: { title: string; note: string; add: string; locked: boolean; onAdd: () => void; children?: ReactNode }) => (
  <section className="space-y-2">
    <h3 className="type-value font-medium text-idpxyz-text">{title}</h3>
    <p className="type-body text-idpxyz-breadcrumb">{note}</p>
    {children}
    <button type="button" className={linkClass} disabled={locked} onClick={onAdd}>
      <Plus aria-hidden className="h-3.5 w-3.5" />
      {add}
    </button>
  </section>
);

/** 客户服务规则的格子：按产品还是按合同、谁负责，再写索赔几天内提、要交什么、赔多少。候选只从系统算得了的里面选。 */
export function ServiceRuleFields({ draft, patch, problems, locked }: RuleFieldsProps<ServiceRuleDraft>) {
  const patchDeadline = (index: number, change: Partial<ClaimDeadlineDraft>) => patch((now) => withClaimDeadlineRowPatched(now, index, change));
  const patchMaterials = (index: number, change: Partial<MinimumMaterialsDraft>) => patch((now) => withMinimumMaterialsRowPatched(now, index, change));
  const addMaterial = (index: number, material: string) =>
    patch((now) => withMinimumMaterialsRowPatched(now, index, { materials: [...new Set([...linesOf(now.minimumMaterials[index]?.materials ?? ''), material])].join('\n') }));
  const patchCompensation = (index: number, change: Partial<ClaimCompensationDraft>) => patch((now) => withClaimCompensationRowPatched(now, index, change));
  // 金额照币种的小数位换算；目录读回来时重画一次，免得先填好的金额还停在「小数位没读到」。
  useRefdataNames();
  const vocabulary = useLoaded(loadServiceRuleVocabulary);
  const sets = vocabulary?.kind === 'outcome' ? vocabulary.body.sets : null;
  const kindCodes = sets === null ? null : serviceRuleCodesOf(sets, 'kind');
  const basisCodes = sets === null ? null : serviceRuleCodesOf(sets, 'basis');
  const references = useLoaded(listReferenceConfigurations);
  const released = references?.kind === 'outcome' ? references.body : null;
  const { terms, unread: termsUnread } = useClaimTerms();
  const titles = useMemo(() => titlesWithClaimTerms(released ? referenceTitlesOf(released) : noReferenceTitles, terms), [released, terms]);
  const candidates: Candidates = {
    in: (directory) => (released ? latestReferenceOptionsIn(released, directory) : []),
    materials: useMemo(() => claimMaterialOptions(released, terms), [released, terms]),
    titles,
    loading: references === null,
    terms,
    termsUnread,
  };
  const claimKinds = useClaimKinds(terms, termsUnread);
  const byContract = draft.appliesTo === 'customerContract';
  const uncoveredByLoss = rowLeavingLossUncovered(draft.claimDeadlines.map(claimDeadlineTermsOf), byContract);
  const [apart] = useState(draft.ruleScope !== '' && draft.ruleScope !== draft.scope);
  const chosen = targets.find((t) => t.value === draft.appliesTo);
  const target = `${bodyPath}.${draft.appliesTo}`;
  const targetProblems = chosen ? { ...problems, [target]: [...(problems[target] ?? []), ...(problems[`references.${chosen.shellKey}`] ?? [])] } : problems;
  const blank = byContract ? '空着就照产品那一份的来。' : '空着就是没有规定。';
  return (
    <>
      <div className="space-y-2" data-wrong={problems[`${bodyPath}.applicability`]?.length ? '' : undefined}>
        <span className="block type-body text-idpxyz-text">
          给谁定<span className="ml-0.5 text-idpxyz-danger">*</span>
        </span>
        <div role="group" aria-label="给谁定" className="bp-seg w-fit type-body">
          {targets.map((t) => (
            <button key={t.value} type="button" disabled={locked} aria-pressed={draft.appliesTo === t.value} onClick={() => patch(draft.appliesTo === t.value ? {} : { appliesTo: t.value, appliesToId: '' })}>
              {t.label}
            </button>
          ))}
        </div>
        {(problems[`${bodyPath}.applicability`] ?? []).slice(0, 1).map((line) => (
          <span key={line} className="block type-body text-idpxyz-danger">
            {fieldProblemText(line).text}
          </span>
        ))}
        {byContract ? <Hint>{serviceRuleTightenOnlyNote(draft.appliesTo)}</Hint> : null}
      </div>
      {draft.appliesTo === 'serviceProduct' ? (
        <ReferencePicker label="哪个产品 *" path={target} problems={targetProblems} value={draft.appliesToId} locked={locked} onChange={(appliesToId) => patch({ appliesToId })} load={listServiceProducts} optionsOf={serviceProductObjectOptions} emptyNote="还没有发布产品，先去「产品与渠道」新增。" readFace="服务产品" />
      ) : byContract ? (
        <ReferencePicker label="哪份合同 *" path={target} problems={targetProblems} value={draft.appliesToId} locked={locked} onChange={(appliesToId) => patch({ appliesToId })} load={listCustomerContracts} optionsOf={customerContractObjectOptions} emptyNote="还没有发布合同，先去「客户与合同」签。" readFace="客户合同" />
      ) : null}
      <ResponsiblePartyInput label="由谁负责 *" path={`${bodyPath}.responsible`} problems={problems} value={draft.responsible} locked={locked} hint="选公司或单位，也可以写部门、岗位" onChange={(responsible) => patch({ responsible })} />
      {apart ? <ScopePicker label="规则管哪个范围" must path={`${bodyPath}.scope`} problems={problems} value={draft.ruleScope} locked={locked} note="上一版在这里记的范围和业务范围不同，照原样带过来。" onChange={(ruleScope) => patch({ ruleScope })} /> : null}
      <Part title="几天内要提" note={blank} add="加一种期限" locked={locked} onAdd={() => patch(withClaimDeadlineRowAdded(draft))}>
        {draft.claimDeadlines.map((row, index) => (
          <ClaimDeadlineRow
            key={index}
            {...{ index, row, problems, locked, kindCodes, vocabulary, candidates, claimKinds }}
            onAddLossRow={index === uncoveredByLoss ? () => patch(withLossDeadlineRowAdded(draft, index)) : undefined}
            onChange={(change) => patchDeadline(index, change)}
            onRemove={() => patch(withClaimDeadlineRowRemoved(draft, index))}
          />
        ))}
      </Part>
      <Part title="至少要交什么" note={blank} add="加一种索赔" locked={locked} onAdd={() => patch(withMinimumMaterialsRowAdded(draft))}>
        {draft.minimumMaterials.map((row, index) => (
          <MinimumMaterialsRow key={index} {...{ index, row, problems, locked, candidates, claimKinds }} onChange={(change) => patchMaterials(index, change)} onMaterial={(material) => addMaterial(index, material)} onRemove={() => patch(withMinimumMaterialsRowRemoved(draft, index))} />
        ))}
      </Part>
      <Part title="赔多少" note={byContract ? blank : '空着的话系统算不出赔多少，核定的人要逐笔填金额并写明依据。'} add="加一条赔付" locked={locked} onAdd={() => patch(withClaimCompensationRowAdded(draft))}>
        {draft.claimCompensations.map((row, index) => (
          <ClaimCompensationRow
            key={index}
            path={`${bodyPath}.claimCompensations[${index}]`}
            book={kind}
            words={customerCompensationWords}
            {...{ index, row, problems, locked, basisCodes, vocabulary }}
            kindField={
              <ClaimKindField label="哪种索赔" path={`${bodyPath}.claimCompensations[${index}].claimKind`} emptyOption="全部类型" claimKinds={claimKinds} value={row.claimKind} problems={problems} locked={locked} onChange={(claimKind) => patchCompensation(index, { claimKind })} />
            }
            onChange={(change) => patchCompensation(index, change)}
            onRemove={() => patch(withClaimCompensationRowRemoved(draft, index))}
          />
        ))}
      </Part>
      <Problems lines={problems[bodyPath]} />
      <Hint>按接单那一刻的规则算，以后再改不影响已经接的包裹。</Hint>
    </>
  );
}

/** 随产品发布的候选：按目录取，加上全部引用串的名称；材料那一格另并上租户自己登记的。 */
interface Candidates {
  in: (directory: string) => PickerOption[];
  materials: PickerOption[];
  titles: ReferenceTitles;
  loading: boolean;
  terms: readonly ClaimTermRecord[];
  termsUnread: boolean;
}

const note = 'block type-body text-idpxyz-breadcrumb mt-1';

// 一行索赔期限：期限种类、（首次索赔才有的）索赔类型、起算事件、天数、按哪个时区数天，外加删行；行本身（claimDeadlines[i]）被点名时
// 显在行下。填全了举一个例子，让人看得见截止落在哪一天。
function ClaimDeadlineRow({
  index,
  row,
  problems,
  locked,
  kindCodes,
  vocabulary,
  candidates,
  claimKinds,
  onAddLossRow,
  onChange,
  onRemove,
}: {
  index: number;
  row: ClaimDeadlineDraft;
  problems: Record<string, string[]>;
  locked: boolean;
  kindCodes: string[] | null;
  vocabulary: ApiResult<PublicationVocabularyResponseBody> | null;
  candidates: Candidates;
  claimKinds: ClaimKinds;
  /** 这一行从签收起算、又没有给丢失单列时给：点了在它后面加一行。 */
  onAddLossRow?: () => void;
  onChange: (change: Partial<ClaimDeadlineDraft>) => void;
  onRemove: () => void;
}) {
  const rowPath = `${bodyPath}.claimDeadlines[${index}]`;
  const rowLines = problems[rowPath] ?? [];
  const startsIn = (kind: string) => {
    const directory = startEventDirectoryOf(kind);
    return directory === null ? [] : candidates.in(directory);
  };
  const starts = startsIn(row.kind);
  const terms = claimDeadlineTermsOf(row);
  const example = claimDeadlineExample(terms, candidates.titles, new Date());
  const startNote = candidates.loading
    ? '正在读取候选…'
    : row.kind === ''
      ? '先选哪种期限'
      : starts.length === 0
        ? '暂时读不到候选，请刷新页面再试。'
        : '';
  return (
    <div className="rounded border border-idpxyz-border p-3 flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className="type-body text-idpxyz-textMuted">
          第 {index + 1} 种期限
        </span>
        <Button type="button" variant="outline" disabled={locked} onClick={onRemove}>
          去掉
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <VocabularySelect
          label="哪种期限 *"
          path={`${rowPath}.kind`}
          setName="kind"
          kind={kind}
          codes={kindCodes}
          vocabulary={vocabulary}
          labels={claimDeadlineKindLabels}
          problems={problems}
          value={row.kind}
          locked={locked}
          onChange={(next) => {
            // 资料补充与结论复核各只有一件可起算的事，选了种类就填上，不让人再点一次。
            const only = startsIn(next);
            onChange(only.length === 1 && next !== row.kind ? { kind: next, startEvent: only[0].value } : { kind: next });
          }}
        />
        {deadlineRowNamesClaimKind(row) ? (
          <ClaimKindField
            label="哪种索赔"
            path={`${rowPath}.claimKind`}
            emptyOption="全部类型"
            claimKinds={claimKinds}
            value={row.claimKind}
            problems={problems}
            locked={locked}
            onChange={(claimKind) => onChange({ claimKind })}
          />
        ) : null}
        <Field label="从哪件事起算 *" path={`${rowPath}.startEvent`} problems={problems}>
          <SearchableSelect
            options={starts}
            value={row.startEvent}
            disabled={locked || starts.length === 0}
            unknownLabel={candidates.titles.has(row.startEvent) ? `${candidates.titles.get(row.startEvent)}（旧版）` : `${row.startEvent}（系统算不出，请重选）`}
            onChange={(startEvent) => onChange({ startEvent })}
          />
          {startNote ? <span className={note}>{startNote}</span> : null}
        </Field>
        <Field label="几天 *" path={`${rowPath}.days`} problems={problems}>
          <Input
            value={row.days}
            disabled={locked}
            inputMode="numeric"
            className="type-value"
            placeholder="例如 14，周末节假日都算"
            onChange={(event) => onChange({ days: event.target.value })}
          />
        </Field>
        <Field label="按哪个时区数天 *" path={`${rowPath}.calendar`} problems={problems}>
          <SearchableSelect
            options={calendarOptions()}
            value={row.calendar}
            disabled={locked}
            unknownLabel={naturalDaysZoneOf(row.calendar) ?? `${row.calendar}（系统算不出，请重选）`}
            onChange={(calendar) => onChange({ calendar })}
          />
        </Field>
      </div>
      {example ? <p className="type-body text-idpxyz-text">{example}</p> : null}
      {lossStartsOnDelivery(terms) ? (
        <p className="type-body text-idpxyz-danger">丢失的包裹不会有签收，从签收起算就算不出截止日。请换成别的起算事件。</p>
      ) : null}
      {onAddLossRow ? (
        <div className="flex flex-wrap items-center gap-2 type-body text-idpxyz-text">
          <span>丢失的包裹不会有签收，这一行对它算不出截止日。</span>
          {locked ? null : (
            <Button variant="outline" size="sm" type="button" onClick={onAddLossRow}>
              给丢失单列一行
            </Button>
          )}
        </div>
      ) : null}
      {rowLines.map((line) => (
        <span key={line} className="block type-caption text-idpxyz-danger">
          <ProblemText problem={fieldProblemText(line)} />
        </span>
      ))}
    </div>
  );
}

const leftoverMaterialWords = { button: '', label: '早先手写的材料，一行一种' };

// 一行最低材料：一种索赔类型 + 至少要交的几件材料，外加删行；行本身与清单某一项被点名时各显各处。
function MinimumMaterialsRow({
  index,
  row,
  problems,
  locked,
  candidates,
  claimKinds,
  onChange,
  onMaterial,
  onRemove,
}: {
  index: number;
  row: MinimumMaterialsDraft;
  problems: Record<string, string[]>;
  locked: boolean;
  candidates: Candidates;
  claimKinds: ClaimKinds;
  onChange: (change: Partial<MinimumMaterialsDraft>) => void;
  /** 就地登好的一种材料，加进这一行。 */
  onMaterial: (material: string) => void;
  onRemove: () => void;
}) {
  const rowPath = `${bodyPath}.minimumMaterials[${index}]`;
  const rowLines = problems[rowPath] ?? [];
  return (
    <div className="rounded border border-idpxyz-border p-3 flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className="type-body text-idpxyz-textMuted">
          第 {index + 1} 种索赔
        </span>
        <Button type="button" variant="outline" disabled={locked} onClick={onRemove}>
          去掉
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <ClaimKindField
          label="哪种索赔 *"
          path={`${rowPath}.claimKind`}
          claimKinds={claimKinds}
          value={row.claimKind}
          problems={problems}
          locked={locked}
          onChange={(claimKind) => onChange({ claimKind })}
        />
      </div>
      <Field label="至少要交的材料 *（可多选）" path={`${rowPath}.materials[j]`} problems={problems} as="div">
        {candidates.loading ? (
          <span className={note}>正在读取候选…</span>
        ) : (
          <>
            <PickMany
              options={candidates.materials}
              text={row.materials}
              locked={locked}
              own="leftover"
              words={leftoverMaterialWords}
              onChange={(materials) => onChange({ materials })}
            />
            {candidates.termsUnread ? <span className={note}>{termsUnreadNote}</span> : null}
            {locked ? null : (
              <ClaimTermAdder
                kind="CLAIM_MATERIAL"
                terms={candidates.terms}
                shipped={candidates.in(claimMaterialDirectory).map((option) => option.label)}
                onAdded={(term) => onMaterial(term.ref)}
              />
            )}
          </>
        )}
        <PickedItemProblems
          items={linesOf(row.materials)}
          pathOf={(item) => `${rowPath}.materials[${item}]`}
          problems={problems}
          titleOf={(material) => candidates.titles.get(material) ?? material}
        />
      </Field>
      {rowLines.map((line) => (
        <span key={line} className="block type-caption text-idpxyz-danger">
          <ProblemText problem={fieldProblemText(line)} />
        </span>
      ))}
    </div>
  );
}

// 稳定的函数引用：useLoaded 以它为依赖，写成内联箭头会每次渲染重取。
function loadServiceRuleVocabulary(): Promise<ApiResult<PublicationVocabularyResponseBody>> {
  return fetchPublicationVocabulary('CUSTOMER_SERVICE_RULE');
}
