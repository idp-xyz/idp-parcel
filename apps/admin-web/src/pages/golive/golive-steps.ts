import type { TodoAnswer } from '../my-work/today-todo';
import type { CataloguePage } from '../catalogue-query';
import type { NetworkCatalogFamily } from '../network/api';
import type { SettlementParameterRow } from '../settlement/parameters';
import { checkStateOf, type CheckState, type CheckVerdict } from './golive-judge';
import {
  absenceUnprovable,
  accountUseVerdict,
  amountRoundingVerdict,
  billingMomentVerdict,
  cardInForce,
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
  lineCostBasisVerdict,
  nodeCalendarVerdict,
  nodeZoneVerdict,
  operatingConversionVerdict,
  policyInForceVerdict,
  type PolicyWindow,
  prepaidBalanceVerdict,
  prepaidFreezeRequired,
  productChannelVerdict,
  registeredRowsVerdict,
  routeStrategyVerdict,
  settlementMomentVerdict,
  singleVersionVerdict,
  sourcingVerdict,
  statementVerdict,
  supplierPayableVerdict,
  triageRuleVerdict,
  versionInUse,
  type CardDocument,
} from './golive-verdicts';

// 上线向导的 16 步：每步的目标、做完的标志（判据）与去哪一页补。步与标志照新租户上线操作手册（第 0 步开通到第 15 步权限复核），
// 判据只读各页现成的读口——不为向导另开读口，也不在本地记「做过了」：标志就是数据本身，换一台电脑、换一个人看到的是同一个判断。
//
// 读口按判据动态引入：工作台引本模块也不把各域的 api 钉进入口块（与工作台「今日待办」同一做法）。列表读口带上筛选维只取第一页、
// 看服务端给的总数，不把整册读到前端来数；还要逐行解析才判得出的（公司主体的资料状态），判据那一句写明看的是哪一页；要与另一本册
// 逐个对上才数得准的（解析键对在用的客户账户），按筛选维把那一批读全，判据那一句写明为什么。
//
// 手册里系统判断不了的（换账号复走、看主题与窄屏、线下递交）不写成判据，列在 manual 里给人核对，不挡这一步；该有的册管理台还
// 没有读口的（信用状况），同样列在 manual 里，写明为什么判不了。

export interface GoLiveCheck {
  /** 做完的标志，一句话。 */
  label: string;
  /** 没做到时去哪一页补：导航 id，页名取导航。 */
  page: string;
  /** 只作提醒、不挡这一步的标志。 */
  optional?: boolean;
  judge: () => Promise<CheckState>;
}

export interface GoLiveStep {
  number: number;
  title: string;
  goal: string;
  /** 这一步主要在哪几页做；判据都做到或判不了时，「去」指头一页。 */
  pages: string[];
  checks: GoLiveCheck[];
  manual?: string[];
}

function check<Body>(spec: {
  label: string;
  page: string;
  optional?: boolean;
  load: () => Promise<TodoAnswer<Body>>;
  judge: (body: Body) => CheckVerdict;
}): GoLiveCheck {
  return {
    label: spec.label,
    page: spec.page,
    optional: spec.optional,
    judge: async () => checkStateOf(await spec.load(), spec.judge),
  };
}

const firstPage = { pageSize: 20 } as const;

/** 列表读口「至少一行」：读口给了总数就用它，没给就数这一页。 */
function atLeastOne(rows: readonly unknown[], page: CataloguePage | undefined, unit: string): CheckVerdict {
  const total = page?.total ?? null;
  const count = total ?? rows.length;
  if (count > 0) return { met: true, fact: total === null ? `这一页有 ${count} ${unit}` : `已有 ${count} ${unit}` };
  return { met: false, fact: `还没有` };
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
  label: '每个在用的服务产品版本都登了服务形态',
  page: 'service-products',
  judge: async () => fromAll([await productsInUse()] as const, ([products]) => productFormVerdict(products)),
};

const productOverlapCheck: GoLiveCheck = {
  label: '没有同一服务产品两版同时在用（发了新版要到服务产品页收尾旧版）',
  page: 'service-products',
  judge: async () => fromAll([await productsInUse()] as const, ([products]) => productOverlapVerdict(products, new Date())),
};

const deliveryConditionCheck: GoLiveCheck = {
  label: '每个在用的网络服务产品版本都声明了交付条件',
  page: 'service-products',
  judge: async () => fromAll([await productsInUse()] as const, ([products]) => deliveryConditionVerdict(products)),
};

const productChannelCheck: GoLiveCheck = {
  label: '每个在用的面单渠道服务产品都有生效的产品渠道设置',
  page: 'channel-product-catalog',
  judge: async () =>
    fromAll(await Promise.all([productsInUse(), channelMappings()]), ([products, mappings]) => productChannelVerdict(products, mappings, new Date())),
};

const accountUseCheck: GoLiveCheck = {
  label: '产品渠道设置里的每个渠道都有生效的账号使用授权',
  page: 'channel-product-catalog',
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
  label: '产品渠道设置里的每个渠道都在择优取数里有一个候选',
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
  label: '没有哪个价格方案同时有两版在用',
  page: 'price-card-catalog',
  judge: async () => fromAll([await sellBuyCards()] as const, ([cards]) => singleVersionVerdict(cards, new Date())),
};

const amountRoundingCheck: GoLiveCheck = {
  label: '每张在用的价卡都声明了金额取整',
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

const networkLines = networkFamily('line');
const networkConnections = networkFamily('connection');
const serviceCalendars = networkFamily('service-calendar');
const routeStrategies = networkFamily('route-strategy');

const routeStrategyCheck: GoLiveCheck = {
  label: '在用线路与路线策略的每个适用范围都取得到唯一一份生效的路线策略',
  page: 'network-catalog',
  judge: async () =>
    fromAll(await Promise.all([networkLines(), routeStrategies()]), ([lines, strategies]) => routeStrategyVerdict(lines, strategies, new Date())),
};

const nodeCalendarCheck: GoLiveCheck = {
  label: '在用线路经过的每个网点都登了服务日历',
  page: 'network-catalog',
  judge: async () =>
    fromAll(await Promise.all([networkLines(), networkConnections(), serviceCalendars()]), ([lines, connections, calendars]) =>
      nodeCalendarVerdict(lines, connections, calendars, new Date()),
    ),
};

const lineCostBasisCheck: GoLiveCheck = {
  label: '每条在用线路的各段都挂了成本依据',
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

const nodeZoneCheck: GoLiveCheck = {
  label: '在用线路经过的每个网点都登了关务区域',
  page: 'customs-ports-paths',
  judge: async () =>
    fromAll(await Promise.all([networkLines(), networkConnections(), customsNodeZones()]), ([lines, connections, zones]) =>
      nodeZoneVerdict(lines, connections, zones, new Date()),
    ),
};

const gateRulesCheck: GoLiveCheck = {
  label: '要等放行的每一步都登了税费付款与毛重差异两条规则',
  page: 'customs-restrictions',
  judge: async () => {
    const { labelFor } = await import('../../vocabulary/status');
    return fromAll(await Promise.all([gateCatalogue(), dutyPaymentGateRules(), weightDiscrepancyGateRules()]), ([gates, duty, weight]) =>
      gateRulesVerdict(gates, duty, weight, (code) => labelFor(code)),
    );
  },
};

// —— 第 9 步。

function visibilityCatalogueCheck(kind: import('../visibility/catalogue-api').VisibilityCatalogueKind, label: string, page: string): GoLiveCheck {
  return check({
    label,
    page,
    load: async () => {
      const api = await import('../visibility/catalogue-api');
      return api.listVisibilityCatalogues(api.visibilityCatalogueConditions(kind, firstPage));
    },
    judge: (body) => atLeastOne(body.catalogues, body.page, '条'),
  });
}

const triageRuleCheck: GoLiveCheck = {
  label: '分诊规则此刻有一版生效',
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
  label: '要做接受前财务控制的客户，应收结算账户都采用了受理前估价',
  page: 'settlement-parameters',
  judge: async () =>
    fromAll(await Promise.all([settlementParameters(), contractsInForce(), settlementPoliciesInForce()]), ([rows, contracts, policies]) =>
      estimateVerdict(rows, contracts, policies),
    ),
};

const prepaidBalanceCheck: GoLiveCheck = {
  label: '财务控制用到预付冻结时，已有到账记进客户余额',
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
  label: '在用价卡上的每个计价费用代码都映射到了费用项目',
  page: 'settlement-parameters',
  judge: async () => fromAll(await Promise.all([settlementParameters(), inForceCardDocuments()]), ([rows, cards]) => feeItemMappingVerdict(rows, cards)),
};

const feeItemTermsCheck: GoLiveCheck = {
  label: '在用价卡映射到的每个费用项目都登了确认条件与归属日',
  page: 'settlement-parameters',
  judge: async () => fromAll(await Promise.all([settlementParameters(), inForceCardDocuments()]), ([rows, cards]) => feeItemTermsVerdict(rows, cards)),
};

const operatingConversionCheck: GoLiveCheck = {
  label: '在用价卡不止一种币时，每种外币都登了本位币换算',
  page: 'settlement-parameters',
  judge: async () =>
    fromAll(await Promise.all([settlementParameters(), inForceCardDocuments()]), ([rows, cards]) => operatingConversionVerdict(rows, cards)),
};

const supplierPayableCheck: GoLiveCheck = {
  label: '每家有协议的供应商都登了应付账户、审核授权与升级上限',
  page: 'settlement-parameters',
  judge: async () =>
    fromAll(await Promise.all([settlementParameters(), agreementsInUse()]), ([rows, agreements]) => supplierPayableVerdict(rows, agreements)),
};

// —— 第 11 步：签收包裹走过的运输段。先读既没采用委托也没声明自营的段（读口的「没指定委托」，通常没几段），有才去读签收与这几段上的参与来对；段名按批放进筛选，
// 免得查询串过长。

const segmentBatch = 50;

const deliveredSegmentAdoptionCheck: GoLiveCheck = {
  label: '签收包裹走过的运输段都采用了运输委托或声明了本公司自营',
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

// —— 第 2 步的三条审批与复核规则：没登记时商业发布稿、价卡草稿与参考取值谁也批不了，第 5、6 步走到发布就停住。读的是「操作者
// 与授予 › 审批规则」那两张卡用的同一对读口，守口同是操作者接入管理。

function registeredFact(registered: boolean): CheckVerdict {
  return { met: registered, fact: registered ? '已登记' : '未登记' };
}

const commercialApprovalRule = check({
  label: '商业发布稿的审批规则已登记',
  page: 'operator-access',
  load: async () => (await import('../party/approval-duty-rule')).readApprovalDutyRuleForAdministration(),
  judge: (body) => registeredFact(body.registered),
});

function pricingDutyRuleCheck(label: string, kind: import('../pricing/duty-rules').PricingDutyRuleKind): GoLiveCheck {
  return check({
    label,
    page: 'operator-access',
    load: async () => (await import('../pricing/duty-rules')).readPricingDutyRules(),
    judge: (body) => registeredFact(body[kind].registered),
  });
}

// —— 第 3 步：目录行不带资料状态，逐家解析此刻的资料（最多第一页那几家）。

const invoiceReadyEntity: GoLiveCheck = {
  label: '至少一家公司主体资料状态为「可开票」',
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
    if (entities === 0) return { kind: 'unmet', fact: '还没有生效的公司主体' };
    if (ready > 0) return { kind: 'met', fact: `生效的 ${entities} 家里 ${ready} 家可开票` };
    const unread = resolutions.find((answer) => answer.kind !== 'outcome');
    return unread ? checkStateOf(unread, () => ({ met: false })) : { kind: 'unmet', fact: `生效的 ${entities} 家都还不能开票：缺开票资料` };
  },
};

// 策略各册的读口只收自己声明的筛选维（后端 partycommercial 的 catalogue_pages）：版本壳各册与授权规则有 status；价格、结算、
// 信用政策与接单规则包是带生效区间或声明时刻的正文册，不收 status，送了答 400。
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
        const policies = await collect(
          (after) => api.listCommercialPolicyPage(api.commercialPolicyConditions(kind, allRows), after),
          (body) => (body.policies as readonly object[]).map(policyWindowOf),
          (body) => body.page?.next,
        );
        return fromAll([policies] as const, ([rows]) => policyInForceVerdict(rows, new Date()));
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

// —— 第 5 步的解析键：接单按客户账户的解析键找范围、责任法人与必需的商业依据，哪个在用的账户没登，它的委托就接不下。只数此刻
// 生效的账户：停用的不再接单，还没到生效时刻的还不接单，都不该把这一步卡住。解析键读口不分页、一个账户至多一行；登了键的要在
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
  return { met: effective.size > 0 && keyed === effective.size, fact: `${effective.size} 个在用的客户账户里 ${keyed} 个登了解析键` };
}

const resolutionKeyPerAccount: GoLiveCheck = {
  label: '每个在用的客户账户都登了解析键',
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

export const goLiveSteps: GoLiveStep[] = [
  {
    number: 0,
    title: '开通包',
    goal: '实施方在系统外给本公司建库、施加迁移，登记首个管理员并授「操作者接入管理」。',
    pages: ['operator-access'],
    checks: [],
    manual: ['建库与首个管理员由实施方在系统外办好；你能打开这一页，这一步就已做完'],
  },
  {
    number: 1,
    title: '进门',
    goal: '首个管理员登录，认识外壳与工作台。',
    pages: ['operator-access'],
    checks: [
      operatorCheck({
        label: '有人持「操作者接入管理」授予，能登记同事',
        filters: { effectiveFace: ['OPERATOR_ACCESS_ADMINISTRATION'] },
        judge: (admins) => ({ met: admins > 0, fact: `${admins} 人持有` }),
      }),
    ],
  },
  {
    number: 2,
    title: '账号与基础',
    goal: '管理员把同事登进来并授予、登三条审批与复核规则；配置员启用国家与币种、定单据编号。',
    pages: ['operator-access', 'reference-data', 'document-numbering'],
    checks: [
      operatorCheck({
        label: '首个管理员之外至少还登了一位同事，并给了生效的授予',
        filters: { grantStanding: ['EFFECTIVE'] },
        judge: (granted) => ({ met: granted >= 2, fact: `${granted} 人持有生效的授予` }),
      }),
      commercialApprovalRule,
      pricingDutyRuleCheck('价卡发布的审批规则已登记', 'priceCardApproval'),
      pricingDutyRuleCheck('汇率、燃油费率与分区表的复核规则已登记', 'referenceReview'),
      check({
        label: '至少启用一个国家 / 地区',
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
        label: '运单号能出号（单据编号时区已登）',
        page: 'document-numbering',
        load: async () => (await import('../document-numbering/api')).readDocumentNumbering(),
        judge: (body) => {
          const shipment = body.documentTypes.find((row) => row.documentType === 'SHIPMENT');
          return shipment?.sample ? { met: true, fact: `样例号 ${shipment.sample}` } : { met: false, fact: '还出不了号' };
        },
      }),
    ],
  },
  {
    number: 3,
    title: '公司主体',
    goal: '登记我方签约开票的公司，做到「可开票」。',
    pages: ['group-legal-entities'],
    checks: [invoiceReadyEntity],
  },
  {
    number: 4,
    title: '往来单位',
    goal: '把客户、承运商、清关行登成往来单位，登好资料，并登记它们与我方公司的合作关系。',
    pages: ['business-parties'],
    checks: [
      check({
        label: '至少登了一家客户',
        page: 'business-parties',
        load: async () => (await import('../party/api')).listBusinessParties({ ...firstPage, filters: { status: ['EFFECTIVE'] } }),
        judge: (body) => {
          const customers = facetCount(body.facets, 'categories', ['CUSTOMER']);
          return { met: customers > 0, fact: `${customers} 家` };
        },
      }),
      check({
        label: '至少登了一家承运商或供应商',
        page: 'business-parties',
        load: async () => (await import('../party/api')).listBusinessParties({ ...firstPage, filters: { status: ['EFFECTIVE'] } }),
        judge: (body) => {
          const suppliers = facetCount(body.facets, 'categories', ['CARRIER_AGENT', 'SUPPLIER']);
          return { met: suppliers > 0, fact: `${suppliers} 家` };
        },
      }),
      check({
        label: '客户的合作关系已生效（已批准）',
        page: 'business-parties',
        load: async () =>
          (await import('../party/api')).listPartyRelationships({ ...firstPage, filters: { status: ['EFFECTIVE'], role: ['CUSTOMER'] } }),
        judge: (body) => atLeastOne(body.relationships, body.page, '条'),
      }),
      check({
        label: '承运商或供应商的合作关系已生效（已批准）',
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
    goal: '发布服务产品、给每一版登服务形态并声明交付条件，发了新版就收尾旧版，配齐财务控制、价格与授权规则，签客户合同，发布结算政策与客户服务规则，再登接单规则包，给每个在用的客户账户登解析键，登供应商协议，最后给面单渠道产品设好渠道与账号使用授权。',
    pages: ['service-products', 'commercial-policies', 'party-contracts', 'supplier-agreements', 'channel-product-catalog'],
    // 判据按依赖排：「去」指第一项没做到的那一页，排在前面的必须是后面那项登得出来的前提。接单规则包要选一份已发布的客户合同，
    // 所以合同排在规则包之前；倒过来，向导会先把人领到商业规则页去登一份登不出来的规则包。解析键要列出接单必需的商业依据，结算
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
      policyCheck('价格政策已登', 'PRICE_POLICY', false),
      policyCheck('授权规则已发布', 'AUTHORIZATION_RULE', true),
      {
        label: '至少一份客户合同已生效',
        page: 'party-contracts',
        judge: async () => fromAll([await contractsInForce()] as const, ([contracts]) => inUseCountVerdict(contracts, '份')),
      },
      policyCheck('结算政策已发布', 'SETTLEMENT_POLICY', true),
      policyCheck('客户服务规则已发布', 'CUSTOMER_SERVICE_RULE', true),
      policyCheck('接单规则包已登', 'ACCEPTANCE_RULE_PACKAGE', false),
      resolutionKeyPerAccount,
      {
        label: '至少一份供应商协议已发布',
        page: 'supplier-agreements',
        judge: async () => fromAll([await agreementsInUse()] as const, ([agreements]) => inUseCountVerdict(agreements, '份')),
      },
      productChannelCheck,
      accountUseCheck,
    ],
  },
  {
    number: 6,
    title: '价格',
    goal: '登齐汇率与燃油费率，导入并发布售价卡与成本价卡（每个方案只留一版在用、每张都声明金额取整），登渠道择优取数，试算两条线，把报价发给客户。',
    pages: ['reference-series', 'price-card-catalog', 'channel-selection-decisions', 'pricing-estimate', 'quotation-sends'],
    checks: [
      check({
        label: '汇率已登',
        page: 'reference-series',
        load: async () => (await import('../pricing/api')).listReferenceSeries({ ...firstPage, filters: { kind: ['EXCHANGE_RATE'] } }),
        judge: (body) => atLeastOne(body.series, body.page, '条'),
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
        judge: (body) => ({ met: body.items.length > 0, fact: body.items.length > 0 ? '已发过' : '还没发' }),
      }),
    ],
    manual: ['两条线各试算一票，价格与报价对得上'],
  },
  {
    number: 7,
    title: '线路与运力',
    goal: '登一套网络：网点、运输连接、线路、服务区域与路线策略，给在用线路经过的网点登服务日历，给线路各段挂成本依据。',
    pages: ['network-catalog', 'service-areas'],
    checks: (
      [
        ['node', '至少一个网点', 'network-catalog'],
        ['connection', '至少一条运输连接', 'network-catalog'],
        ['line', '至少一条线路', 'network-catalog'],
        ['service-area', '至少一个服务区域', 'service-areas'],
      ] as const
    )
      .map(([family, label, page]) =>
        check({
          label,
          page,
          load: async () => {
            const api = await import('../network/api');
            return api.listNetworkCatalog(api.networkCatalogConditions(family, firstPage));
          },
          judge: (body) => atLeastOne(body.versions, body.page, '条'),
        }),
      )
      .concat([routeStrategyCheck, nodeCalendarCheck, lineCostBasisCheck]),
  },
  {
    number: 8,
    title: '清关配置',
    goal: '登口岸与申报路径、何时要立清关单与怎么读海关结果的合规规则、放行检查项目与门禁规则、网点关务区域与税费。',
    pages: ['customs-ports-paths', 'compliance-rules', 'customs-restrictions'],
    checks: [
      check({
        label: '至少一个可用口岸',
        page: 'customs-ports-paths',
        load: async () => {
          const api = await import('../customs/api');
          return api.listPortsPaths(api.registryConditions('candidate-port', firstPage));
        },
        judge: (body) => atLeastOne(body.ports, body.page, '个'),
      }),
      check({
        label: '至少一条申报路径',
        page: 'customs-ports-paths',
        load: async () => {
          const api = await import('../customs/api');
          return api.listPortsPaths(api.registryConditions('declaration-path', firstPage));
        },
        judge: (body) => atLeastOne(body.paths, body.page, '条'),
      }),
      check({
        label: '何时要立清关单的规则已登',
        page: 'compliance-rules',
        load: async () => {
          const api = await import('../customs/api');
          return api.listComplianceRules(api.registryConditions('case-requirement', firstPage));
        },
        judge: (body) => atLeastOne(body.rules, body.page, '条'),
      }),
      check({
        label: '海关结果的解释规则已登',
        page: 'compliance-rules',
        load: async () => {
          const api = await import('../customs/api');
          return api.listComplianceRules(api.registryConditions('interpretation', firstPage));
        },
        judge: (body) => atLeastOne(body.rules, body.page, '条'),
      }),
      check({
        label: '放行检查（门禁条件）目录已登',
        page: 'customs-restrictions',
        load: async () => (await import('../customs/api')).listGateConditions(firstPage),
        judge: (body) => atLeastOne(body.gates, body.page, '份'),
      }),
      gateRulesCheck,
      nodeZoneCheck,
    ],
  },
  {
    number: 9,
    title: '追踪与对客规则',
    goal: '登里程碑映射与分诊、通知与披露、索赔资格与授权。',
    pages: ['tracking-judgment-rules', 'disclosure-policies', 'claim-prerequisites'],
    checks: [
      visibilityCatalogueCheck('MILESTONE_MAPPING', '承运商事件的状态归类（里程碑映射）已登', 'tracking-judgment-rules'),
      triageRuleCheck,
      visibilityCatalogueCheck('DISCLOSURE_POLICY', '对客披露策略已登', 'disclosure-policies'),
      visibilityCatalogueCheck('CLAIM_ELIGIBILITY', '索赔资格已登', 'claim-prerequisites'),
    ],
  },
  {
    number: 10,
    title: '设备与账务准备',
    goal: '登扫描设备与作业范围，开结算账户并登齐结算参数（计费时点、受理前估价、费用项目、确认与对账、供应商应付、经营口径），把预付客户的到账登进来。',
    pages: ['work-devices', 'settlement-parameters', 'settlement-application'],
    checks: [
      check({
        label: '至少一台扫描设备在用',
        page: 'work-devices',
        load: async () => (await import('../work-devices/api')).listWorkDevices({ ...firstPage, filters: { status: ['REGISTERED'] } }),
        judge: (body) => atLeastOne(body.devices, body.page, '台'),
      }),
      check({
        label: '至少一个结算账户',
        page: 'settlement-parameters',
        load: async () => (await import('../settlement/api')).listSettlementParameters(),
        judge: (body) => {
          const accounts = body.rows.filter((row) => row.register === 'settlement-account').length;
          return { met: accounts > 0, fact: `已开 ${accounts} 个` };
        },
      }),
      parameterCheck('每个应收结算账户都采用了计费时点', billingMomentVerdict),
      estimateCheck,
      prepaidBalanceCheck,
      feeItemMappingCheck,
      feeItemTermsCheck,
      parameterCheck('结算时点「确认费用」与「截单出账」都已登', settlementMomentVerdict),
      parameterCheck('每个应收结算账户都登了对账安排与对账周期', statementVerdict),
      supplierPayableCheck,
      parameterCheck('供应商成本触发已登', (rows) => registeredRowsVerdict(rows, 'buy-evaluation-trigger')),
      parameterCheck('经营口径已采用', (rows) => registeredRowsVerdict(rows, 'operating-basis-adoption')),
      operatingConversionCheck,
    ],
    manual: ['做信用校验的客户在信用状况册上登了额度：管理台还没有这本册的读口，照受控命令行登记的回执核'],
  },
  {
    number: 11,
    title: '下单到签收',
    goal: '两条线各走货：受理、路线、面单、收寄、运输、轨迹，直到签收。',
    pages: ['shipment-request-inquiry', 'route-plans', 'label-transactions', 'node-operations-review', 'transport-fulfillment-review'],
    checks: [
      customerScoped(check({
        label: '至少一票运单已接受并有运单号',
        page: 'shipment-request-inquiry',
        load: async () =>
          (await import('../shipment-request/api')).listShipmentRequestViews({ ...firstPage, filters: { state: ['ACCEPTED'] } }),
        judge: (body) => {
          const numbered = body.requests.filter((row) => row.documentNumber).length;
          return numbered > 0
            ? { met: true, fact: body.page.total === null ? `这一页有 ${numbered} 票有号` : `已接受 ${body.page.total} 票` }
            : { met: false, fact: body.requests.length > 0 ? '已接受的运单还没有运单号' : '还没有已接受的运单' };
        },
      })),
      customerScoped(check({
        label: '至少一张面单已出（面单交易成功）',
        page: 'label-transactions',
        load: async () =>
          (await import('../shipment-request/api')).listLabelTransactions({
            ...firstPage,
            filters: { transactionResult: ['SUCCEEDED', 'PARTIALLY_SUCCEEDED'] },
          }),
        judge: (body) => atLeastOne(body.rows, body.page, '笔'),
      })),
      check({
        label: '至少一件包裹已收寄（收寄已形成）',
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
    manual: ['路线规划有选中线路、运费冻结成立'],
  },
  {
    number: 12,
    title: '清关',
    goal: '跨境一票走完出口清关：建清关单、申报、录海关结果、放行检查、交出、关闭。',
    pages: ['customs-cases'],
    checks: [
      check({
        label: '至少一票海关放行结果已录',
        page: 'customs-cases',
        load: async () => (await import('../customs/api')).listExternalResults({ ...firstPage, filters: { layer: ['RELEASE_RESULT'] } }),
        judge: (body) => atLeastOne(body.results, body.page, '票'),
      }),
    ],
    manual: ['线下递交与海关结果按实际办，清关单最后关闭'],
  },
  {
    number: 13,
    title: '异常与售后',
    goal: '取消、拦截、异常与索赔各走一遍，确认每种情况都有人接、有去向。',
    pages: ['exception-cases', 'cancel-parcel'],
    checks: [
      check({
        label: '至少一个异常案件已关闭',
        page: 'exception-cases',
        load: async () => (await import('../visibility/case-api')).listExceptionCaseRecords({ ...firstPage, filters: { phase: ['CLOSED'] } }),
        judge: (body) => atLeastOne(body.cases, body.page, '个'),
      }),
      customerScoped(check({
        label: '取消过一件',
        page: 'cancel-parcel',
        optional: true,
        load: async () =>
          (await import('../shipment-request/api')).listShipmentRequestViews({
            ...firstPage,
            filters: { state: ['ACCEPTED'], hasCancelledParcel: ['true'] },
          }),
        judge: (body) => {
          const cancelled = body.page?.total ?? body.requests.length;
          return { met: cancelled > 0, fact: cancelled > 0 ? `${cancelled} 票有取消的件` : '还没取消过' };
        },
      })),
    ],
    manual: ['取消一件后运单详情标出、冻结按件释放、这件不再排路线'],
  },
  {
    number: 14,
    title: '账务结果',
    goal: '费用自己出来并确认，对账单发给客户，供应商账单审出应付，收款核到账单上，经营结果看得到。',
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
        label: '至少一张对账单已发给客户',
        page: 'reconciliation',
        load: async () => {
          const api = await import('../settlement/api');
          return api.listSettlementStatements(api.registryConditions('customer-statement', { ...firstPage, filters: { voided: ['false'] } }));
        },
        judge: (body) => atLeastOne(body.statements, body.page, '张'),
      }),
      check({
        label: '至少一笔供应商应付已审出',
        page: 'supplier-bills',
        load: async () => (await import('../settlement/api')).listAuditedPayables(firstPage),
        judge: (body) => atLeastOne(body.payables, body.page, '笔'),
      }),
      check({
        label: '收款已核到账单上',
        page: 'settlement-application',
        load: async () =>
          (await import('../settlement/api')).listSettlementFundsApplications({ ...firstPage, filters: { applied: ['true'] } }),
        judge: (body) => {
          const applied = body.page?.total ?? body.facts.length;
          return { met: applied > 0, fact: applied > 0 ? `${applied} 笔已核销` : '还没有核销' };
        },
      }),
      check({
        label: '经营核算出了结果',
        page: 'operating-metrics',
        load: async () => {
          const api = await import('../settlement/api');
          return api.listSettlementOperatingResults(api.registryConditions('operating-result', firstPage));
        },
        judge: (body) =>
          body.outcome === 'OPERATING_RESULTS_LISTED' ? atLeastOne(body.results, body.page, '件') : { met: false, fact: '经营核算口径还没配置' },
      }),
    ],
  },
  {
    number: 15,
    title: '权限复核与上线',
    goal: '换各岗位账号复走，核对能看到的页面与能办的动作；看试点治理的阶段决定。',
    pages: ['operator-access', 'stage-admission'],
    checks: [
      check({
        label: '试点治理有阶段决定',
        page: 'stage-admission',
        load: async () => (await import('../governance/api')).readLatestStageReviews(),
        judge: (body) => atLeastOne(body.reviews, body.page, '份'),
      }),
      operatorCheck({
        label: '没有登记了却一格生效授予都没有的操作者',
        optional: true,
        filters: { grantStanding: ['NONE'] },
        judge: (bare) => ({ met: bare === 0, fact: bare === 0 ? '每人都有' : `${bare} 人一格都没有` }),
      }),
    ],
    manual: [
      '换只读账号把各页走一遍，不该有写入口与决定按钮',
      '换部分客户可见的账号，看不到别家的运单、面单与清单',
      '各岗位账号能看到的页面与能办的动作，与授予清单对得上',
      '抽查深色主题与窄屏',
    ],
  },
];
