import type { QueueAnswer as TodoAnswer } from '../my-work/work-queues';
import type { CataloguePage } from '../catalogue-query';
import type { NetworkCatalogFamily, NetworkVersionRecord } from '../network/api';
import type { SettlementParameterRow } from '../settlement/parameters';
import { approvalRulesHash } from '../operator-access/approval-address';
import { checkGuidance } from './golive-guidance';
import { checkStateOf, type CheckState, type CheckVerdict, type GoLiveTarget } from './golive-judge';
import {
  absenceUnprovable,
  accountUseVerdict,
  amountRoundingVerdict,
  billingMomentVerdict,
  cardInForce,
  decisionHoldersVerdict,
  deliveredSegmentAdoptionVerdict,
  deliveryConditionVerdict,
  productFormVerdict,
  productOverlapVerdict,
  estimateVerdict,
  feeItemMappingVerdict,
  feeItemTermsVerdict,
  gateRulesVerdict,
  inForce,
  inUseCountVerdict,
  ledgerBookVerdict,
  lineCostBasisVerdict,
  connectionTravelVerdict,
  inForceCountVerdict,
  nodeCalendarVerdict,
  nodeZoneVerdict,
  borderSidesInUse,
  caseRequirementSidesVerdict,
  declarationPathSidesVerdict,
  importJurisdictionVerdict,
  milestoneCoverageVerdict,
  disclosureCoverageVerdict,
  claimScopeVerdict,
  clearanceTrialVerdict,
  compensationTermsVerdict,
  type RequiredMilestoneFact,
  nodesInUse,
  releaseReadingVerdict,
  operatingConversionVerdict,
  policyInForceVerdict,
  type PolicyWindow,
  prepaidBalanceVerdict,
  prepaidFreezeRequired,
  productChannelVerdict,
  registeredRowsVerdict,
  supplierCostTriggerVerdict,
  routeStrategyVerdict,
  freezeFormVerdict,
  settlementMomentVerdict,
  singleVersionVerdict,
  seriesFreshnessVerdict,
  sourcingVerdict,
  statementVerdict,
  supplierPayableVerdict,
  triageRuleVerdict,
  versionInUse,
  type CardDocument,
} from './golive-verdicts';
import { channelViewHash } from '../party/channel-workspace-address';

// 上线向导的 16 步：每步的目标、做完的标志（判据）与去哪一页补。步与标志照新租户上线操作手册（第 0 步开通到第 15 步权限复核），
// 判据只读各页现成的读口——不为向导另开读口，也不在本地记「做过了」：标志就是数据本身，换一台电脑、换一个人看到的是同一个判断。
//
// 读口按判据动态引入：工作台引本模块也不把各域的 api 钉进入口块（与工作台「今日待办」同一做法）。列表读口带上筛选维只取第一页、
// 看服务端给的总数，不把整册读到前端来数；还要逐行解析才判得出的（公司主体的资料状态），判据那一句写明看的是哪一页；要与另一本册
// 逐个对上才数得准的（接单依据对在用的客户账户），按筛选维把那一批读全，判据那一句写明为什么。
//
// 手册里系统判断不了的（换账号复走、线下递交）不写成判据，列在 manual 里给人核对，不挡这一步；该有的册管理台还
// 没有读口的（信用状况），同样列在 manual 里，写明为什么判不了。

export interface GoLiveCheck extends GoLiveTarget {
  /** 做完的标志，一句话。 */
  label: string;
  /** 只作提醒、不挡这一步的标志。 */
  optional?: boolean;
  /** 没做到会怎样、到哪一页的哪一处去做：文字在 golive-guidance.ts，按 label 并进来。 */
  why?: string;
  how?: string;
  judge: () => Promise<CheckState>;
}

export interface GoLiveStep {
  number: number;
  title: string;
  /** 这一步为什么要做，一句话；做什么由判据逐项说。 */
  goal: string;
  /** 建议由哪个岗位来做。只是提示：谁能做由授予定，不由这一格定。 */
  owner: string;
  /** 这一步主要在哪几页做；判据都做到或判不了时，「去」指头一页。 */
  pages: string[];
  checks: GoLiveCheck[];
  manual?: string[];
}

function check<Body>(spec: GoLiveTarget & {
  label: string;
  optional?: boolean;
  load: () => Promise<TodoAnswer<Body>>;
  judge: (body: Body) => CheckVerdict;
}): GoLiveCheck {
  return {
    label: spec.label,
    page: spec.page,
    hash: spec.hash,
    optional: spec.optional,
    judge: async () => checkStateOf(await spec.load(), spec.judge),
  };
}

const firstPage = { pageSize: 20 } as const;

/** 列表读口「至少一行」：读口给了总数就用它，没给就数这一页。 */
function atLeastOne(rows: readonly unknown[], page: CataloguePage | undefined, unit: string): CheckVerdict {
  const total = page?.total ?? null;
  const count = total ?? rows.length;
  if (count > 0) return { met: true, fact: total === null ? `本页 ${count} ${unit}` : `已有 ${count} ${unit}` };
  return { met: false, fact: '暂无' };
}

function facetCount(facets: Readonly<Record<string, readonly { value: string; count: number }[]>> | undefined, dimension: string, values: readonly string[]): number {
  return (facets?.[dimension] ?? []).filter((entry) => values.includes(entry.value)).reduce((sum, entry) => sum + entry.count, 0);
}

// —— 要把整本册读全、几本册对起来才判得出的判据（golive-verdicts.ts）：逐页读到末页，每页取读口收的最大一档；哪一页答不出，
// 整项照那一页的答复判。

const allRows = { pageSize: 200 } as const;
/** 防一本册大到读不完：读到这么多页还没完，就按已读到的判。 */
const maxPages = 50;

type Collected<Row> = { kind: 'rows'; rows: Row[] } | { kind: 'state'; state: CheckState };

async function collect<Body, Row>(
  load: (after: string | null) => Promise<TodoAnswer<Body>>,
  rows: (body: Body) => readonly Row[],
  next: (body: Body) => string | null | undefined,
): Promise<Collected<Row>> {
  const collected: Row[] = [];
  let after: string | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const answer: TodoAnswer<Body> = await load(after);
    if (answer.kind !== 'outcome') return { kind: 'state', state: checkStateOf(answer, () => ({ met: false })) };
    collected.push(...rows(answer.body));
    after = next(answer.body) ?? null;
    if (after === null) break;
  }
  return { kind: 'rows', rows: collected };
}

function verdictState(verdict: CheckVerdict): CheckState {
  return verdict.met ? { kind: 'met', fact: verdict.fact } : { kind: 'unmet', fact: verdict.fact };
}

/** 几本册都读全了才判；有一本答不出，整项照它判（看不到、未接通、暂时读不到各说各的）。 */
function fromAll<A>(parts: readonly [Collected<A>], verdict: (rows: [A[]]) => CheckVerdict): CheckState;
function fromAll<A, B>(parts: readonly [Collected<A>, Collected<B>], verdict: (rows: [A[], B[]]) => CheckVerdict): CheckState;
function fromAll<A, B, C>(parts: readonly [Collected<A>, Collected<B>, Collected<C>], verdict: (rows: [A[], B[], C[]]) => CheckVerdict): CheckState;
function fromAll<A>(parts: readonly Collected<A>[], verdict: (rows: A[][]) => CheckVerdict): CheckState;
function fromAll(parts: readonly Collected<unknown>[], verdict: (rows: never) => CheckVerdict): CheckState {
  for (const part of parts) if (part.kind === 'state') return part.state;
  return verdictState(verdict(parts.map((part) => (part.kind === 'rows' ? part.rows : [])) as never));
}

/**
 * 同一步的几项判据同时要同一本册时只读一次：在途的答复共用，答完即丢，下一次判（刷新）重新读。不留缓存——判据看的是此刻的
 * 数据，留下的就会在实施人员补完之后还答「缺」。
 */
function shared<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    if (pending === null) {
      pending = load().finally(() => {
        pending = null;
      });
    }
    return pending;
  };
}

/**
 * 运单、面单、取消这类按客户可见范围收窄的读口：没授客户可见范围的账号读到的是空页，读口照答成功。所以读到「还没有」时再看一眼
 * 这个会话的授予，明确知道看不全（自查被挡、可见范围不是全部）就答看不到、判断不了，与操作者册对没有接入管理的人答判断不了
 * 同一个道理——空页不是「没有」。读到了就是有，不必再看。
 */
function customerScoped(check: GoLiveCheck): GoLiveCheck {
  return {
    ...check,
    judge: async () => {
      const state = await check.judge();
      if (state.kind !== 'unmet') return state;
      const held = await (await import('../use-operator-grants')).readHeldGrants();
      return absenceUnprovable(held) ? { kind: 'denied' } : state;
    },
  };
}


// —— 第 5、6 步：在用（已发布、生效）的产品版本与产品渠道设置。

// 状态筛选在服务端，截止与退役不改状态：读回来再按 versionInUse 筛掉已经让位的旧版。第 5 步与服务产品有关的几项（形态、
// 交付条件、两版重叠、产品渠道设置、至少一版已发布）都取这一份，判「在用」的口径只有这一处。
const productsInUse = shared(async () => {
  const api = await import('../party/api');
  const now = new Date();
  return collect(
    (after) => api.listServiceProducts({ ...allRows, filters: { status: ['PUBLISHED', 'EFFECTIVE'] } }, after),
    (body) => body.products.filter((product) => versionInUse(product, now)),
    (body) => body.page?.next,
  );
});

const channelMappings = shared(async () => {
  const api = await import('../party/api');
  return collect(
    (after) => api.listProductChannelMappings(allRows, after),
    (body) => body.mappings,
    (body) => body.page?.next,
  );
});

const productFormCheck: GoLiveCheck = {
  label: '每个在用的服务产品版本都已登记服务形态',
  page: 'service-products',
  judge: async () => fromAll([await productsInUse()] as const, ([products]) => productFormVerdict(products)),
};

const productOverlapCheck: GoLiveCheck = {
  label: '同一服务产品没有两个版本同时在用',
  page: 'service-products',
  judge: async () => fromAll([await productsInUse()] as const, ([products]) => productOverlapVerdict(products, new Date())),
};

const deliveryConditionCheck: GoLiveCheck = {
  label: '每个在用的网络服务产品版本都已声明交付条件',
  page: 'service-products',
  judge: async () => fromAll([await productsInUse()] as const, ([products]) => deliveryConditionVerdict(products)),
};

const productChannelCheck: GoLiveCheck = {
  label: '每个要出面单的服务产品版本都有产品渠道设置',
  page: 'service-products',
  hash: channelViewHash('matrix'),
  judge: async () =>
    fromAll(await Promise.all([productsInUse(), channelMappings()]), ([products, mappings]) => productChannelVerdict(products, mappings, new Date())),
};

const accountUseCheck: GoLiveCheck = {
  label: '产品渠道设置中的每个渠道都有生效的账号使用授权',
  page: 'service-products',
  hash: channelViewHash('providers'),
  judge: async () => {
    const mappings = channelMappings();
    const api = await import('../party/api');
    const uses = collect(
      (after) => api.listChannelAccountUses(allRows, after),
      (body) => body.channelAccountUses,
      (body) => body.page?.next,
    );
    return fromAll(await Promise.all([mappings, uses]), ([mapped, granted]) => accountUseVerdict(mapped, granted, new Date()));
  },
};

// 择优取数要指名一张采购价卡，排在第 6 步成本价卡发布之后；登在渠道择优页。
const sourcingCheck: GoLiveCheck = {
  label: '产品渠道设置中的每个渠道都已列为择优取数的候选',
  page: 'channel-selection-decisions',
  judge: async () => {
    const mappings = channelMappings();
    const api = await import('../channel-selection/api');
    const sourcings = collect(
      () => api.listChannelSelectionSourcings(),
      (body) => body.rows,
      () => null,
    );
    return fromAll(await Promise.all([mappings, sourcings]), ([mapped, rows]) => sourcingVerdict(mapped, rows, new Date()));
  },
};

// —— 第 6、10 步：在用的售价卡与成本价卡，连同各张的规范化文档（金额取整与计价费用代码都只在文档里）。

const sellBuyCards = shared(async () => {
  const api = await import('../pricing/api');
  return collect(
    (after) => api.listPriceCards({ ...allRows, filters: { direction: ['SELL', 'BUY'], retired: ['false'] } }, after),
    (body) => body.cards,
    (body) => body.page?.next,
  );
});

const inForceCardDocuments = shared(async (): Promise<Collected<CardDocument>> => {
  const cards = await sellBuyCards();
  if (cards.kind === 'state') return cards;
  const api = await import('../pricing/api');
  const now = new Date();
  const live = cards.rows.filter((card) => cardInForce(card, now));
  const answers = await Promise.all(live.map((card) => api.readPriceCardContent(card.planId, card.planVersion)));
  const rows: CardDocument[] = [];
  for (let index = 0; index < live.length; index += 1) {
    const answer = answers[index];
    if (answer.kind !== 'outcome') return { kind: 'state', state: checkStateOf(answer, () => ({ met: false })) };
    const document = answer.body.outcome === 'PRICE_CARD_CONTENT_FOUND' ? answer.body.document : undefined;
    rows.push({ planId: live[index].planId, planVersion: live[index].planVersion, document });
  }
  return { kind: 'rows', rows };
});

const singleVersionCheck: GoLiveCheck = {
  label: '同一价格方案没有两个版本同时在用',
  page: 'price-card-catalog',
  judge: async () => fromAll([await sellBuyCards()] as const, ([cards]) => singleVersionVerdict(cards, new Date())),
};

const amountRoundingCheck: GoLiveCheck = {
  label: '每张在用的价卡都已声明金额取整',
  page: 'price-card-catalog',
  judge: async () => fromAll([await inForceCardDocuments()] as const, ([cards]) => amountRoundingVerdict(cards)),
};

// —— 第 7 步：在用线路、它们的运输连接与网点日历。

function networkFamily(family: NetworkCatalogFamily) {
  return shared(async () => {
    const api = await import('../network/api');
    return collect(
      (after) => api.listNetworkCatalog(api.networkCatalogConditions(family, allRows), after),
      (body) => body.versions,
      (body) => body.page?.next,
    );
  });
}

const networkNodes = networkFamily('node');
const networkLines = networkFamily('line');
const networkConnections = networkFamily('connection');
const serviceAreas = networkFamily('service-area');
const serviceCalendars = networkFamily('service-calendar');
const routeStrategies = networkFamily('route-strategy');

// 「至少一个」数的是此刻在用的：同一编码几版只算一个，截止了的旧版不算——数版本行会把改过三次的一个网点数成三个。
function inForceCheck(label: string, page: string, rows: () => Promise<Collected<NetworkVersionRecord>>, unit: string): GoLiveCheck {
  return { label, page, judge: async () => fromAll([await rows()] as const, ([all]) => inForceCountVerdict(all, unit, new Date())) };
}

const routeStrategyCheck: GoLiveCheck = {
  label: '每个适用范围都能取到唯一一份生效的路线策略',
  page: 'network-catalog',
  judge: async () =>
    fromAll(await Promise.all([networkLines(), routeStrategies()]), ([lines, strategies]) => routeStrategyVerdict(lines, strategies, new Date())),
};

const freezeFormCheck: GoLiveCheck = {
  label: '每份在用的路线策略都已登记冻结方式',
  page: 'network-catalog',
  judge: async () => fromAll([await routeStrategies()] as const, ([strategies]) => freezeFormVerdict(strategies, new Date())),
};

const nodeCalendarCheck: GoLiveCheck = {
  label: '在用线路经过的每个网点都已登记服务日历（含处理时长）',
  page: 'network-catalog',
  judge: async () =>
    fromAll(await Promise.all([networkLines(), networkConnections(), serviceCalendars()]), ([lines, connections, calendars]) =>
      nodeCalendarVerdict(lines, connections, calendars, new Date()),
    ),
};

const connectionTravelCheck: GoLiveCheck = {
  label: '在用线路经过的每条运输连接都已登记运输时长',
  page: 'network-catalog',
  judge: async () =>
    fromAll(await Promise.all([networkLines(), serviceCalendars()]), ([lines, calendars]) => connectionTravelVerdict(lines, calendars, new Date())),
};

const lineCostBasisCheck: GoLiveCheck = {
  label: '每条在用线路的各段都已关联成本依据',
  page: 'network-catalog',
  judge: async () => fromAll([await networkLines()] as const, ([lines]) => lineCostBasisVerdict(lines, new Date())),
};

// —— 第 8 步：在用网点的关务区域与两条门禁规则。

const customsNodeZones = shared(async () => {
  const api = await import('../customs/api');
  return collect(
    (after) => api.listPortsPaths(api.registryConditions('node-zone', allRows), after),
    (body) => body.zones,
    (body) => body.page?.next,
  );
});

const gateCatalogue = shared(async () => {
  const api = await import('../customs/api');
  return collect(
    (after) => api.listGateConditions(allRows, after),
    (body) => body.gates,
    (body) => body.page?.next,
  );
});

const dutyPaymentGateRules = shared(async () => {
  const api = await import('../customs/api');
  return collect(
    (after) => api.listGateRules(api.registryConditions('duty-payment', allRows), after),
    (body) => body.rules,
    (body) => body.page?.next,
  );
});

const weightDiscrepancyGateRules = shared(async () => {
  const api = await import('../customs/api');
  return collect(
    (after) => api.listGateRules(api.registryConditions('weight-discrepancy', allRows), after),
    (body) => body.rules,
    (body) => body.page?.next,
  );
});

const caseRequirementRules = shared(async () => {
  const api = await import('../customs/api');
  return collect(
    (after) => api.listComplianceRules(api.registryConditions('case-requirement', allRows), after),
    (body) => body.rules,
    (body) => body.page?.next,
  );
});

const interpretationRules = shared(async () => {
  const api = await import('../customs/api');
  return collect(
    (after) => api.listComplianceRules(api.registryConditions('interpretation', allRows), after),
    (body) => body.rules,
    (body) => body.page?.next,
  );
});

// 覆盖口不翻页（一次列全，册大到截断时按列出的判）。
const jurisdictionCoverages = shared(async () => {
  const api = await import('../customs/api');
  return collect(
    () => api.listJurisdictionCoverages(),
    (body) => body.coverages,
    () => null,
  );
});

// 产品内置的国家 / 地区目录（不翻页）：网点区域要写成这本目录里的码，后端才认得出这一步在哪国——「EU」「UK」这类两个字母的
// 码不在目录里（UK 的码是 GB），照格式判会放过。
const countryCatalogue = shared(async () => {
  const api = await import('../reference-data/api');
  return collect(
    () => api.listCountries(),
    (body) => body.countries,
    () => null,
  );
});

const candidatePorts = shared(async () => {
  const api = await import('../customs/api');
  return collect(
    (after) => api.listPortsPaths(api.registryConditions('candidate-port', allRows), after),
    (body) => body.ports,
    (body) => body.page?.next,
  );
});

const declarationPaths = shared(async () => {
  const api = await import('../customs/api');
  return collect(
    (after) => api.listPortsPaths(api.registryConditions('declaration-path', allRows), after),
    (body) => body.paths,
    (body) => body.page?.next,
  );
});

/** 在用线路跨境的各侧；网络三本册有一本读不出就照它答。 */
async function borderSides(): Promise<Collected<import('./golive-verdicts').BorderSide>> {
  const [lines, connections, areas] = await Promise.all([networkLines(), networkConnections(), serviceAreas()]);
  for (const part of [lines, connections, areas]) if (part.kind === 'state') return part;
  const rowsOf = <Row,>(part: Collected<Row>): Row[] => (part.kind === 'rows' ? part.rows : []);
  return { kind: 'rows', rows: borderSidesInUse(rowsOf(lines), rowsOf(connections), rowsOf(areas), new Date()) };
}

const declarationPathSidesCheck: GoLiveCheck = {
  label: '在用线路跨境的每一侧都有生效的申报路径',
  page: 'customs-ports-paths',
  judge: async () =>
    fromAll(await Promise.all([borderSides(), candidatePorts(), declarationPaths()]), ([sides, ports, paths]) =>
      declarationPathSidesVerdict(sides, ports, paths, new Date()),
    ),
};

const caseRequirementSidesCheck: GoLiveCheck = {
  label: '在用线路跨境的每一侧都已登记「何时要立清关单」',
  page: 'compliance-rules',
  judge: async () =>
    fromAll(await Promise.all([borderSides(), caseRequirementRules(), jurisdictionCoverages()]), ([sides, rules, coverages]) =>
      caseRequirementSidesVerdict(sides, rules, coverages),
    ),
};

const releaseReadingCheck: GoLiveCheck = {
  label: '要立清关单的每个辖区都已登记放行结果的读法',
  page: 'compliance-rules',
  judge: async () =>
    fromAll(await Promise.all([caseRequirementRules(), interpretationRules()]), ([rules, readings]) =>
      releaseReadingVerdict(rules, readings, new Date()),
    ),
};

const importJurisdictionCheck: GoLiveCheck = {
  label: '有进口清关时，网点关务区域写国家码、进口辖区登了覆盖',
  page: 'customs-ports-paths',
  judge: async () => {
    const [lines, connections, rules, coverages, zones, countries] = await Promise.all([
      networkLines(),
      networkConnections(),
      caseRequirementRules(),
      jurisdictionCoverages(),
      customsNodeZones(),
      countryCatalogue(),
    ]);
    for (const part of [lines, connections, rules, coverages, zones, countries]) if (part.kind === 'state') return part.state;
    const rowsOf = <Row,>(part: Collected<Row>): Row[] => (part.kind === 'rows' ? part.rows : []);
    const now = new Date();
    const known = new Set(rowsOf(countries).map((country) => country.code));
    return verdictState(
      importJurisdictionVerdict(
        rowsOf(rules),
        rowsOf(coverages),
        nodesInUse(rowsOf(lines), rowsOf(connections), now),
        rowsOf(zones),
        known,
        now,
      ),
    );
  },
};

const nodeZoneCheck: GoLiveCheck = {
  label: '在用线路经过的每个网点都已登记关务区域',
  page: 'customs-ports-paths',
  judge: async () =>
    fromAll(await Promise.all([networkLines(), networkConnections(), customsNodeZones()]), ([lines, connections, zones]) =>
      nodeZoneVerdict(lines, connections, zones, new Date()),
    ),
};

const gateRulesCheck: GoLiveCheck = {
  label: '需等待放行的每个作业步骤都已登记税费付款规则与毛重差异规则',
  page: 'customs-restrictions',
  judge: async () => {
    const { labelFor } = await import('../../vocabulary/status');
    return fromAll(await Promise.all([gateCatalogue(), dutyPaymentGateRules(), weightDiscrepancyGateRules()]), ([gates, duty, weight]) =>
      gateRulesVerdict(gates, duty, weight, (code) => labelFor(code)),
    );
  },
};

// —— 第 9 步。

// 状态归类必须收的主要动态（产品策略）：收寄、发出、到达、签收与退运是每一家跨境小包都有的动态，客户查轨迹先看的就是这几步；
// 有要立的清关单时，海关全部放行也要归——「清关了没有」是跨境件最常被问的一句。别的动态（改派、承运商轨迹、税费核定）归不归
// 由租户定，不在这里卡。
const coreMilestoneFacts: readonly RequiredMilestoneFact[] = [
  { source: 'NODE_OPERATIONS', factKind: 'node-intake', label: '网点收寄（node-intake）' },
  { source: 'TRANSPORT_FULFILLMENT', factKind: 'movement-departure', label: '运输发出（movement-departure）' },
  { source: 'TRANSPORT_FULFILLMENT', factKind: 'movement-arrival', label: '运输到达（movement-arrival）' },
  { source: 'TRANSPORT_FULFILLMENT', factKind: 'effective-delivery', label: '签收（effective-delivery）' },
  { source: 'TRANSPORT_FULFILLMENT', factKind: 'exception-journey-return', label: '退运（exception-journey-return）' },
];
const customsReleaseFact: RequiredMilestoneFact = {
  source: 'CUSTOMS_COMPLIANCE',
  factKind: 'external-result-release-full',
  label: '海关全部放行（external-result-release-full）',
};

const milestoneMappings = async () => {
  const api = await import('../visibility/catalogue-api');
  return collect(
    (after) => api.listVisibilityCatalogues(api.visibilityCatalogueConditions('MILESTONE_MAPPING', allRows), after),
    (body) => body.catalogues,
    (body) => body.page?.next,
  );
};

const disclosurePolicies = async () => {
  const api = await import('../visibility/catalogue-api');
  return collect(
    (after) => api.listVisibilityCatalogues(api.visibilityCatalogueConditions('DISCLOSURE_POLICY', allRows), after),
    (body) => body.catalogues,
    (body) => body.page?.next,
  );
};

const claimEligibilities = async () => {
  const api = await import('../visibility/catalogue-api');
  return collect(
    (after) => api.listVisibilityCatalogues(api.visibilityCatalogueConditions('CLAIM_ELIGIBILITY', allRows), after),
    (body) => body.catalogues,
    (body) => body.page?.next,
  );
};

const milestoneCoverageCheck: GoLiveCheck = {
  label: '生效的状态归类收了主要动态',
  page: 'tracking-judgment-rules',
  judge: async () =>
    fromAll(await Promise.all([milestoneMappings(), caseRequirementRules()]), ([mappings, rules]) =>
      milestoneCoverageVerdict(
        mappings,
        rules.some((rule) => rule.required) ? [...coreMilestoneFacts, customsReleaseFact] : coreMilestoneFacts,
        new Date(),
      ),
    ),
};

const disclosureCoverageCheck: GoLiveCheck = {
  label: '有生效合同的每个客户账户都在生效的对客披露规则里',
  page: 'disclosure-policies',
  judge: async () =>
    fromAll(await Promise.all([disclosurePolicies(), contractsInForce()]), ([policies, contracts]) =>
      disclosureCoverageVerdict(policies, contracts.map((contract) => contract.customerAccountId ?? ''), new Date()),
    ),
};

const serviceRulesInUse = async () => {
  const api = await import('../party/api');
  const now = new Date();
  return collect(
    (after) => api.listCommercialPolicyPage(api.commercialPolicyConditions('CUSTOMER_SERVICE_RULE', { ...allRows, filters: { status: ['EFFECTIVE'] } }), after),
    (body) => (body.kind === 'CUSTOMER_SERVICE_RULE' ? body.policies.filter((rule) => versionInUse(rule, now)) : []),
    (body) => body.page?.next,
  );
};

const compensationTermsCheck: GoLiveCheck = {
  label: '合同保的每种索赔，在用的客户服务规则都写了怎么赔',
  page: 'commercial-policies',
  judge: async () => {
    const { labelFor } = await import('../../vocabulary/status');
    return fromAll(await Promise.all([serviceRulesInUse(), claimEligibilities(), contractsInForce()]), ([rules, eligibilities, contracts]) => {
      const kinds = new Map(
        contracts.map((contract) => [
          contract.objectId,
          eligibilities.filter((row) => row.contract === contract.objectId).flatMap((row) => row.coveredKinds),
        ]),
      );
      return compensationTermsVerdict(rules, kinds, (kind) => labelFor(kind, 'claim-kind'));
    });
  },
};

// 索赔从替客户登记到核定赔付各是一种授予（替客户登记归客服，其余归理赔）；向供应商追偿另算，不在这一条里。
const claimHandlingDecisions = [
  'CLAIM_RECORD_ON_BEHALF',
  'CLAIM_ELIGIBILITY_SCREENING',
  'CLAIM_ELIGIBILITY_RULING',
  'CLAIM_LIABILITY_CONCLUSION',
  'CLAIM_LIABILITY_REVIEW',
  'CLAIM_COMPENSATION',
] as const;

const operatorsWithGrants = async () => {
  const api = await import('../operator-access/api');
  return collect(
    (after) => api.listOperators({ ...allRows, filters: { grantStanding: ['EFFECTIVE'] } }, after),
    (body) => body.operators,
    (body) => body.page?.next,
  );
};

/** 此刻已放行的运营决定。本产品的治理身份没配时一项都没放行。 */
const admittedDecisions = async () => {
  const api = await import('../governance/api');
  return collect(
    () => api.readAdmissionCoverage(),
    (body) => (body.configured ? body.requirements : []),
    () => null,
  );
};

const claimHandlersCheck: GoLiveCheck = {
  label: '索赔从登记到核定赔付，每一步都有人能办',
  page: 'operator-access',
  judge: async () => {
    const { labelFor } = await import('../../vocabulary/status');
    return fromAll([await operatorsWithGrants(), await admittedDecisions()], ([operators, coverage]) => {
      const admitted = new Set(
        coverage.filter((row) => row.family === 'OPERATION_DECISION' && row.standing === 'ADMITTED').map((row) => row.factKind),
      );
      return decisionHoldersVerdict(operators, admitted, claimHandlingDecisions, (kind) => labelFor(kind), new Date());
    });
  },
};

const claimScopeCheck: GoLiveCheck = {
  label: '每份生效的客户合同都已设定可索赔范围',
  page: 'claim-prerequisites',
  judge: async () =>
    fromAll(await Promise.all([claimEligibilities(), contractsInForce()]), ([eligibilities, contracts]) =>
      claimScopeVerdict(eligibilities, contracts.map((contract) => contract.objectId)),
    ),
};

const triageRuleCheck: GoLiveCheck = {
  label: '异常分流规则有一个版本正在生效',
  page: 'tracking-judgment-rules',
  judge: async () => {
    const api = await import('../visibility/catalogue-api');
    const rules = await collect(
      (after) => api.listVisibilityCatalogues(api.visibilityCatalogueConditions('TRIAGE_RULE', allRows), after),
      (body) => body.catalogues,
      (body) => body.page?.next,
    );
    return fromAll([rules] as const, ([rows]) => triageRuleVerdict(rows, new Date()));
  },
};

// —— 第 10 步：结算参数整租户一个读口一次交回；再对上在用的合同、供应商协议与价卡。

const settlementParameters = shared(async () => {
  const api = await import('../settlement/api');
  return collect(
    () => api.listSettlementParameters(),
    (body) => body.rows,
    () => null,
  );
});

function parameterCheck(label: string, verdict: (rows: SettlementParameterRow[]) => CheckVerdict): GoLiveCheck {
  return { label, page: 'settlement-parameters', judge: async () => fromAll([await settlementParameters()] as const, ([rows]) => verdict(rows)) };
}

const customsCases = async () => {
  const api = await import('../customs/api');
  return collect(
    (after) => api.listCustomsCases(allRows, after),
    (body) => body.cases,
    (body) => body.page?.next,
  );
};

const releaseResults = async () => {
  const api = await import('../customs/api');
  return collect(
    (after) => api.listExternalResults({ ...allRows, filters: { layer: ['RELEASE_RESULT'] } }, after),
    (body) => body.results,
    (body) => body.page?.next,
  );
};

// 合同与协议同服务产品：状态之外再按 versionInUse 筛掉截止或退役之后已经让位的那一版。
const contractsInForce = shared(async () => {
  const api = await import('../party/api');
  const now = new Date();
  return collect(
    (after) => api.listCustomerContracts({ ...allRows, filters: { status: ['EFFECTIVE'] } }, after),
    (body) => body.contracts.filter((contract) => versionInUse(contract, now)),
    (body) => body.page?.next,
  );
});

const agreementsInUse = shared(async () => {
  const api = await import('../party/api');
  const now = new Date();
  return collect(
    (after) => api.listSupplierAgreements({ ...allRows, filters: { status: ['PUBLISHED', 'EFFECTIVE'] } }, after),
    (body) => body.agreements.filter((agreement) => versionInUse(agreement, now)),
    (body) => body.page?.next,
  );
});

// 结算政策册没有状态筛选维，此刻在不在期按每一版的生效区间认。
const settlementPoliciesInForce = shared(async () => {
  const api = await import('../party/api');
  const now = new Date();
  return collect(
    (after) => api.listCommercialPolicyPage(api.commercialPolicyConditions('SETTLEMENT_POLICY', allRows), after),
    (body) => (body.kind === 'SETTLEMENT_POLICY' ? body.policies.filter((policy) => inForce(policy.effectiveStartsAt, policy.effectiveEndsAt, now)) : []),
    (body) => body.page?.next,
  );
});

const estimateCheck: GoLiveCheck = {
  label: '做接受前财务控制的客户，其应收结算账户都已采用受理前估价',
  page: 'settlement-parameters',
  judge: async () =>
    fromAll(await Promise.all([settlementParameters(), contractsInForce(), settlementPoliciesInForce()]), ([rows, contracts, policies]) =>
      estimateVerdict(rows, contracts, policies),
    ),
};

const prepaidBalanceCheck: GoLiveCheck = {
  label: '财务控制使用预付冻结时，已有到账记入客户余额',
  page: 'settlement-application',
  judge: async () => {
    const contracts = contractsInForce();
    const now = new Date();
    const [party, settlement] = await Promise.all([import('../party/api'), import('../settlement/api')]);
    const policies = collect(
      (after) =>
        party.listCommercialPolicyPage(
          party.commercialPolicyConditions('PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY', { ...allRows, filters: { status: ['PUBLISHED', 'EFFECTIVE'] } }),
          after,
        ),
      (body) => (body.kind === 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY' ? body.policies.filter((policy) => versionInUse(policy, now)) : []),
      (body) => body.page?.next,
    );
    const receipts = collect(
      (after) => settlement.listSettlementFundsApplications({ ...allRows, filters: { kind: ['RECEIPT_CONFIRMED'] } }, after),
      (body) => body.facts,
      (body) => body.page?.next,
    );
    return fromAll(await Promise.all([contracts, policies, receipts]), ([bound, controls, facts]) =>
      prepaidBalanceVerdict(prepaidFreezeRequired(bound, controls), facts.filter((fact) => fact.customerScopes > 0).length),
    );
  },
};

const feeItemMappingCheck: GoLiveCheck = {
  label: '在用价卡上的每个计价费用代码都已映射到费用项目',
  page: 'charge-codes',
  judge: async () => fromAll(await Promise.all([settlementParameters(), inForceCardDocuments()]), ([rows, cards]) => feeItemMappingVerdict(rows, cards)),
};

const feeItemTermsCheck: GoLiveCheck = {
  label: '在用价卡映射到的每个费用项目都已登记确认条件与归属日',
  page: 'settlement-parameters',
  judge: async () => fromAll(await Promise.all([settlementParameters(), inForceCardDocuments()]), ([rows, cards]) => feeItemTermsVerdict(rows, cards)),
};

const operatingConversionCheck: GoLiveCheck = {
  label: '在用价卡涉及多种币种时，每种外币都已登记本位币换算',
  page: 'settlement-parameters',
  judge: async () =>
    fromAll(await Promise.all([settlementParameters(), inForceCardDocuments()]), ([rows, cards]) => operatingConversionVerdict(rows, cards)),
};

// 只作提醒：不从系统导出凭证的租户用不上账套，拿它挡上线就错了。
const ledgerBookCheck: GoLiveCheck = {
  label: '每家在用的公司主体都已登记账套',
  page: 'ledger-books',
  optional: true,
  judge: async () => {
    const [party, voucher] = await Promise.all([import('../party/api'), import('../settlement/voucher-api')]);
    const entities = collect(
      (after) => party.listGroupLegalEntities(allRows, after),
      (body) => body.entities,
      (body) => body.page?.next,
    );
    const books = collect(
      () => voucher.listLedgerBooks(),
      (body) => body.books,
      () => null,
    );
    return fromAll(await Promise.all([entities, books]), ([owners, registered]) => ledgerBookVerdict(owners, registered));
  },
};

const supplierPayableCheck: GoLiveCheck = {
  label: '每家有协议的供应商都已登记应付账户、审核授权与升级上限',
  page: 'settlement-parameters',
  judge: async () =>
    fromAll(await Promise.all([settlementParameters(), agreementsInUse()]), ([rows, agreements]) => supplierPayableVerdict(rows, agreements)),
};

const supplierCostTriggerCheck: GoLiveCheck = {
  label: '协议里要收费的每种情形都已登记供应商成本触发',
  page: 'settlement-parameters',
  judge: async () =>
    fromAll(await Promise.all([settlementParameters(), agreementsInUse()]), ([rows, agreements]) => supplierCostTriggerVerdict(rows, agreements)),
};

// —— 第 11 步：签收包裹走过的运输段。先读既没采用委托也没声明自营的段（读口的「没指定委托」，通常没几段），有才去读签收与这几段上的参与来对；段名按批放进筛选，
// 免得查询串过长。

const segmentBatch = 50;

const deliveredSegmentAdoptionCheck: GoLiveCheck = {
  label: '已签收包裹经过的运输段都已采用运输委托或声明本公司自营',
  page: 'transport-fulfillment-review',
  judge: async () => {
    const segmentsApi = await import('../operations/segment-records');
    const unadopted = await collect(
      (after) =>
        segmentsApi.listSegmentRecords(segmentsApi.segmentConditions('actual-fulfillment-segment', { ...allRows, filters: { adoptionStanding: ['NOT_ADOPTED'] } }), after),
      (body) => body.segments,
      (body) => body.page?.next,
    );
    if (unadopted.kind === 'state') return unadopted.state;
    const segments = unadopted.rows.map((row) => row.segment);
    if (segments.length === 0) return verdictState(deliveredSegmentAdoptionVerdict([], [], new Set()));
    const records = await import('../operations/records-api');
    const batches: string[][] = [];
    for (let start = 0; start < segments.length; start += segmentBatch) batches.push(segments.slice(start, start + segmentBatch));
    const [deliveries, ...joined] = await Promise.all([
      collect(
        (after) => records.listTransportFulfillmentRecords(records.transportFulfillmentConditions('effective-delivery', allRows), after),
        (body) => body.deliveries.map((row) => ({ segment: '', object: row.object })),
        (body) => body.page?.next,
      ),
      ...batches.map((batch) =>
        collect(
          (after) =>
            segmentsApi.listSegmentRecords(
              segmentsApi.segmentConditions('fulfillment-participation', { ...allRows, filters: { segment: batch, state: ['IN_CONTROL', 'ENDED'] } }),
              after,
            ),
          (body) => body.participations.map((row) => ({ segment: row.segment, object: row.object })),
          (body) => body.page?.next,
        ),
      ),
    ]);
    return fromAll([deliveries, ...joined], ([delivered, ...participations]) =>
      deliveredSegmentAdoptionVerdict(segments, participations.flat(), new Set(delivered.map((row) => row.object))),
    );
  },
};

// —— 第 1、2、15 步的操作者判据：操作者册只对持操作者接入管理的人答，别的账号答「判断不了」。授予此刻生不生效由服务端按读的
// 那一刻筛（grantStanding、effectiveFace 两维），这里只看总数。

function operatorCheck(spec: {
  label: string;
  optional?: boolean;
  filters: Readonly<Record<string, readonly string[]>>;
  judge: (total: number) => CheckVerdict;
}): GoLiveCheck {
  return check({
    label: spec.label,
    page: 'operator-access',
    optional: spec.optional,
    load: async () => (await import('../operator-access/api')).listOperators({ ...firstPage, filters: spec.filters }),
    judge: (body) => spec.judge(body.page?.total ?? body.operators.length),
  });
}

// —— 第 2 步的三条审批与复核规则：没登记时商业发布稿、价卡草稿与参考取值谁也批不了，第 5、6 步走到发布就停住。由有用户及权限管理权限的人在「设置 › 审批规则」登记。

function registeredFact(registered: boolean): CheckVerdict {
  return { met: registered, fact: registered ? '已登记' : '未登记' };
}

const commercialApprovalRule = check({
  label: '商业发布稿的审批规则已登记',
  page: 'approval-rules',
  hash: approvalRulesHash('commercial'),
  load: async () => (await import('../party/approval-duty-rule')).readApprovalDutyRuleForAdministration(),
  judge: (body) => registeredFact(body.registered),
});

function pricingDutyRuleCheck(label: string, kind: import('../pricing/duty-rules').PricingDutyRuleKind): GoLiveCheck {
  return check({
    label,
    page: 'approval-rules',
    hash: approvalRulesHash(kind),
    load: async () => (await import('../pricing/duty-rules')).readPricingDutyRules(),
    judge: (body) => registeredFact(body[kind].registered),
  });
}

// —— 第 3 步：目录行不带资料状态，逐家解析此刻的资料（最多第一页那几家）。

const invoiceReadyEntity: GoLiveCheck = {
  label: '至少一家公司主体的资料状态为「可开票」',
  page: 'group-legal-entities',
  judge: async () => {
    const api = await import('../party/api');
    const listed = await api.listGroupLegalEntities({ ...firstPage, filters: { status: ['EFFECTIVE'] } });
    if (listed.kind !== 'outcome') return checkStateOf(listed, () => ({ met: false }));
    const at = new Date().toISOString();
    const resolutions = await Promise.all(listed.body.entities.map((entity) => api.resolveLegalEntityProfile(entity.legalEntityId, at)));
    const ready = resolutions.filter(
      (answer) => answer.kind === 'outcome' && answer.body.outcome === 'RESOLVED' && answer.body.effectiveRevision !== undefined,
    ).length;
    const entities = listed.body.entities.length;
    if (entities === 0) return { kind: 'unmet', fact: '暂无生效的公司主体' };
    if (ready > 0) return { kind: 'met', fact: `生效的 ${entities} 家中 ${ready} 家可开票` };
    const unread = resolutions.find((answer) => answer.kind !== 'outcome');
    return unread ? checkStateOf(unread, () => ({ met: false })) : { kind: 'unmet', fact: `生效的 ${entities} 家均不能开票：开票资料未齐` };
  },
};

// 策略各册的读口只收自己声明的筛选维（后端 partycommercial 的 catalogue_pages）。价格、结算、信用政策与接单规则包四本不送
// status：行上带不带状态看服务端，不带的送了答 400；读全了按行上有的判。
const statusFilteredPolicyKinds: ReadonlySet<import('../party/api').CommercialPolicyKind> = new Set([
  'AUTHORIZATION_RULE',
  'CUSTOMER_SERVICE_RULE',
  'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY',
]);

/** 有状态维的策略册一行判「在用」的几格（versionInUse）；各册行形状不同，按键取。 */
function versionFactsOf(row: object): { status: string; effectiveEndsAt?: string; selectionEndsAt?: string; retiredAt?: string } {
  const text = (key: string) => {
    const value = (row as Record<string, unknown>)[key];
    return typeof value === 'string' ? value : undefined;
  };
  return { status: text('status') ?? '', effectiveEndsAt: text('effectiveEndsAt'), selectionEndsAt: text('selectionEndsAt'), retiredAt: text('retiredAt') };
}

/** 各册行形状不同：带生效区间两格的取出来，不带的两格缺席。 */
function policyWindowOf(row: object): PolicyWindow {
  const text = (key: string) => {
    const value = (row as Record<string, unknown>)[key];
    return typeof value === 'string' ? value : undefined;
  };
  return { effectiveStartsAt: text('effectiveStartsAt'), effectiveEndsAt: text('effectiveEndsAt') };
}

function policyCheck(label: string, kind: import('../party/api').CommercialPolicyKind, published: boolean): GoLiveCheck {
  if (published && !statusFilteredPolicyKinds.has(kind)) {
    // 册上没有状态维：读全，「已发布」按此刻有没有在期的一版认。
    return {
      label,
      page: 'commercial-policies',
      judge: async () => {
        const api = await import('../party/api');
        const now = new Date();
        const policies = await collect(
          (after) => api.listCommercialPolicyPage(api.commercialPolicyConditions(kind, allRows), after),
          // 行上带状态的，让位给后一版、退役了的不再算；不带的只看得到区间。
          (body) => (body.policies as readonly object[]).filter((row) => !versionFactsOf(row).status || versionInUse(versionFactsOf(row), now)).map(policyWindowOf),
          (body) => body.page?.next,
        );
        return fromAll([policies] as const, ([rows]) => policyInForceVerdict(rows, now));
      },
    };
  }
  if (published) {
    // 有状态维：服务端先按状态筛，截止或退役之后让位的那一版状态不变，读全了再按 versionInUse 筛。
    return {
      label,
      page: 'commercial-policies',
      judge: async () => {
        const api = await import('../party/api');
        const now = new Date();
        const policies = await collect(
          (after) => api.listCommercialPolicyPage(api.commercialPolicyConditions(kind, { ...allRows, filters: { status: ['PUBLISHED', 'EFFECTIVE'] } }), after),
          (body) => (body.policies as readonly object[]).filter((row) => versionInUse(versionFactsOf(row), now)),
          (body) => body.page?.next,
        );
        return fromAll([policies] as const, ([rows]) => inUseCountVerdict(rows, '条'));
      },
    };
  }
  return check({
    label,
    page: 'commercial-policies',
    load: async () => {
      const api = await import('../party/api');
      return api.listCommercialPolicyPage(api.commercialPolicyConditions(kind, firstPage));
    },
    judge: (body) => atLeastOne(body.policies, body.page, '条'),
  });
}

// —— 第 5 步的接单依据：系统接单按客户账户登的这一份找范围、公司主体与必需的商业依据，哪个在用的账户没登，它的委托就接不下。只数此刻
// 生效的账户：停用的不再接单，还没到生效时刻的还不接单，都不该把这一步卡住。接单依据的读口不分页、一个账户一项，各版都在里面；登了键的要在
// 同一批在用账户里数——停用账户的键不算数——所以这里按状态筛、逐页把在用账户读全，不只看总数。

/** 服务端按读的那一刻筛出生效的账户；每页取读口收的最大一档。 */
export const effectiveAccountConditions = { pageSize: 200, filters: { status: ['EFFECTIVE'] } } as const;

/** 只数状态为生效的账户（服务端已筛，这里再核一遍）；登了键的只在这些账户里按账户去重再数。一个在用账户都没有不算做到。 */
export function resolutionKeyVerdict(
  accounts: readonly { accountId: string; status: string }[],
  keys: readonly { customerAccountId: string }[],
): CheckVerdict {
  const effective = new Set(accounts.filter((account) => account.status === 'EFFECTIVE').map((account) => account.accountId));
  const keyed = new Set(keys.map((key) => key.customerAccountId).filter((account) => effective.has(account))).size;
  return { met: effective.size > 0 && keyed === effective.size, fact: `${effective.size} 个在用的客户账户中 ${keyed} 个已登记接单依据` };
}

const resolutionKeyPerAccount: GoLiveCheck = {
  label: '每个在用的客户账户都已登记接单依据',
  page: 'party-contracts',
  judge: async () => {
    const api = await import('../party/api');
    const keys = await api.listResolutionKeys();
    const accounts: { accountId: string; status: string }[] = [];
    let after: string | null = null;
    do {
      const listed = await api.listCustomerAccounts(effectiveAccountConditions, after);
      if (listed.kind !== 'outcome') return checkStateOf(listed, () => ({ met: false }));
      accounts.push(...listed.body.accounts);
      after = listed.body.page?.next ?? null;
    } while (after !== null);
    return checkStateOf(keys, (body) => resolutionKeyVerdict(accounts, body.keys));
  },
};

const steps: GoLiveStep[] = [
  {
    number: 0,
    title: '租户开通',
    goal: '实施方在系统外为本公司创建独立的数据库，登记首位管理员并授予「操作者接入管理」。',
    owner: '实施方',
    pages: ['operator-access'],
    checks: [],
    manual: ['本步骤由实施方在系统外完成；能打开本页，即表示已完成'],
  },
  {
    number: 1,
    title: '首次登录',
    goal: '首位管理员登录系统，确认可以进入工作台，并有权登记同事。',
    owner: '系统管理员',
    pages: ['operator-access'],
    checks: [
      operatorCheck({
        label: '至少一人持有「操作者接入管理」授予',
        filters: { effectiveFace: ['OPERATOR_ACCESS_ADMINISTRATION'] },
        judge: (admins) => ({ met: admins > 0, fact: `${admins} 人持有` }),
      }),
    ],
  },
  {
    number: 2,
    title: '账号与基础数据',
    goal: '让同事能够登录并各有授予，同时备好后续各步都要引用的审批规则、国家、币种与单据编号。',
    owner: '系统管理员、业务配置员',
    pages: ['operator-access', 'approval-rules', 'reference-data', 'document-numbering'],
    checks: [
      operatorCheck({
        label: '除首位管理员外，至少一位同事已登记并持有生效的授予',
        filters: { grantStanding: ['EFFECTIVE'] },
        judge: (granted) => ({ met: granted >= 2, fact: `${granted} 人持有生效的授予` }),
      }),
      commercialApprovalRule,
      pricingDutyRuleCheck('价卡发布的审批规则已登记', 'priceCardApproval'),
      pricingDutyRuleCheck('汇率、燃油费率与分区表的复核规则已登记', 'referenceReview'),
      check({
        label: '至少启用一个国家或地区',
        page: 'reference-data',
        load: async () => (await import('../reference-data/api')).listCountryEnablements(),
        judge: (body) => {
          const enabled = body.enablements.filter((row) => row.standing === 'ENABLED').length;
          return { met: enabled > 0, fact: `已启用 ${enabled} 个` };
        },
      }),
      check({
        label: '至少启用一个币种',
        page: 'reference-data',
        load: async () => (await import('../reference-data/api')).listCurrencyEnablements(),
        judge: (body) => {
          const enabled = body.enablements.filter((row) => row.standing === 'ENABLED').length;
          return { met: enabled > 0, fact: `已启用 ${enabled} 个` };
        },
      }),
      check({
        label: '运单号可以生成（已登记单据编号时区）',
        page: 'document-numbering',
        load: async () => (await import('../document-numbering/api')).readDocumentNumbering(),
        judge: (body) => {
          const shipment = body.documentTypes.find((row) => row.documentType === 'SHIPMENT');
          const affected = body.documentTypes.filter((row) => row.dateTimeZone?.source === 'TENANT_NUMBERING_TIME_ZONE').length;
          return body.numberingTimeZone?.status === 'CONFIGURED' && shipment?.sample
            ? { met: true, fact: `编号时区 ${body.numberingTimeZone.timeZone} · 运单示例 ${shipment.sample}` }
            : { met: false, fact: `请设置编号时区，当前 ${affected} 类单据暂不带号，此前开立的单据不会补号。` };
        },
      }),
    ],
  },
  {
    number: 3,
    title: '公司主体',
    goal: '登记本公司用于签约和开票的法人主体，资料齐备到可以开票。',
    owner: '业务配置员',
    pages: ['group-legal-entities'],
    checks: [invoiceReadyEntity],
  },
  {
    number: 4,
    title: '往来单位',
    goal: '登记客户、承运商、清关行等往来单位，并建立它们与本公司的合作关系。',
    owner: '业务配置员',
    pages: ['business-parties'],
    checks: [
      check({
        label: '至少登记一家客户',
        page: 'business-parties',
        load: async () => (await import('../party/api')).listBusinessParties({ ...firstPage, filters: { status: ['EFFECTIVE'] } }),
        judge: (body) => {
          const customers = facetCount(body.facets, 'categories', ['CUSTOMER']);
          return { met: customers > 0, fact: `已登记 ${customers} 家` };
        },
      }),
      check({
        label: '至少登记一家承运商或供应商',
        page: 'business-parties',
        load: async () => (await import('../party/api')).listBusinessParties({ ...firstPage, filters: { status: ['EFFECTIVE'] } }),
        judge: (body) => {
          const suppliers = facetCount(body.facets, 'categories', ['CARRIER_AGENT', 'SUPPLIER']);
          return { met: suppliers > 0, fact: `已登记 ${suppliers} 家` };
        },
      }),
      check({
        label: '与客户的合作关系已批准生效',
        page: 'business-parties',
        load: async () =>
          (await import('../party/api')).listPartyRelationships({ ...firstPage, filters: { status: ['EFFECTIVE'], role: ['CUSTOMER'] } }),
        judge: (body) => atLeastOne(body.relationships, body.page, '条'),
      }),
      check({
        label: '与承运商或供应商的合作关系已批准生效',
        page: 'business-parties',
        load: async () =>
          (await import('../party/api')).listPartyRelationships({
            ...firstPage,
            filters: { status: ['EFFECTIVE'], role: ['CARRIER_AGENT', 'SUPPLIER'] },
          }),
        judge: (body) => atLeastOne(body.relationships, body.page, '条'),
      }),
    ],
  },
  {
    number: 5,
    title: '产品与商业规则',
    goal: '定义对外销售的服务产品，以及受理委托所依据的合同、商业规则和出面单的渠道。',
    owner: '业务配置员',
    pages: ['service-products', 'commercial-policies', 'party-contracts', 'supplier-workspace'],
    // 判据按依赖排：「去」指第一项没做到的那一页，排在前面的必须是后面那项登得出来的前提。接单规则包要选一份已发布的客户合同，
    // 所以合同排在规则包之前；倒过来，向导会先把人领到商业规则页去登一份登不出来的规则包。接单依据要列出接单必需的商业依据，结算
    // 政策、客户服务规则与接单规则包都在其中，所以它排在这几项之后；三项缺一，委托都接不下。渠道产品的服务方是供应商，账号使用
    // 授权凭的是与它的协议，所以渠道两项排在供应商协议之后。
    checks: [
      {
        label: '至少一个服务产品已发布',
        page: 'service-products',
        judge: async () => fromAll([await productsInUse()] as const, ([products]) => inUseCountVerdict(products, '个版本')),
      },
      productFormCheck,
      deliveryConditionCheck,
      productOverlapCheck,
      policyCheck('接受前财务控制已发布', 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY', true),
      policyCheck('价格政策已登记', 'PRICE_POLICY', false),
      policyCheck('授权规则已发布', 'AUTHORIZATION_RULE', true),
      {
        label: '至少一份客户合同已生效',
        page: 'party-contracts',
        judge: async () => fromAll([await contractsInForce()] as const, ([contracts]) => inUseCountVerdict(contracts, '份')),
      },
      policyCheck('结算政策已发布', 'SETTLEMENT_POLICY', true),
      policyCheck('客户服务规则已发布', 'CUSTOMER_SERVICE_RULE', true),
      policyCheck('接单规则包已登记', 'ACCEPTANCE_RULE_PACKAGE', false),
      resolutionKeyPerAccount,
      {
        label: '至少一份供应商协议已发布',
        page: 'supplier-workspace',
        judge: async () => fromAll([await agreementsInUse()] as const, ([agreements]) => inUseCountVerdict(agreements, '份')),
      },
      productChannelCheck,
      accountUseCheck,
    ],
  },
  {
    number: 6,
    title: '价格与报价',
    goal: '备齐计价所需的汇率、售价与成本价，使每一票都能算出应收与成本。',
    owner: '业务配置员',
    pages: ['reference-series', 'price-card-catalog', 'channel-selection-decisions', 'pricing-estimate', 'quotation-sends'],
    checks: [
      check({
        label: '汇率已登记',
        page: 'reference-series',
        load: async () => (await import('../pricing/api')).listReferenceSeries({ ...firstPage, filters: { kind: ['EXCHANGE_RATE'] } }),
        judge: (body) => atLeastOne(body.series, body.page, '条'),
      }),
      check({
        label: '汇率与费率都没过期',
        page: 'reference-series',
        optional: true,
        load: async () => (await import('../pricing/api')).listReferenceSeriesCoverage(allRows),
        judge: (body) => seriesFreshnessVerdict(body.series),
      }),
      check({
        label: '至少一张售价卡已发布',
        page: 'price-card-catalog',
        load: async () =>
          (await import('../pricing/api')).listPriceCards({ ...firstPage, filters: { direction: ['SELL'], retired: ['false'] } }),
        judge: (body) => atLeastOne(body.cards, body.page, '张'),
      }),
      check({
        label: '至少一张成本价卡已发布',
        page: 'price-card-catalog',
        load: async () =>
          (await import('../pricing/api')).listPriceCards({ ...firstPage, filters: { direction: ['BUY'], retired: ['false'] } }),
        judge: (body) => atLeastOne(body.cards, body.page, '张'),
      }),
      singleVersionCheck,
      amountRoundingCheck,
      sourcingCheck,
      check({
        label: '报价已发给客户',
        page: 'quotation-sends',
        optional: true,
        load: async () => (await import('../pricing/quotation-api')).listQuotationSends(),
        judge: (body) => {
          const sent = body.items.some((item) => item.reading !== 'VOIDED');
          return { met: sent, fact: sent ? '已发出' : '尚未发出' };
        },
      }),
    ],
    manual: ['每条业务线各试算一票，确认算出的价格与报价一致'],
  },
  {
    number: 7,
    title: '线路与运力',
    goal: '搭建运输网络，使每个包裹都能规划出路线与时刻。',
    owner: '业务配置员',
    pages: ['network-catalog', 'service-areas'],
    checks: [
      inForceCheck('至少一个在用的网点', 'network-catalog', networkNodes, '个'),
      inForceCheck('至少一条在用的运输连接', 'network-catalog', networkConnections, '条'),
      inForceCheck('至少一条在用的线路', 'network-catalog', networkLines, '条'),
      inForceCheck('至少一个在用的服务区域', 'service-areas', serviceAreas, '个'),
      routeStrategyCheck,
      freezeFormCheck,
      nodeCalendarCheck,
      connectionTravelCheck,
      lineCostBasisCheck,
    ],
  },
  {
    number: 8,
    title: '清关配置',
    goal: '配置口岸、申报路径与放行规则，使跨境包裹能判断是否需要清关、何时可以放行。',
    owner: '关务',
    pages: ['customs-ports-paths', 'compliance-rules', 'customs-restrictions'],
    checks: [
      declarationPathSidesCheck,
      caseRequirementSidesCheck,
      releaseReadingCheck,
      check({
        label: '放行检查目录已登记',
        page: 'customs-restrictions',
        load: async () => (await import('../customs/api')).listGateConditions(firstPage),
        judge: (body) => atLeastOne(body.gates, body.page, '份'),
      }),
      gateRulesCheck,
      nodeZoneCheck,
      importJurisdictionCheck,
    ],
  },
  {
    number: 9,
    title: '追踪与对客规则',
    goal: '规定承运商动态如何归类、异常如何分流、哪些信息告知客户，以及哪些情形可以索赔。',
    owner: '客服、业务配置员',
    pages: ['tracking-judgment-rules', 'disclosure-policies', 'claim-prerequisites'],
    checks: [
      milestoneCoverageCheck,
      triageRuleCheck,
      disclosureCoverageCheck,
      claimScopeCheck,
      compensationTermsCheck,
      claimHandlersCheck,
    ],
  },
  {
    number: 10,
    title: '设备与结算参数',
    goal: '登记作业使用的扫描设备，配置计费、确认、对账与应付所依据的结算参数。',
    owner: '系统管理员（设备）、财务（结算参数）',
    pages: ['work-devices', 'ledger-accounts', 'fee-items', 'charge-codes', 'ledger-books', 'settlement-parameters', 'settlement-application'],
    checks: [
      check({
        label: '至少一台扫描设备在用',
        page: 'work-devices',
        load: async () => (await import('../work-devices/api')).listWorkDevices({ ...firstPage, filters: { status: ['REGISTERED'] } }),
        judge: (body) => atLeastOne(body.devices, body.page, '台'),
      }),
      check({
        label: '至少开立一个结算账户',
        page: 'settlement-parameters',
        load: async () => (await import('../settlement/api')).listSettlementParameters(),
        judge: (body) => {
          const accounts = body.rows.filter((row) => row.register === 'settlement-account').length;
          return { met: accounts > 0, fact: `已开立 ${accounts} 个` };
        },
      }),
      parameterCheck('每个应收结算账户都已采用计费时点', billingMomentVerdict),
      estimateCheck,
      prepaidBalanceCheck,
      feeItemMappingCheck,
      feeItemTermsCheck,
      parameterCheck('结算时点「确认费用」与「截单出账」都已登记', settlementMomentVerdict),
      parameterCheck('每个应收结算账户都已登记对账安排与对账周期', statementVerdict),
      supplierPayableCheck,
      supplierCostTriggerCheck,
      parameterCheck('经营口径已采用', (rows) => registeredRowsVerdict(rows, 'operating-basis-adoption')),
      operatingConversionCheck,
      ledgerBookCheck,
    ],
    manual: ['做信用校验的客户已登记信用额度（信用状况暂不能在管理台查询，请按登记时的回执核对）'],
  },
  {
    number: 11,
    title: '下单到签收',
    goal: '用一票真实业务走完受理、路线、面单、收寄、运输直到签收，验证前面的配置可用。',
    owner: '客服、运营',
    pages: ['shipment-request-inquiry', 'route-plans', 'label-transactions', 'node-operations-review', 'transport-fulfillment-review'],
    checks: [
      customerScoped(check({
        label: '至少一票运单已受理并取得运单号',
        page: 'shipment-request-inquiry',
        load: async () =>
          (await import('../shipment-request/api')).listShipmentRequestViews({ ...firstPage, filters: { state: ['ACCEPTED'] } }),
        judge: (body) => {
          const numbered = body.requests.filter((row) => row.documentNumber).length;
          return numbered > 0
            ? { met: true, fact: body.page.total === null ? `本页 ${numbered} 票已取得运单号` : `已受理 ${body.page.total} 票` }
            : { met: false, fact: body.requests.length > 0 ? '已受理的运单尚未取得运单号' : '暂无已受理的运单' };
        },
      })),
      customerScoped(check({
        label: '至少一张面单已成功出单',
        page: 'label-transactions',
        load: async () =>
          (await import('../shipment-request/api')).listLabelTransactions({
            ...firstPage,
            filters: { transactionResult: ['SUCCEEDED', 'PARTIALLY_SUCCEEDED'] },
          }),
        judge: (body) => atLeastOne(body.rows, body.page, '笔'),
      })),
      check({
        label: '至少一件包裹已收寄',
        page: 'node-operations-review',
        load: async () => {
          const api = await import('../operations/records-api');
          return api.listNodeOperationsRecords(api.nodeOperationsConditions('reception', { ...firstPage, filters: { kind: ['INTAKE_FORMED'] } }));
        },
        judge: (body) => atLeastOne(body.receptions, body.page, '件'),
      }),
      check({
        label: '至少一件包裹已签收',
        page: 'transport-fulfillment-review',
        load: async () => {
          const api = await import('../operations/records-api');
          return api.listTransportFulfillmentRecords(api.transportFulfillmentConditions('effective-delivery', firstPage));
        },
        judge: (body) => atLeastOne(body.deliveries, body.page, '件'),
      }),
      deliveredSegmentAdoptionCheck,
    ],
    manual: ['路线规划已选出线路，运费冻结已成立'],
  },
  {
    number: 12,
    title: '进出口清关',
    goal: '要立清关单的每个辖区与方向（起运国出口、目的国进口）各用一票走完建单、申报、录入海关结果、放行检查直到关闭。',
    owner: '关务',
    pages: ['customs-cases'],
    checks: [
      {
        label: '要立清关单的每个辖区与方向都已有一票录入海关放行结果',
        page: 'customs-cases',
        judge: async () =>
          fromAll(await Promise.all([caseRequirementRules(), customsCases(), releaseResults()]), ([rules, cases, releases]) =>
            clearanceTrialVerdict(rules, cases, releases),
          ),
      },
    ],
    manual: ['线下递交与海关结果按实际情况办理，清关单最终已关闭'],
  },
  {
    number: 13,
    title: '异常与售后',
    goal: '把取消、拦截、异常与索赔各办理一次，确认每种情况都有人承接、有明确去向。',
    owner: '客服',
    pages: ['exception-cases', 'cancel-parcel', 'claims-recovery'],
    checks: [
      check({
        label: '至少一个异常案件已关闭',
        page: 'exception-cases',
        load: async () => (await import('../visibility/case-api')).listExceptionCaseRecords({ ...firstPage, filters: { phase: ['CLOSED'] } }),
        judge: (body) => atLeastOne(body.cases, body.page, '个'),
      }),
      check({
        label: '至少一项索赔已办到有结论',
        page: 'claims-recovery',
        load: async () => {
          const api = await import('../visibility/case-api');
          return api.listClaimsRecoveryRecords(api.claimsRecoveryConditions('claim-item', { ...firstPage, filters: { stage: ['CONCLUDED'] } }));
        },
        judge: (body) => atLeastOne(body.items, body.page, '项'),
      }),
      customerScoped(check({
        label: '至少取消过一件包裹',
        page: 'cancel-parcel',
        optional: true,
        load: async () =>
          (await import('../shipment-request/api')).listShipmentRequestViews({
            ...firstPage,
            filters: { state: ['ACCEPTED'], hasCancelledParcel: ['true'] },
          }),
        judge: (body) => {
          const cancelled = body.page?.total ?? body.requests.length;
          return { met: cancelled > 0, fact: cancelled > 0 ? `${cancelled} 票含已取消的包裹` : '尚未取消过' };
        },
      })),
    ],
    manual: [
      '取消一件包裹后：运单详情有标注，冻结金额按件释放，该件不再参与路线规划',
      '拦截或退运一件已收寄的包裹后：货物处置页有这次决定，运单详情写明货现在怎么办',
    ],
  },
  {
    number: 14,
    title: '费用与结算',
    goal: '验证费用自动生成并确认、对账单发布给客户、供应商账单审核形成应付、收款完成核销，并能看到经营结果。',
    owner: '财务',
    pages: ['charges-billing', 'reconciliation', 'supplier-bills', 'settlement-application', 'operating-metrics'],
    checks: [
      check({
        label: '至少一笔客户费用已确认',
        page: 'charges-billing',
        load: async () => {
          const api = await import('../settlement/api');
          return api.listSettlementCharges(api.registryConditions('customer-charge', { ...firstPage, filters: { stage: ['CONFIRMED'] } }));
        },
        judge: (body) => atLeastOne(body.charges, body.page, '笔'),
      }),
      check({
        label: '至少一张对账单已发布给客户',
        page: 'reconciliation',
        load: async () => {
          const api = await import('../settlement/api');
          return api.listSettlementStatements(api.registryConditions('customer-statement', { ...firstPage, filters: { voided: ['false'] } }));
        },
        judge: (body) => atLeastOne(body.statements, body.page, '张'),
      }),
      check({
        label: '至少一笔供应商账单已审核形成应付',
        page: 'supplier-bills',
        load: async () => (await import('../settlement/api')).listAuditedPayables(firstPage),
        judge: (body) => atLeastOne(body.payables, body.page, '笔'),
      }),
      check({
        label: '至少一笔收款已完成核销',
        page: 'settlement-application',
        load: async () =>
          (await import('../settlement/api')).listSettlementFundsApplications({ ...firstPage, filters: { applied: ['true'] } }),
        judge: (body) => {
          const applied = body.page?.total ?? body.facts.length;
          return { met: applied > 0, fact: applied > 0 ? `${applied} 笔已核销` : '暂无核销' };
        },
      }),
      check({
        label: '经营核算已得出结果',
        page: 'operating-metrics',
        load: async () => {
          const api = await import('../settlement/api');
          return api.listSettlementOperatingResults(api.registryConditions('operating-result', firstPage));
        },
        judge: (body) =>
          body.outcome === 'OPERATING_RESULTS_LISTED' ? atLeastOne(body.results, body.page, '件') : { met: false, fact: '经营口径尚未配置' },
      }),
    ],
  },
  {
    number: 15,
    title: '权限复核与上线',
    goal: '用各岗位的账号复核权限边界，并在试点治理中作出上线的阶段决定。',
    owner: '系统管理员',
    pages: ['operator-access', 'stage-admission'],
    checks: [
      check({
        label: '试点治理已有阶段决定',
        page: 'stage-admission',
        load: async () => (await import('../governance/api')).readLatestStageReviews(),
        judge: (body) => atLeastOne(body.reviews, body.page, '份'),
      }),
      operatorCheck({
        label: '每位已登记的操作者都持有至少一项生效的授予',
        optional: true,
        filters: { grantStanding: ['NONE'] },
        judge: (bare) => ({ met: bare === 0, fact: bare === 0 ? '均已持有' : `${bare} 人没有任何生效的授予` }),
      }),
    ],
    manual: [
      '用只读账号逐页检查，不应出现登记入口与决定按钮',
      '用仅部分客户可见的账号检查，看不到其他客户的运单、面单与清单',
      '各岗位账号可见的页面、可办理的操作，与其授予清单一致',
    ],
  },
];

/** 各步连同每项判据的说明（golive-guidance.ts）。 */
export const goLiveSteps: GoLiveStep[] = steps.map((step) => ({
  ...step,
  checks: step.checks.map((check) => ({ ...check, ...checkGuidance[check.label] })),
}));
