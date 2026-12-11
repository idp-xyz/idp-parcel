// 把一份产品模板带进接单规则包草稿的纯逻辑；组件在 AcceptanceRulePackagePublicationForm.tsx。
//
// 模板只带与租户无关的三张表：规则引用表里引提交条件的那一行、适用的校验组、各类判断的时点语义。带出是往草稿里添，
// 不清掉人已经填的：别的规则行、已勾的组、时点行上填好的政策版本都留着。只有一处会改写人填过的字——同一类判断的时点行
// 服务端只收一行，模板带了这类判断，就把那一行的语义换成模板的。
//
// 换一份模板再带时，上一份**添进来的**规则行与校验组先撤掉：一个服务产品只属一类，两类产品的提交条件并排留着，委托就得
// 同时满足两套；提交条件撤了而「必要资料」组还勾着，这一组就没有东西可判。撤的只是上一次带出实际添的那些——草稿里原本
// 就有的同样的行、原本就勾着的组不是模板的，不动。时点行不撤：语义之外那一格是人填的。

import type { ProductTemplateRecord } from './api';
import type { AcceptanceRulePackageDraft } from './acceptance-rule-package-form';

interface RuleRow {
  category: string;
  reference: string;
}

/** 一次带出的记录：带的是哪一份，以及它实际添进草稿的规则行与校验组（换模板时只撤这些）。 */
export interface AppliedProductTemplate {
  template: ProductTemplateRecord;
  rules: RuleRow[];
  groups: string[];
}

const sameRule = (left: RuleRow, right: RuleRow) => left.category === right.category && left.reference === right.reference;

export function applyProductTemplate(
  draft: AcceptanceRulePackageDraft,
  template: ProductTemplateRecord,
  previous: AppliedProductTemplate | null = null,
): { draft: AcceptanceRulePackageDraft; applied: AppliedProductTemplate } {
  const carried = template.acceptanceRulePackage;
  const previousRules = previous?.rules ?? [];
  const previousGroups = previous?.groups ?? [];

  const withdrawnRules = previousRules.filter((rule) => !carried.rules.some((kept) => sameRule(kept, rule)));
  // 一格都没填的规则行是空草稿自带的占位，模板添了行就不再留它。
  const keptRules = draft.body.rules.filter(
    (rule) => (rule.category !== '' || rule.reference.trim() !== '') && !withdrawnRules.some((gone) => sameRule(gone, rule)),
  );
  const addedRules = carried.rules.filter((rule) => !keptRules.some((row) => sameRule(row, rule)));
  const rules = [...keptRules, ...addedRules.map((rule) => ({ ...rule }))];

  const withdrawnGroups = previousGroups.filter((group) => !carried.applicableGroups.includes(group));
  const keptGroups = draft.acceptanceContent.applicableGroups.filter((group) => !withdrawnGroups.includes(group));
  const addedGroups = carried.applicableGroups.filter((group) => !keptGroups.includes(group));

  const asOfPolicies = draft.asOfPolicies.map((row) => {
    const match = carried.asOfPolicies.find((policy) => policy.judgment === row.judgment);
    return match ? { ...row, semantics: match.semantics } : row;
  });
  for (const policy of carried.asOfPolicies) {
    if (!asOfPolicies.some((row) => row.judgment === policy.judgment)) {
      asOfPolicies.push({ judgment: policy.judgment, semantics: policy.semantics, policyVersion: '' });
    }
  }

  const untouchedRules = addedRules.length === 0 && withdrawnRules.length === 0;
  return {
    draft: {
      ...draft,
      // 既没添行也没撤行时规则表原样不动，连占位的空行也留着；撤到一行不剩就补回一行空的，正文不许零行。
      body: { ...draft.body, rules: untouchedRules ? draft.body.rules : rules.length > 0 ? rules : [{ category: '', reference: '' }] },
      acceptanceContent: { ...draft.acceptanceContent, applicableGroups: [...keptGroups, ...addedGroups] },
      asOfPolicies,
    },
    applied: {
      template,
      // 上一次添的、这一份也带的，仍算模板添的：同一份连带两遍不该把它们记成人自己的。
      rules: [...previousRules.filter((rule) => carried.rules.some((kept) => sameRule(kept, rule))), ...addedRules],
      groups: [...previousGroups.filter((group) => carried.applicableGroups.includes(group)), ...addedGroups],
    },
  };
}

/** 模板下拉的一项：值是模板自己的引用串，同一类产品的各版各列一项。 */
export function productTemplateOptions(templates: ProductTemplateRecord[]): { value: string; label: string }[] {
  return templates.map((template) => ({ value: template.citation, label: `${template.title} · 第 ${template.version} 版` }));
}

/** 带出之后顶上那句话里的数：这份模板带了几行规则、几个组、几行时点。 */
export function productTemplateCarries(template: ProductTemplateRecord): string {
  const carried = template.acceptanceRulePackage;
  const parts: string[] = [];
  if (carried.rules.length > 0) parts.push(`规则引用 ${carried.rules.length} 行`);
  if (carried.applicableGroups.length > 0) parts.push(`适用的校验组 ${carried.applicableGroups.length} 个`);
  if (carried.asOfPolicies.length > 0) parts.push(`时点策略 ${carried.asOfPolicies.length} 行`);
  return parts.join('、');
}
