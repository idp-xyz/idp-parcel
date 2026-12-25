// 参与方与商业区里「一格引用别的对象」的去处与名称（票 party-commercial-uiux/07）。
//
// 引用画成链接：点了去那个对象所在的页，并把它的标识当检索词带上（`?q=`），目标页从地址读检索词、筛到那一条。
// 参与方、责任法人、服务产品、适用范围与随产品发布的参考配置有名称，从各自的册读一次建成目录，按标识查；合同、规则包、
// 策略今天没有名称，只显标识。
// 查不到名称时不猜、不报错，只显标识——名称是帮人认的，不是引用本身。
// 纯函数、只引零依赖的 address-query，node:test 直接跑。

import { ADDRESS_KEYWORD_PARAM, hashWithQueryValue } from '../../templates/address-query';
import type {
  BusinessPartyRecord,
  CommercialPolicyKind,
  GroupLegalEntityListResponseBody,
  ReferenceConfigurationListResponseBody,
  ScopeNameRecord,
  ServiceProductRecord,
} from './api';
import { policiesHash } from './commercial-policies-address';
import type { ClaimTermRecord } from '../visibility/claim-api';
import { titlesWithClaimTerms } from '../visibility/claim-terms';
import { noReferenceTitles, referenceTitlesOf, type ReferenceTitles } from './reference-titles';

export type RefKind =
  | 'party'
  | 'legal-entity'
  | 'contract'
  | 'service-product'
  | 'rule-package'
  | 'financial-control-policy'
  | 'price-policy'
  | 'price-card';

function policyRegisterHash(register: CommercialPolicyKind): string {
  return policiesHash('#/commercial-policies', { tab: 'registers', register });
}

const pageOf: Record<RefKind, () => string> = {
  party: () => '#/business-parties',
  'legal-entity': () => '#/group-legal-entities',
  contract: () => '#/party-contracts',
  'service-product': () => '#/service-products',
  'rule-package': () => policyRegisterHash('ACCEPTANCE_RULE_PACKAGE'),
  'financial-control-policy': () => policyRegisterHash('PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY'),
  'price-policy': () => policyRegisterHash('PRICE_POLICY'),
  // 价格表没有按地址直接打开某一版的入口；检索词交方案标识，读口的 q 覆盖方案标识，筛出来的是这个方案的各版本，那一版在其中。
  'price-card': () => '#/price-card-catalog',
};

/** 引用的去处：对象所在的页，带上它的标识作检索词。 */
export function refHash(kind: RefKind, id: string): string {
  return hashWithQueryValue(refPageHash(kind), ADDRESS_KEYWORD_PARAM, id);
}

/** 那一类对象所在的页本身，不带检索词：要指人去那里新登一条、还没有某一条可筛时用。 */
export function refPageHash(kind: RefKind): string {
  return pageOf[kind]();
}

/** 行模型里一格引用的原值：格里显示的字可能拼了版本号（`合同@v1`），链接要的是对象标识本身。 */
export interface RowRef {
  kind: RefKind;
  id: string;
}

/** 列标识 → 那一格的引用；没有引用的格不在表里。 */
export type RowRefs = Readonly<Record<string, RowRef>>;

export interface NameDirectory {
  parties: ReadonlyMap<string, string>;
  legalEntities: ReadonlyMap<string, string>;
  /** 服务产品标识 → 最近一版登了的名称。名称登在版本上，引用格多半只有产品标识。 */
  serviceProducts: ReadonlyMap<string, string>;
  /** 适用范围标识 → 名称。 */
  scopes: ReadonlyMap<string, string>;
  /** 客户账户 → 它是哪家客户的。只有读了账户册的页才有。 */
  accounts?: ReadonlyMap<string, string>;
  /** 参考配置引用串 → 标题，外加租户自己登记的索赔类型与材料。 */
  references: ReferenceTitles;
}

export const emptyNameDirectory: NameDirectory = {
  parties: new Map(),
  legalEntities: new Map(),
  serviceProducts: new Map(),
  scopes: new Map(),
  references: noReferenceTitles,
};

/** 商业区另外三本有名称的册；哪一本没取到就当它是空的。 */
export interface CommercialNameSources {
  products?: readonly Pick<ServiceProductRecord, 'objectId' | 'displayName' | 'effectiveStartsAt'>[];
  scopes?: readonly ScopeNameRecord[];
  references?: ReferenceConfigurationListResponseBody;
  /** 租户自己登记的索赔类型与材料；名字并进 `references` 那张表。 */
  claimTerms?: readonly ClaimTermRecord[];
}

/**
 * 两本册的答案建成名称目录。法人的名称是它所钉参与方的名称（法人册行上转写好的那一份）；转写不到（悬空）的不进目录，
 * 那一格照样只显标识。哪一本没取到就当它是空的。
 */
export function nameDirectoryOf(
  parties: readonly Pick<BusinessPartyRecord, 'partyId' | 'partyName'>[] | null,
  entities: GroupLegalEntityListResponseBody | null,
  commercial: CommercialNameSources = {},
): NameDirectory {
  const named = (commercial.products ?? []).filter((product) => product.displayName);
  const oldestFirst = [...named].sort((a, b) => Date.parse(a.effectiveStartsAt) - Date.parse(b.effectiveStartsAt));
  return {
    // 同一产品后一版的名称盖前一版的。
    serviceProducts: new Map(oldestFirst.map((product) => [product.objectId, product.displayName ?? ''])),
    scopes: new Map((commercial.scopes ?? []).map((scope) => [scope.scope, scope.name])),
    references: titlesWithClaimTerms(commercial.references ? referenceTitlesOf(commercial.references) : noReferenceTitles, commercial.claimTerms ?? []),
    parties: new Map((parties ?? []).map((party) => [party.partyId, party.partyName])),
    legalEntities: new Map(
      (entities?.entities ?? []).flatMap((entity) =>
        entity.partyNameKnown && entity.partyName ? [[entity.legalEntityId, entity.partyName] as const] : [],
      ),
    ),
  };
}

/** 这个引用的名称；参与方、责任法人与服务产品有，查不到即 null。 */
export function refName(directory: NameDirectory, kind: RefKind, id: string): string | null {
  if (kind === 'party') return directory.parties.get(id) ?? null;
  if (kind === 'legal-entity') return directory.legalEntities.get(id) ?? null;
  if (kind === 'service-product') return directory.serviceProducts.get(id) ?? null;
  return null;
}

/** 一句话里带一个引用：有名称写「名称（标识）」，没有就写标识。标识留着，人要拿它去对别的册。 */
export function nameWithId(names: ReadonlyMap<string, string>, id: string): string {
  const name = names.get(id);
  return name ? `${name}（${id}）` : id;
}

/** 一个单位的「名称（标识）」：本公司主体或往来单位；都不认得就是标识本身。 */
export function partyWithId(directory: NameDirectory, id: string): string {
  return nameWithId(directory.legalEntities.has(id) ? directory.legalEntities : directory.parties, id);
}

/** 一个单位的称呼：本公司主体或往来单位的名称，都不认得就是标识本身。 */
export function partyNameOf(directory: NameDirectory, id: string): string {
  return directory.legalEntities.get(id) ?? directory.parties.get(id) ?? id;
}
