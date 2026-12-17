import { SystemVersionField } from './SystemVersionField';
import { useMemo, useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import type { ApiResult } from '../catalogue-api';
import { supportedTimeZones, timeZoneOptionsOf } from '../document-numbering/rows';
import { currentDisplayTimeZone, zoneLabel, zoneOffsetMinutes } from '../moment';
import { everyPage } from '../customs/every-page';
import { listVisibilityCatalogues, visibilityCatalogueConditions } from '../visibility/catalogue-api';
import type { ClaimTermRecord } from '../visibility/claim-api';
import { ClaimTermAdder } from '../visibility/ClaimTermAdder';
import { claimKindOptions, claimMaterialOptions, titlesWithClaimTerms } from '../visibility/claim-terms';
import { useRefdataNames } from '../use-refdata-names';
import { useClaimTerms } from '../visibility/use-claim-terms';
import { claimDeadlineKindLabels } from './presentation';
import { ExistingVersionsNote } from './ExistingVersionsNote';
import { policyKnownVersions } from './known-versions';
import { fetchPublicationVocabulary, type PublicationVocabularyResponseBody } from './publication-draft-api';
import { PublicationDraftFlow, type PublicationFormContext } from './PublicationDraftFlow';
import type { NewVersionStart } from './new-version';
import { Field, ProblemText, ReferencePicker, SearchableSelect, VocabularySelect, selectClass, useLoaded, type PickerOption } from './PublicationFormFields';
import { PickedItemProblems, PickMany } from './ReferenceChoices';
import { ResponsiblePartyInput } from './ReferenceSuggestions';
import { ScopePicker } from './ScopePicker';
import { listCustomerContracts, listReferenceConfigurations, listServiceProducts, commercialPolicyLoaders } from './api';
import {
  claimMaterialDirectory,
  claimDeadlineExample,
  claimKindWord,
  lossStartsOnDelivery,
  naturalDaysCalendar,
  naturalDaysZoneOf,
  rowLeavingLossUncovered,
  standardClaimKinds,
  startEventDirectoryOf,
} from './claim-deadline-terms';
import { ClaimCompensationRow } from './ClaimCompensationRow';
import { linesOf } from './picked-lines';
import { latestReferenceOptionsIn, noReferenceTitles, referenceTitlesOf, type ReferenceTitles } from './reference-titles';
import { customerContractObjectOptions, serviceProductObjectOptions } from './picker-options';
import { fieldProblemText } from './field-problem-text';
import { WallTimeField } from './party-registration-fields';
import {
  claimDeadlineTermsOf,
  deadlineRowNamesClaimKind,
  emptyServiceRuleDraft,
  serviceRuleCodesOf,
  serviceRuleEmptyTableNote,
  serviceRuleFieldPaths,
  serviceRuleLocalProblems,
  serviceRulePayloadOf,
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
  type ClaimCompensationDraft,
  type ClaimDeadlineDraft,
  type MinimumMaterialsDraft,
  type ServiceRuleAppliesTo,
  type ServiceRuleDraft,
} from './customer-service-rule-form';

const loadKnownVersions = commercialPolicyLoaders.CUSTOMER_SERVICE_RULE;

/**
 * 客户服务规则版本的逐字段表单（票 admin-write-faces/18；ADR-0101 决定八逐册裁形）。
 *
 * **为什么是逐字段表单、三张子表可加行**：低频、运营配置员操作、正文是两个引用加三张几行的表，不是矩阵。五步
 * （预览摘要 → 存为待批准 → 批准 → 发布）由公共半边 PublicationDraftFlow 走，本组件只摆版本壳五格与规则正文，
 * 草稿 → 载荷在 customer-service-rule-form.ts。
 *
 * **适用对象是二选一控件，恰一由服务端裁**：控件让操作者一次只能说「随某个服务产品」或「随某个客户合同」，那是
 * 呈现不是裁门——两键都填在这个控件上表达不出来，服务端对「两键恰一」那一格（customerServiceRule.applicability）
 * 的话照样挂在这里。同一个标识同时进壳上的指名引用（references.SERVICE_PRODUCT / CUSTOMER_CONTRACT），壳与正文
 * 的适用一致由服务端在发布写入前核，表单不替操作者抄第二遍。起始未选，不预选任何一种。
 *
 * **期限的每一格都从系统算得了的选项里选**：期限种类的下拉只吃服务端词表读口（票 20，`kind=CUSTOMER_SERVICE_RULE` 的
 * `kind` 一集）答的码 × 本页中文词表；起算事件是随产品发布的参考配置，按期限种类各有各的几件；日历是带时区的自然日，选时区。后两样
 * 不留手写：截止日由可见性与异常那边照它们算，写一个系统不认识的词，这条期限就登了也算不出来。早先手写的值照原样显出来，点明要重选。
 * 索赔类型与材料也只从候选里选：随产品的几种加上租户自己登记的，缺的就地登一个名字即选上，代码由系统给。让人自己写一串的话，同一件事
 * 在规则、可索赔范围与收讫里各有各的写法，对不上就核不了。早先手写的照原样留着，看得见也删得掉。
 *
 * **表单不算摘要、不收也不送批准人、不裁任何门**（伞票 07 硬句）：空字段、集外的码、引用在不在册一律送上去，
 * 预览口逐格 problems 回来挂到对应格旁；几张表合起来至少一行、每一种期限与每一种索赔类型至多一行是跨行的门，由
 * 构造门在预览上答成成因。本地只拦组不出载荷的格（localProblems）：编不进 JSON 整数的时长文本、换不成时刻的时刻格、换不成万分比与最小币单位的百分数和金额；
 * 时刻按操作者显示时区的本地墙钟填、送出 UTC（票 party-commercial-uiux/10）。几张表起始零行：无行是正文说得出的
 * 真话，预开一行会替操作者预设「这张表有内容」。无行读作什么随适用对象变（ADR-0176 决定二：挂产品即未登记、挂合同即
 * 继承产品版），零行提示照选定的那一种说；挂合同时另显「只收紧」提示（决定三），表单不比对两版孰严。
 */
export interface CustomerServiceRulePublicationFormProps {
  /** 载体到达「发布」那一步时回调，政策页借它切到客户服务规则册并重读。 */
  onPublished?: () => void;
  /** 基于目录里某一版预填（票 party-commercial-uiux/14）；换一次预填由页面换 key 重建本表单。 */
  start?: NewVersionStart<ServiceRuleDraft>;
}

const bodyPath = 'customerServiceRule';
const kind = 'CUSTOMER_SERVICE_RULE';

// 二选一控件的两格：取值就是载荷键名原词，与 customer-service-rule-form 的 ServiceRuleAppliesTo 同一套词。这是表单
// 自己的形状（正文两键之一），不是领域封闭集，所以不经词表。
const appliesToChoices: { value: Exclude<ServiceRuleAppliesTo, ''>; label: string; noun: string; shellKey: string }[] = [
  { value: 'serviceProduct', label: '随某个服务产品适用', noun: '服务产品', shellKey: 'SERVICE_PRODUCT' },
  { value: 'customerContract', label: '随某个客户合同适用', noun: '客户合同', shellKey: 'CUSTOMER_CONTRACT' },
];

export function CustomerServiceRulePublicationForm({ onPublished, start }: CustomerServiceRulePublicationFormProps) {
  const [draft, setDraft] = useState<ServiceRuleDraft>(start?.draft ?? emptyServiceRuleDraft());
  const patch = (change: Partial<ServiceRuleDraft>) => setDraft((current) => ({ ...current, ...change }));
  const patchDeadline = (index: number, change: Partial<ClaimDeadlineDraft>) =>
    setDraft((current) => withClaimDeadlineRowPatched(current, index, change));
  const patchMaterials = (index: number, change: Partial<MinimumMaterialsDraft>) =>
    setDraft((current) => withMinimumMaterialsRowPatched(current, index, change));
  const patchCompensation = (index: number, change: Partial<ClaimCompensationDraft>) =>
    setDraft((current) => withClaimCompensationRowPatched(current, index, change));
  // 金额照币种的小数位换算；目录读回来时重画一次，免得先填好的金额还停在「小数位没读到」。
  useRefdataNames();
  // 词表读一次、只读一次：表单打开时取一份，行再多也不重取。
  const vocabulary = useLoaded(loadServiceRuleVocabulary);
  const sets = vocabulary?.kind === 'outcome' ? vocabulary.body.sets : null;
  const kindCodes = sets === null ? null : serviceRuleCodesOf(sets, 'kind');
  const basisCodes = sets === null ? null : serviceRuleCodesOf(sets, 'basis');
  const chosen = appliesToChoices.find((choice) => choice.value === draft.appliesTo) ?? null;
  const tightenOnly = serviceRuleTightenOnlyNote(draft.appliesTo);
  const timeZone = currentDisplayTimeZone();
  // 这个对象已有哪些版本（票 party-commercial-uiux/15）：读不到就不提示，不报错。
  const knownAnswer = useLoaded(loadKnownVersions);
  const known = knownAnswer?.kind === 'outcome' ? policyKnownVersions(knownAnswer.body) : null;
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
  const uncoveredByLoss = rowLeavingLossUncovered(draft.claimDeadlines.map(claimDeadlineTermsOf), draft.appliesTo === 'customerContract');

  return (
    <PublicationDraftFlow
      kind="CUSTOMER_SERVICE_RULE"
      title="发布客户服务规则版本"
      assemblePayload={() => serviceRulePayloadOf(draft, timeZone)}
      localProblems={serviceRuleLocalProblems(draft, timeZone)}
      fieldPaths={serviceRuleFieldPaths(draft)}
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
      {({ problems, locked, versionNote }: PublicationFormContext) => (
        <div className="flex flex-col gap-5">
          <section className="flex flex-col gap-3">
            <h3 className="type-value font-medium text-idpxyz-text">版本信息</h3>
            <p className="type-caption text-idpxyz-textMuted">
              版本适用范围与生效区间说的是<strong>这一版</strong>
              本身。这一版引用的服务产品或客户合同取自下方「适用对象」，不用在这里另填。
            </p>
            <div className="grid grid-cols-2 gap-3">
              <Field label="规则编号 *" path="objectId" problems={problems}>
                <Input
                  value={draft.objectId}
                  disabled={locked}
                  className="font-mono type-value"
                  onChange={(event) => patch({ objectId: event.target.value })}
                />
              </Field>
              <SystemVersionField />
              {/* 范围独占一行：格里除了选单还有就地登记的两只输入框。 */}
              <div className="col-span-2">
                <ScopePicker
                  label="版本适用范围 *"
                  path="scope"
                  problems={problems}
                  value={draft.scope}
                  locked={locked}
                  onChange={(scope) => patch({ scope })}
                />
              </div>
              <WallTimeField
                label="版本生效起点 *"
                path="effectiveStartsAt"
                problems={problems}
                value={draft.effectiveStartsAt}
                locked={locked}
                timeZone={timeZone}
                plain
                onChange={(value) => patch({ effectiveStartsAt: value })}
              />
              <WallTimeField
                label="版本生效止点"
                path="effectiveEndsAt"
                problems={problems}
                value={draft.effectiveEndsAt}
                locked={locked}
                timeZone={timeZone}
                plain
                note="留空即持续有效。"
                onChange={(value) => patch({ effectiveEndsAt: value })}
              />
            </div>
            {versionNote}
          </section>

          <section className="flex flex-col gap-3">
            <h3 className="type-value font-medium text-idpxyz-text">规则正文（这一版的条款内容）</h3>
            <p className="type-caption text-idpxyz-textMuted">
              先选这条规则随哪个服务产品或客户合同适用，再填责任方与规则适用范围，然后填三张表：索赔期限说从哪件事起算、给几天，系统据此算出截止日；最低材料说每种索赔类型至少要交哪几件；赔付规则说责任认定之后赔多少，系统据此算出金额。三张表合起来至少要有一行。
            </p>
            <div className="grid grid-cols-2 gap-3">
              <Field label="适用对象 *" path={`${bodyPath}.applicability`} problems={problems}>
                <select
                  className={selectClass}
                  value={draft.appliesTo}
                  disabled={locked}
                  onChange={(event) => patch({ appliesTo: event.target.value as ServiceRuleAppliesTo })}
                >
                  <option value="">未选</option>
                  {appliesToChoices.map((choice) => (
                    <option key={choice.value} value={choice.value}>
                      {choice.label}
                    </option>
                  ))}
                </select>
              </Field>
              {chosen === null ? (
                <Field label="适用对象标识 *" path={`${bodyPath}.<serviceProduct | customerContract>`} problems={problems}>
                  <Input value="" disabled className="font-mono type-value" placeholder="先在左侧选定适用对象是产品还是合同" />
                </Field>
              ) : (
                <div>
                  {/* 按左侧选的那一类，从服务产品册或客户合同册里选，不手敲标识（票 party-commercial-uiux/13）；换一类即换一张选单。 */}
                  {chosen.value === 'serviceProduct' ? (
                    <ReferencePicker
                      label="适用的服务产品 *"
                      path={`${bodyPath}.${chosen.value}`}
                      problems={problems}
                      value={draft.appliesToId}
                      locked={locked}
                      onChange={(appliesToId) => patch({ appliesToId })}
                      load={listServiceProducts}
                      optionsOf={serviceProductObjectOptions}
                      emptyNote="还没有发布任何服务产品；先发布服务产品。"
                      readFace="服务产品册"
                    />
                  ) : (
                    <ReferencePicker
                      label="适用的客户合同 *"
                      path={`${bodyPath}.${chosen.value}`}
                      problems={problems}
                      value={draft.appliesToId}
                      locked={locked}
                      onChange={(appliesToId) => patch({ appliesToId })}
                      load={listCustomerContracts}
                      optionsOf={customerContractObjectOptions}
                      emptyNote="还没有发布任何客户合同；先发布客户合同。"
                      readFace="客户合同册"
                    />
                  )}
                  {/* 同一个标识也作版本上的指名引用送出；服务端核出两处不一致时点名的是那条引用，问题显在这一格下。 */}
                  {(problems[`references.${chosen.shellKey}`] ?? []).map((line) => (
                    <span key={line} className="block type-caption text-idpxyz-danger mt-1">
                      版本信息里的{chosen.noun}引用：<ProblemText problem={fieldProblemText(line)} />
                    </span>
                  ))}
                </div>
              )}
              <ResponsiblePartyInput
                label="责任方 *"
                path={`${bodyPath}.responsible`}
                problems={problems}
                value={draft.responsible}
                locked={locked}
                onChange={(responsible) => patch({ responsible })}
                hint="从公司主体或往来单位里选，或直接写标识；系统不核对它是否已登记。"
              />
              {/* 范围独占一行：格里除了选单还有就地登记的两只输入框。 */}
              <div className="col-span-2">
                <ScopePicker
                  label="规则适用范围 *"
                  path={`${bodyPath}.scope`}
                  problems={problems}
                  value={draft.ruleScope}
                  locked={locked}
                  onChange={(ruleScope) => patch({ ruleScope })}
                />
              </div>
            </div>
            {tightenOnly === null ? null : (
              <p className="type-caption text-idpxyz-text rounded border border-idpxyz-border px-3 py-2">{tightenOnly}</p>
            )}

            <div className="flex items-center justify-between">
              <h4 className="type-body font-medium text-idpxyz-text">索赔期限（{draft.claimDeadlines.length} 行）</h4>
              <Button variant="outline" disabled={locked} onClick={() => setDraft(withClaimDeadlineRowAdded)}>
                加一行
              </Button>
            </div>
            {draft.claimDeadlines.length === 0 ? (
              <p className="type-caption text-idpxyz-textMuted">
                {serviceRuleEmptyTableNote(draft.appliesTo)}每一种期限一行；首次索赔期限可以给某一种索赔类型单列一行，单列的先于「全部类型」那一行。
              </p>
            ) : null}
            {draft.claimDeadlines.map((row, index) => (
              <ClaimDeadlineRow
                key={index}
                index={index}
                row={row}
                problems={problems}
                locked={locked}
                kindCodes={kindCodes}
                vocabulary={vocabulary}
                candidates={candidates}
                claimKinds={claimKinds}
                onAddLossRow={index === uncoveredByLoss ? () => setDraft((current) => withLossDeadlineRowAdded(current, index)) : undefined}
                onChange={(change) => patchDeadline(index, change)}
                onRemove={() => setDraft((current) => withClaimDeadlineRowRemoved(current, index))}
              />
            ))}

            <div className="flex items-center justify-between">
              <h4 className="type-body font-medium text-idpxyz-text">最低材料（{draft.minimumMaterials.length} 行）</h4>
              <Button variant="outline" disabled={locked} onClick={() => setDraft(withMinimumMaterialsRowAdded)}>
                加一行
              </Button>
            </div>
            {draft.minimumMaterials.length === 0 ? (
              <p className="type-caption text-idpxyz-textMuted">
                {serviceRuleEmptyTableNote(draft.appliesTo)}每一种索赔类型只能有一行；每行至少一项材料，且不能重复。
              </p>
            ) : null}
            {draft.minimumMaterials.map((row, index) => (
              <MinimumMaterialsRow
                key={index}
                index={index}
                row={row}
                problems={problems}
                locked={locked}
                candidates={candidates}
                claimKinds={claimKinds}
                onChange={(change) => patchMaterials(index, change)}
                onRemove={() => setDraft((current) => withMinimumMaterialsRowRemoved(current, index))}
              />
            ))}

            <div className="flex items-center justify-between">
              <h4 className="type-body font-medium text-idpxyz-text">赔付规则（{draft.claimCompensations.length} 行）</h4>
              <Button variant="outline" disabled={locked} onClick={() => setDraft(withClaimCompensationRowAdded)}>
                加一行
              </Button>
            </div>
            {draft.claimCompensations.length === 0 ? (
              <p className="type-caption text-idpxyz-textMuted">
                {serviceRuleEmptyTableNote(draft.appliesTo)}没有登记赔付规则的索赔，系统算不出该赔多少，要核定的人逐笔填金额并写明依据。
              </p>
            ) : (
              <p className="type-caption text-idpxyz-textMuted">
                每一种索赔类型一行，另可有一行管全部类型；单列的先用。规则照接单那一刻固定：之后再改，不影响已经接的包裹。
              </p>
            )}
            {draft.claimCompensations.map((row, index) => (
              <ClaimCompensationRow
                key={index}
                index={index}
                path={`${bodyPath}.claimCompensations[${index}]`}
                row={row}
                problems={problems}
                locked={locked}
                basisCodes={basisCodes}
                vocabulary={vocabulary}
                kindField={
                  <ClaimKindField
                    label="索赔类型"
                    path={`${bodyPath}.claimCompensations[${index}].claimKind`}
                    emptyOption="全部类型"
                    claimKinds={claimKinds}
                    value={row.claimKind}
                    problems={problems}
                    locked={locked}
                    onChange={(claimKind) => patchCompensation(index, { claimKind })}
                  />
                }
                onChange={(change) => patchCompensation(index, change)}
                onRemove={() => setDraft((current) => withClaimCompensationRowRemoved(current, index))}
              />
            ))}
          </section>
        </div>
      )}
    </PublicationDraftFlow>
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

interface ClaimKinds {
  options: PickerOption[];
  terms: readonly ClaimTermRecord[];
  termsUnread: boolean;
  /** 这种类型有没有哪份合同登记过可以索赔；册读不到时答 null，不替它说没有。 */
  covered: (code: string) => boolean | null;
}

/** 索赔类型的候选：产品自带的、租户自己登记的，加上各合同在「索赔资格与授权」里写过的。后两本册哪一本读不到就少哪一截。 */
function useClaimKinds(terms: readonly ClaimTermRecord[], termsUnread: boolean): ClaimKinds {
  const answer = useLoaded(loadCoveredClaimKinds, { domain: 'visibility', fresh: true });
  const covered = answer?.kind === 'outcome' ? answer.body : null;
  return useMemo(
    () => ({
      options: claimKindOptions(terms, covered ?? []),
      terms,
      termsUnread,
      covered: (code) => (covered === null ? null : covered.includes(code)),
    }),
    [covered, terms, termsUnread],
  );
}

const note = 'block type-body text-idpxyz-breadcrumb mt-1';
const shippedKindNames = standardClaimKinds.map((code) => claimKindWord(code));
const termsUnreadNote = '暂时读不到本公司自己登记的那几种，刷新后再看。';

/** 索赔类型一格：从候选里选，缺的就地登一种。选了一种没有哪份合同能索赔的类型时提一句：那一行登了也用不上。 */
function ClaimKindField({
  label,
  path,
  emptyOption,
  claimKinds,
  value,
  problems,
  locked,
  onChange,
}: {
  label: string;
  path: string;
  emptyOption?: string;
  claimKinds: ClaimKinds;
  value: string;
  problems: Record<string, string[]>;
  locked: boolean;
  onChange: (value: string) => void;
}) {
  const code = value.trim();
  const unused = code !== '' && !standardClaimKinds.includes(code) && claimKinds.covered(code) === false;
  return (
    <div>
      <Field label={label} path={path} problems={problems} as="div">
        <SearchableSelect
          ariaLabel={label}
          options={claimKinds.options}
          value={value}
          disabled={locked}
          emptyLabel={emptyOption}
          unknownLabel={`${code}（早先手写的）`}
          onChange={onChange}
        />
      </Field>
      {claimKinds.termsUnread ? <span className={note}>{termsUnreadNote}</span> : null}
      {unused ? (
        <span className={note}>
          没有哪份合同登记过可以按「{claimKinds.options.find((option) => option.value === code)?.label ?? code}」索赔，这一行现在用不上；到「索赔资格与授权」把它加进可索赔范围。
        </span>
      ) : null}
      {locked ? null : <ClaimTermAdder kind="CLAIM_KIND" terms={claimKinds.terms} shipped={shippedKindNames} onAdded={(term) => onChange(term.ref)} />}
    </div>
  );
}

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
      ? '先选期限种类。'
      : starts.length === 0
        ? '暂时读不到候选，请刷新页面再试。'
        : '';
  return (
    <div className="rounded border border-idpxyz-border p-3 flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className="type-body text-idpxyz-textMuted">
          期限第 {index + 1} 行
        </span>
        <Button variant="outline" disabled={locked} onClick={onRemove}>
          删这一行
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <VocabularySelect
          label="期限种类 *"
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
            label="索赔类型"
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
        <Field label="天数 *" path={`${rowPath}.days`} problems={problems}>
          <Input
            value={row.days}
            disabled={locked}
            inputMode="numeric"
            className="type-value"
            placeholder="例如 14；按自然日数，周末与节假日都算"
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
  onRemove,
}: {
  index: number;
  row: MinimumMaterialsDraft;
  problems: Record<string, string[]>;
  locked: boolean;
  candidates: Candidates;
  claimKinds: ClaimKinds;
  onChange: (change: Partial<MinimumMaterialsDraft>) => void;
  onRemove: () => void;
}) {
  const rowPath = `${bodyPath}.minimumMaterials[${index}]`;
  const rowLines = problems[rowPath] ?? [];
  return (
    <div className="rounded border border-idpxyz-border p-3 flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className="type-body text-idpxyz-textMuted">
          材料第 {index + 1} 行
        </span>
        <Button variant="outline" disabled={locked} onClick={onRemove}>
          删这一行
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <ClaimKindField
          label="索赔类型 *"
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
                onAdded={(term) => onChange({ materials: [...new Set([...linesOf(row.materials), term.ref])].join('\n') })}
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

// 时区候选全表有几百项，每行每次渲染重算太费，按操作者显示时区算一次留着。操作者自己的时区排最前：多半就是它，但不预选。
let calendarOptionsFor: { zone: string; options: PickerOption[] } | null = null;

function calendarOptions(): PickerOption[] {
  const present = currentDisplayTimeZone();
  if (calendarOptionsFor?.zone === present) return calendarOptionsFor.options;
  const now = new Date();
  const zones = timeZoneOptionsOf(
    supportedTimeZones(present),
    (zone) => zoneLabel(zone, now),
    (zone) => zoneOffsetMinutes(now, zone),
  );
  const options = [...zones.filter(({ zone }) => zone === present), ...zones.filter(({ zone }) => zone !== present)].map(({ zone, label }) => ({
    value: naturalDaysCalendar(zone),
    label,
  }));
  calendarOptionsFor = { zone: present, options };
  return options;
}

// 稳定的函数引用，理由同下。
async function loadCoveredClaimKinds(): Promise<ApiResult<string[]>> {
  const answer = await everyPage(
    (after) => listVisibilityCatalogues(visibilityCatalogueConditions('CLAIM_ELIGIBILITY'), after),
    (body) => body.catalogues,
  );
  return answer.kind === 'outcome' ? { ...answer, body: [...new Set(answer.body.flatMap((row) => row.coveredKinds))] } : answer;
}

// 稳定的函数引用：useLoaded 以它为依赖，写成内联箭头会每次渲染重取。
function loadServiceRuleVocabulary(): Promise<ApiResult<PublicationVocabularyResponseBody>> {
  return fetchPublicationVocabulary('CUSTOMER_SERVICE_RULE');
}
