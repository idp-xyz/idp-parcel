import { useMemo } from 'react';
import type { ApiResult } from '../catalogue-api';
import { everyPage } from '../customs/every-page';
import { listVisibilityCatalogues, visibilityCatalogueConditions } from '../visibility/catalogue-api';
import type { ClaimTermRecord } from '../visibility/claim-api';
import { ClaimTermAdder } from '../visibility/ClaimTermAdder';
import { claimKindOptions } from '../visibility/claim-terms';
import { claimKindWord, standardClaimKinds } from './claim-deadline-terms';
import { Field, SearchableSelect, useLoaded, type PickerOption } from './PublicationFormFields';

// 发布表单上「索赔类型」那一格与它的候选。客户服务规则的期限、材料、赔付三张表与供应商协议的责任条款用的是同一套类型。

export interface ClaimKinds {
  options: PickerOption[];
  terms: readonly ClaimTermRecord[];
  termsUnread: boolean;
  /** 这种类型有没有哪份合同登记过可以索赔；册读不到时答 null，不替它说没有。 */
  covered: (code: string) => boolean | null;
}

/** 索赔类型的候选：产品自带的、租户自己登记的，加上各合同在「索赔范围与申请人」里写过的。后两本册哪一本读不到就少哪一截。 */
export function useClaimKinds(terms: readonly ClaimTermRecord[], termsUnread: boolean): ClaimKinds {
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
export const termsUnreadNote = '暂时读不到本公司自己登记的那几种，刷新后再看。';

/** 索赔类型一格：从候选里选，缺的就地登一种。选了一种没有哪份合同能索赔的类型时提一句：那一行登了也用不上。 */
export function ClaimKindField({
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
          没有哪份合同登记过可以按「{claimKinds.options.find((option) => option.value === code)?.label ?? code}」索赔，这一行现在用不上；到「索赔范围与申请人」把它加进可索赔范围。
        </span>
      ) : null}
      {locked ? null : <ClaimTermAdder kind="CLAIM_KIND" terms={claimKinds.terms} shipped={shippedKindNames} onAdded={(term) => onChange(term.ref)} />}
    </div>
  );
}

// 稳定的函数引用：useLoaded 以它为依赖，写成内联箭头会每次渲染重取。
async function loadCoveredClaimKinds(): Promise<ApiResult<string[]>> {
  const answer = await everyPage(
    (after) => listVisibilityCatalogues(visibilityCatalogueConditions('CLAIM_ELIGIBILITY'), after),
    (body) => body.catalogues,
  );
  return answer.kind === 'outcome' ? { ...answer, body: [...new Set(answer.body.flatMap((row) => row.coveredKinds))] } : answer;
}
