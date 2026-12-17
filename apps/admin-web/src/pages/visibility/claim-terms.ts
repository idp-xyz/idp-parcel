// 索赔类型与索赔材料叫什么、有哪些可选。两处来源：随产品就有的几种（类型在用语词典，材料在参考配置），和租户自己在「索赔类型与材料」
// 登记的。租户登的由系统给代码、人只起名字，各处引用的是代码；这里负责把代码换回名字，并把两处并成一份候选。
//
// 纯函数，node:test 直接跑；读口与写口在 claim-api.ts，取数的钩子在 use-claim-terms.ts。

import { claimKindWord, claimMaterialDirectory, standardClaimKinds } from '../party/claim-deadline-terms';
import type { ReferenceConfigurationListResponseBody } from '../party/api';
import { latestReferenceOptionsIn, type ReferenceTitles } from '../party/reference-titles';
import type { ClaimTermKind, ClaimTermRecord, ClaimTermSaveResponseBody } from './claim-api';

export interface ClaimTermOption {
  value: string;
  label: string;
}

export const claimTermKindWords: Readonly<Record<ClaimTermKind, string>> = {
  CLAIM_KIND: '索赔类型',
  CLAIM_MATERIAL: '索赔材料',
};

/** 与后端 ports.MaxClaimTermName 同值；超了后端答坏报文，这里先拦住。 */
export const maxClaimTermNameLength = 60;

/**
 * 把租户登记的名字并进引用串 → 标题那张表，凡按标题念材料与类型的地方就都认得它们。参考配置还没读回时原样交回空表：空表在别处的
 * 意思是「还没读到名称」，掺进几个就会被当成读全了。
 */
export function titlesWithClaimTerms(titles: ReferenceTitles, terms: readonly ClaimTermRecord[]): ReferenceTitles {
  if (titles.size === 0 || terms.length === 0) return titles;
  return new Map([...titles, ...terms.map((term) => [term.ref, term.name] as const)]);
}

export function claimTermNames(terms: readonly ClaimTermRecord[]): ReferenceTitles {
  return new Map(terms.map((term) => [term.ref, term.name]));
}

/** 索赔类型的候选：产品自带的、租户登记的，再接上别处已经写过而两处都没有的（早先手写的），免得旧内容选不中。 */
export function claimKindOptions(terms: readonly ClaimTermRecord[], written: readonly string[] = []): ClaimTermOption[] {
  const names = claimTermNames(terms);
  const own = terms.filter((term) => term.kind === 'CLAIM_KIND').map((term) => term.ref);
  return [...new Set([...standardClaimKinds, ...own, ...written])].map((code) => ({ value: code, label: claimKindWord(code, names) }));
}

/** 索赔材料的候选，并法同上。参考配置读不到时只有后两截。 */
export function claimMaterialOptions(
  released: ReferenceConfigurationListResponseBody | null,
  terms: readonly ClaimTermRecord[],
  written: readonly string[] = [],
): ClaimTermOption[] {
  const shipped = released ? latestReferenceOptionsIn(released, claimMaterialDirectory) : [];
  const own = terms.filter((term) => term.kind === 'CLAIM_MATERIAL').map((term) => ({ value: term.ref, label: term.name }));
  const offered = new Set([...shipped, ...own].map((option) => option.value));
  const titles = new Map((released?.references ?? []).map((reference) => [reference.citation, reference.title]));
  const rest = [...new Set(written)].filter((material) => !offered.has(material)).map((material) => ({ value: material, label: titles.get(material) ?? material }));
  return [...shipped, ...own, ...rest];
}

/**
 * 这个名字能不能登。同名有两种：与本公司登过的重，或与随产品就有的重——后一种服务端不认得（随产品的不在它那张表上），只有这里拦得住；
 * 放过去的话，同一件事在选单里出现两次，选哪一个全凭运气。`renaming` 是正在改名的那一项，不与自己比。
 */
export function claimTermNameProblem(
  name: string,
  shipped: readonly string[],
  registered: readonly Pick<ClaimTermRecord, 'ref' | 'name'>[],
  renaming?: string,
): string | null {
  const wanted = name.trim();
  if (wanted === '') return '请写一个名字。';
  if ([...wanted].length > maxClaimTermNameLength) return `名字最多 ${maxClaimTermNameLength} 个字。`;
  if (shipped.includes(wanted)) return `「${wanted}」系统里已经有了，直接选用。`;
  if (registered.some((term) => term.name === wanted && term.ref !== renaming)) return `「${wanted}」已经登记过了。`;
  return null;
}

export function claimTermSaveText(body: ClaimTermSaveResponseBody): { saved: boolean; text: string } {
  const name = body.term?.name ?? '';
  switch (body.outcome) {
    case 'TERM_REGISTERED':
      return { saved: true, text: `已加上「${name}」。` };
    case 'TERM_RENAMED':
      return { saved: true, text: `已改名为「${name}」，用到它的地方随之换名。` };
    case 'TERM_ALREADY_REGISTERED':
      return { saved: true, text: `「${name}」先前已经登记过，没有多出一项。` };
    case 'TERM_NAME_TAKEN':
      return { saved: false, text: '这个名字已经给了另一项，请换一个。' };
    case 'TERM_NOT_FOUND':
      return { saved: false, text: '没有找到要改名的那一项，刷新后再看。' };
    default:
      return { saved: false, text: `系统答复 ${body.outcome}。` };
  }
}
