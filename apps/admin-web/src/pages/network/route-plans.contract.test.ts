import { test } from 'node:test';
import { equal, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type {
  CandidateLegCostPending,
  InitialRouteEvidenceGap,
  InitialRouteListResponseBody,
  InitialRouteRecord,
  ParcelRouteNotFormed,
  ParcelRoutePlan,
  ParcelRouteStanding,
  ParcelRouteStandingListResponseBody,
  PlannedLegRecord,
  RerouteSuggestionCandidate,
  RoutePlanApplicability,
  RouteReassessmentListResponseBody,
  RouteReassessmentRecord,
} from './api';
import type { CataloguePage } from '../catalogue-query';

// 前后端之间唯一的共享物是后端包 testdata/ 里的契约夹具（票 admin-web-audit-followups/04）：
// Go 测试把 GET /route-plans 端点真答出的响应体写在那里并逐字节守着，这里读**同一个文件**校
// 本目录手写的 TS 响应类型。不复制第二份进前端树——两份就要再立一道比对门禁，且改一处时
// 另一处不会跟。路径相对 apps/admin-web：scripts/run-tests.mjs 固定以它为 cwd 起 node --test。
const fixtureRoot = '../../internal/networkrouting/adapters/http/testdata';

function readFixture(name: string): unknown {
  return JSON.parse(readFileSync(`${fixtureRoot}/${name}`, 'utf8'));
}

// TS 类型在运行时不存在，所以拿夹具校类型要先把类型的键清单写成值。下面两个工具类型让
// 清单与类型在编译期对齐：多列一个键（或把可缺席的列进必备）`satisfies` 红；漏列一个键
// `Exhaustive` 红并把漏的那个键名摆在报错里。于是 TS 这侧改名、加键、删键都在编译期红，
// Go 那侧改名、加键在运行时红——这就是「改任一侧两侧都红」的机制。
type RequiredKeys<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? never : K }[keyof T];
type OptionalKeys<T> = Exclude<keyof T, RequiredKeys<T>>;
type Exhaustive<T, Listed extends PropertyKey> = [Exclude<keyof T, Listed>] extends [never]
  ? true
  : Exclude<keyof T, Listed>;

interface KeyShape {
  readonly required: readonly string[];
  readonly optional: readonly string[];
  /** 值是对象的键，各带自己的形状。 */
  readonly nested?: Readonly<Record<string, KeyShape>>;
  /** 值是对象数组（册的行）的键，各带行形状。 */
  readonly rows?: Readonly<Record<string, KeyShape>>;
  /** 叶子不是字符串的键，各带它允许的 JSON 类型（null 也算一种，strings 是一列字符串）。 */
  readonly leaves?: Readonly<Record<string, readonly LeafType[]>>;
}

type LeafType = 'string' | 'strings' | 'number' | 'boolean' | 'null';

type Row = Record<string, unknown>;

function leafTypeOf(value: unknown): string {
  if (Array.isArray(value) && value.every((each) => typeof each === 'string')) return 'strings';
  return value === null ? 'null' : typeof value;
}

/**
 * 一个对象的键集合必须落在类型认识的键里，必备键一个不缺；值按形状逐键核：对象与行数组
 * 递归，叶子按 leaves 声明的类型核，没声明的一律字符串。
 */
function assertShape(value: unknown, shape: KeyShape, where: string): Row {
  ok(typeof value === 'object' && value !== null && !Array.isArray(value), `${where} 不是对象`);
  const record = value as Row;
  for (const key of shape.required) {
    ok(key in record, `${where} 缺必备键 ${key}——后端把它改名或去掉了，TS 类型还当它必在`);
  }
  for (const key of Object.keys(record)) {
    ok(
      shape.required.includes(key) || shape.optional.includes(key),
      `${where} 有 TS 类型不认识的键 ${key}——后端形状变了，前端类型没跟`,
    );
    const nested = shape.nested?.[key];
    const rows = shape.rows?.[key];
    if (nested) {
      assertShape(record[key], nested, `${where}.${key}`);
    } else if (rows) {
      assertRows(record[key], rows, `${where}.${key}`);
    } else {
      const allowed: readonly string[] = shape.leaves?.[key] ?? ['string'];
      const actual = leafTypeOf(record[key]);
      ok(allowed.includes(actual), `${where}.${key} 是 ${actual}，应为 ${allowed.join(' 或 ')}`);
    }
  }
  return record;
}

/** 一册的行集合：每行过 assertShape。一行都没有就无从校，算红。 */
function assertRows(value: unknown, shape: KeyShape, where: string): void {
  ok(Array.isArray(value), `${where} 不是数组`);
  ok(value.length > 0, `${where} 的夹具没有行，行形状无从校`);
  value.forEach((row, index) => assertShape(row, shape, `${where}[${index}]`));
}

/**
 * 每个可缺席键（含嵌套对象与行里的）要在夹具里至少出场一次，否则那一格被后端改名时这里不会红，夹具没覆盖到的格等于没校。
 * 同一层的行跨父行合起来核：有的行本来就不带那一格（不走运输的一段没有价），不必逐行都带。
 */
function assertOptionalKeysCovered(records: readonly Row[], shape: KeyShape, where: string): void {
  for (const key of shape.optional) {
    ok(
      records.some((row) => key in row),
      `${where} 的夹具里没有任何一行带 ${key}，可缺席键没有实例可核`,
    );
  }
  for (const [key, inner] of Object.entries({ ...shape.nested, ...shape.rows })) {
    const present = records.flatMap((row) => (row[key] === undefined ? [] : ([row[key]].flat() as Row[])));
    assertOptionalKeysCovered(present, inner, `${where}.${key}`);
  }
}

/** 整份响应体：先核形状，再核可缺席键都有实例。 */
function assertBody(value: unknown, shape: KeyShape): Row {
  const body = assertShape(value, shape, '响应体');
  assertOptionalKeysCovered([body], shape, '响应体');
  return body;
}

// —— 两册共用的翻页格 ——

const pageRequired = ['size', 'next', 'total'] as const satisfies readonly RequiredKeys<CataloguePage>[];
const pageComplete: Exhaustive<CataloguePage, (typeof pageRequired)[number]> = true;
const pageShape: KeyShape = {
  required: pageRequired,
  optional: [],
  leaves: { size: ['number'], next: ['string', 'null'], total: ['number', 'null'] },
};

// —— 初始路由册 ——

const initialRouteBodyRequired = ['outcome', 'judgments', 'page'] as const satisfies readonly RequiredKeys<InitialRouteListResponseBody>[];
const initialRouteBodyComplete: Exhaustive<InitialRouteListResponseBody, (typeof initialRouteBodyRequired)[number]> = true;

const applicabilityRequired = ['state', 'transitionedAt'] as const satisfies readonly RequiredKeys<RoutePlanApplicability>[];
const applicabilityOptional = ['basis', 'successor'] as const satisfies readonly OptionalKeys<RoutePlanApplicability>[];
const applicabilityComplete: Exhaustive<
  RoutePlanApplicability,
  (typeof applicabilityRequired)[number] | (typeof applicabilityOptional)[number]
> = true;

const judgmentRequired = [
  'customerAccountId',
  'shipmentRequestId',
  'acceptanceBaseline',
  'declaredParcelId',
  'servicePurpose',
  'conclusion',
  'recordedAt',
] as const satisfies readonly RequiredKeys<InitialRouteRecord>[];
const legRequired = ['reference', 'kind', 'from', 'to', 'responsible', 'earliest', 'latest', 'windowBasis'] as const satisfies readonly RequiredKeys<PlannedLegRecord>[];
const legOptional = [
  'costPlan',
  'costPolicy',
  'costAmount',
  'costCurrency',
  'costFactsBasis',
  'costEvaluation',
] as const satisfies readonly OptionalKeys<PlannedLegRecord>[];
const legComplete: Exhaustive<PlannedLegRecord, (typeof legRequired)[number] | (typeof legOptional)[number]> = true;

const judgmentOptional = ['serviceProduct', 'planVersion', 'selectedLine', 'routeStrategy', 'legs', 'applicability'] as const satisfies readonly OptionalKeys<InitialRouteRecord>[];
const judgmentComplete: Exhaustive<
  InitialRouteRecord,
  (typeof judgmentRequired)[number] | (typeof judgmentOptional)[number]
> = true;

const judgmentShape: KeyShape = {
  required: judgmentRequired,
  optional: judgmentOptional,
  nested: { applicability: { required: applicabilityRequired, optional: applicabilityOptional } },
  rows: { legs: { required: legRequired, optional: legOptional } },
};

// —— 路由复核册 ——

const reassessmentBodyRequired = ['outcome', 'reassessments', 'page'] as const satisfies readonly RequiredKeys<RouteReassessmentListResponseBody>[];
const reassessmentBodyComplete: Exhaustive<RouteReassessmentListResponseBody, (typeof reassessmentBodyRequired)[number]> = true;

const reassessmentRequired = [
  'correlationId',
  'customerAccountId',
  'shipmentRequestId',
  'acceptanceBaseline',
  'declaredParcelId',
  'servicePurpose',
  'conclusion',
  'reassessedAt',
  'recordedAt',
] as const satisfies readonly RequiredKeys<RouteReassessmentRecord>[];
const reassessmentOptional = [
  'reviewedPlan',
  'lapseBasis',
  'candidateState',
  'rerouteState',
] as const satisfies readonly OptionalKeys<RouteReassessmentRecord>[];
const reassessmentComplete: Exhaustive<
  RouteReassessmentRecord,
  (typeof reassessmentRequired)[number] | (typeof reassessmentOptional)[number]
> = true;

const reassessmentShape: KeyShape = { required: reassessmentRequired, optional: reassessmentOptional };

// —— 每件包裹现在走哪条路 ——

const standingBodyRequired = ['outcome', 'standings', 'page'] as const satisfies readonly RequiredKeys<ParcelRouteStandingListResponseBody>[];
const standingBodyOptional = ['facets'] as const satisfies readonly OptionalKeys<ParcelRouteStandingListResponseBody>[];
const standingBodyComplete: Exhaustive<
  ParcelRouteStandingListResponseBody,
  (typeof standingBodyRequired)[number] | (typeof standingBodyOptional)[number]
> = true;

const standingRequired = [
  'customerAccountId',
  'shipmentRequestId',
  'acceptanceBaseline',
  'declaredParcelId',
  'servicePurpose',
  'standing',
  'judgedAt',
  'waitingSince',
] as const satisfies readonly RequiredKeys<ParcelRouteStanding>[];
const standingOptional = ['serviceProduct', 'ended', 'candidates', 'notFormed', 'plan', 'recheck', 'review'] as const satisfies readonly OptionalKeys<ParcelRouteStanding>[];
const standingComplete: Exhaustive<ParcelRouteStanding, (typeof standingRequired)[number] | (typeof standingOptional)[number]> = true;

const candidateRequired = ['id', 'outcome'] as const satisfies readonly RequiredKeys<RerouteSuggestionCandidate>[];
const candidateOptional = ['reason'] as const satisfies readonly OptionalKeys<RerouteSuggestionCandidate>[];
const candidateComplete: Exhaustive<RerouteSuggestionCandidate, (typeof candidateRequired)[number] | (typeof candidateOptional)[number]> = true;

const planRequired = ['version', 'source', 'routeStrategy', 'effectiveFrom', 'rerouted', 'applicability', 'legs'] as const satisfies readonly RequiredKeys<ParcelRoutePlan>[];
const planOptional = ['selectedLine', 'leftAt', 'leftBasis'] as const satisfies readonly OptionalKeys<ParcelRoutePlan>[];
const planComplete: Exhaustive<ParcelRoutePlan, (typeof planRequired)[number] | (typeof planOptional)[number]> = true;

const notFormedRequired = ['reason'] as const satisfies readonly RequiredKeys<ParcelRouteNotFormed>[];
const notFormedOptional = ['tiedCandidates', 'pendingCosts', 'gaps'] as const satisfies readonly OptionalKeys<ParcelRouteNotFormed>[];
const notFormedComplete: Exhaustive<ParcelRouteNotFormed, (typeof notFormedRequired)[number] | (typeof notFormedOptional)[number]> = true;

const pendingCostRequired = ['candidate', 'ordinal', 'cause'] as const satisfies readonly RequiredKeys<CandidateLegCostPending>[];
const pendingCostOptional = ['plan', 'issues'] as const satisfies readonly OptionalKeys<CandidateLegCostPending>[];
const pendingCostComplete: Exhaustive<CandidateLegCostPending, (typeof pendingCostRequired)[number] | (typeof pendingCostOptional)[number]> = true;

const gapRequired = ['reference', 'scope', 'reassessment'] as const satisfies readonly RequiredKeys<InitialRouteEvidenceGap>[];
const gapOptional = ['affected'] as const satisfies readonly OptionalKeys<InitialRouteEvidenceGap>[];
const gapComplete: Exhaustive<InitialRouteEvidenceGap, (typeof gapRequired)[number] | (typeof gapOptional)[number]> = true;

const standingShape: KeyShape = {
  required: standingRequired,
  optional: standingOptional,
  nested: {
    plan: { required: planRequired, optional: planOptional, leaves: { rerouted: ['boolean'] }, rows: { legs: { required: legRequired, optional: legOptional } } },
    notFormed: {
      required: notFormedRequired,
      optional: notFormedOptional,
      leaves: { tiedCandidates: ['strings'] },
      rows: {
        pendingCosts: { required: pendingCostRequired, optional: pendingCostOptional, leaves: { ordinal: ['number'], issues: ['strings'] } },
        gaps: { required: gapRequired, optional: gapOptional, leaves: { affected: ['strings'] } },
      },
    },
    ended: { required: ['by', 'at'], optional: [] },
    recheck: { required: ['reason', 'triggerOccurredAt', 'settledAt'], optional: [] },
    review: { required: ['candidateState', 'reviewedAt'], optional: [] },
  },
  rows: { candidates: { required: candidateRequired, optional: candidateOptional } },
};

// 这几个常量只为让编译器替清单作证，运行时没有读者。
void pageComplete;
void initialRouteBodyComplete;
void applicabilityComplete;
void judgmentComplete;
void legComplete;
void reassessmentBodyComplete;
void reassessmentComplete;
void standingBodyComplete;
void standingComplete;
void candidateComplete;
void planComplete;
void notFormedComplete;
void pendingCostComplete;
void gapComplete;

test('GET /route-plans?register=initial-route 的契约夹具与 InitialRouteListResponseBody 逐键对得上', () => {
  const body = assertBody(
    readFixture('route_plans_initial_route.json'),
    { required: initialRouteBodyRequired, optional: [], nested: { page: pageShape }, rows: { judgments: judgmentShape } },
  );
  equal(body.outcome, 'INITIAL_ROUTES_LISTED' satisfies InitialRouteListResponseBody['outcome']);
});

test('GET /route-plans?register=reassessment 的契约夹具与 RouteReassessmentListResponseBody 逐键对得上', () => {
  const body = assertBody(
    readFixture('route_plans_reassessment.json'),
    { required: reassessmentBodyRequired, optional: [], nested: { page: pageShape }, rows: { reassessments: reassessmentShape } },
  );
  equal(body.outcome, 'ROUTE_REASSESSMENTS_LISTED' satisfies RouteReassessmentListResponseBody['outcome']);
});

test('GET /route-parcel-standings 的契约夹具与 ParcelRouteStandingListResponseBody 逐键对得上', () => {
  const facet: KeyShape = { required: ['value', 'count'], optional: [], leaves: { count: ['number'] } };
  const body = assertBody(
    readFixture('route_parcel_standings.json'),
    {
      required: standingBodyRequired,
      optional: standingBodyOptional,
      nested: { page: pageShape, facets: { required: ['recheckOpen'], optional: [], rows: { recheckOpen: facet } } },
      rows: { standings: standingShape },
    },
  );
  equal(body.outcome, 'PARCEL_ROUTE_STANDINGS_LISTED' satisfies ParcelRouteStandingListResponseBody['outcome']);
});
