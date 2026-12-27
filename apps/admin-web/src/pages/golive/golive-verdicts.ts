import type { CheckVerdict } from './golive-judge';
import type {
  CandidatePortRecord,
  CaseRequirementRuleRecord,
  DeclarationPathRecord,
  GateConditionCatalogueRecord,
  GateRuleKeyRecord,
  InterpretationRuleRecord,
  JurisdictionCoverageRecord,
  NodeCustomsZoneRecord,
} from '../customs/api';
import type { HeldGrants } from '../operator-grants';
import type { NetworkVersionRecord } from '../network/api';
import { chargeReasonLabels, type ChargeConditionPayload } from '../party/charge-conditions';
import { versionsNeedingChannels, versionsWithoutChannels } from '../party/product-channel-coverage';
import type { SettlementParameterRow } from '../settlement/parameters';

// 上线向导里要把几本册对起来才判得出的判据：纯函数，node:test 钉着；取数在 golive-steps.ts。只引类型与零依赖的判法，工作台引
// 向导时不把各域的 api 与词表钉进入口块。
//
// 每个判据没做到时都说缺的是哪几个（「缺：A、B」），做到时说数了多少——实施人员照着补，不必再去各页一行行对。

const instant = (value: string | undefined): number => (value === undefined || value === '' ? Number.NaN : Date.parse(value));

/** 一段区间此刻在不在：起点不晚于此刻，终点缺席或晚于此刻。起点读不出的不算在。 */
export function inForce(startsAt: string | undefined, endsAt: string | undefined, now: Date): boolean {
  const at = now.getTime();
  const start = instant(startsAt);
  const end = instant(endsAt);
  return !Number.isNaN(start) && start <= at && (Number.isNaN(end) || end > at);
}

/** 缺的那几个：至多列五个，其余只报总数，免得一句话铺满整块。 */
export function listed(items: readonly string[]): string {
  const shown = items.slice(0, 5).join('、');
  return items.length > 5 ? `${shown} 等 ${items.length} 个` : shown;
}

/** 逐个对上：subjects 是该做到的那一批，missingOf 说某一个缺什么（不缺答 null）。一个都没有时答 none。 */
function everyCovered(subjects: readonly string[], missingOf: (subject: string) => string | null, what: string, none: string): CheckVerdict {
  if (subjects.length === 0) return { met: false, fact: none };
  const missing = subjects.flatMap((subject) => {
    const gap = missingOf(subject);
    return gap === null ? [] : [gap];
  });
  return missing.length === 0 ? { met: true, fact: `${subjects.length} ${what}均已齐备` } : { met: false, fact: `缺：${listed(missing)}` };
}

const unique = (values: readonly unknown[]): string[] =>
  [...new Set(values.filter((value): value is string => typeof value === 'string' && value !== ''))].sort();

// —— 第 7 步：网络。线路、运输连接与服务日历都按版本登，同一个编码此刻只认区间覆盖此刻、版本号最大的那一版。

/** 每个键此刻在用的那一版：区间覆盖此刻的各版里版本号最大的。键读不出的行不算。 */
export function inForceByKey<Row extends Pick<NetworkVersionRecord, 'version' | 'effectiveFrom' | 'effectiveTo'>>(
  rows: readonly Row[],
  key: (row: Row) => string | undefined,
  now: Date,
): Map<string, Row> {
  const live = new Map<string, Row>();
  for (const row of rows) {
    const code = key(row);
    if (code === undefined || code === '' || !inForce(row.effectiveFrom, row.effectiveTo, now)) continue;
    const held = live.get(code);
    if (held === undefined || held.version < row.version) live.set(code, row);
  }
  return live;
}

/** 在用线路经过的网点：各段运输连接此刻那一版的两端，加上不经连接的线路指名的唯一网点。 */
export function nodesInUse(lines: readonly NetworkVersionRecord[], connections: readonly NetworkVersionRecord[], now: Date): string[] {
  const liveConnections = inForceByKey(connections, (row) => row.code, now);
  const nodes: (string | undefined)[] = [];
  for (const line of inForceByKey(lines, (row) => row.code, now).values()) {
    nodes.push(line.soleNode);
    for (const code of line.segments ?? []) {
      const connection = liveConnections.get(code);
      nodes.push(connection?.fromNode, connection?.toNode);
    }
  }
  return unique(nodes);
}

/**
 * 在用线路经过的每个网点都有此刻在用、登了处理时长的服务日历：路线规划按网点日历排截单、处理与派送，缺一个网点（或那一版没登
 * 处理时长）那条线就排不出时刻。
 */
export function nodeCalendarVerdict(
  lines: readonly NetworkVersionRecord[],
  connections: readonly NetworkVersionRecord[],
  calendars: readonly NetworkVersionRecord[],
  now: Date,
): CheckVerdict {
  const covered = inForceByKey(
    calendars.filter((row) => row.targetKind === 'NODE'),
    (row) => row.targetCode,
    now,
  );
  return everyCovered(
    nodesInUse(lines, connections, now),
    (node) => (covered.get(node)?.processingMinutes !== undefined ? null : node),
    '个在用线路经过的网点',
    '暂无在用的线路',
  );
}

/**
 * 在用线路经过的每条运输连接都有此刻在用、登了运输时长的服务日历：路线规划按它排这一段的到达时刻，缺一条，经它的线路就排不出
 * 路线（不按零分钟补）。在用线路都不经运输连接时没有可缺的。
 */
export function connectionTravelVerdict(lines: readonly NetworkVersionRecord[], calendars: readonly NetworkVersionRecord[], now: Date): CheckVerdict {
  const liveLines = [...inForceByKey(lines, (row) => row.code, now).values()];
  if (liveLines.length === 0) return { met: false, fact: '暂无在用的线路' };
  const timed = inForceByKey(
    calendars.filter((row) => row.targetKind === 'CONNECTION'),
    (row) => row.targetCode,
    now,
  );
  const used = unique(liveLines.flatMap((line) => line.segments ?? []));
  if (used.length === 0) return { met: true, fact: '在用线路都不经运输' };
  return everyCovered(used, (code) => (timed.get(code)?.bufferMinutes !== undefined ? null : code), '条在用线路经过的运输', '暂无在用的线路');
}

/** 这本册此刻在用的有几个：同一编码只数此刻在用的那一版，截止了的旧版与还没生效的不算。 */
export function inForceCountVerdict(rows: readonly NetworkVersionRecord[], unit: string, now: Date): CheckVerdict {
  const live = inForceByKey(rows, (row) => row.code, now);
  return live.size > 0 ? { met: true, fact: `在用 ${live.size} ${unit}` } : { met: false, fact: '暂无在用的' };
}

/** 每条在用线路的各段都挂了成本依据：缺一段，路线规划就停在候选成本未齐，选不出线路。段号从 1 数给人看。 */
export function lineCostBasisVerdict(lines: readonly NetworkVersionRecord[], now: Date): CheckVerdict {
  const live = inForceByKey(lines, (row) => row.code, now);
  return everyCovered(
    [...live.keys()].sort(),
    (code) => {
      const line = live.get(code);
      const covered = new Set((line?.costBases ?? []).map((basis) => basis.segmentIndex));
      const missing = (line?.segments ?? []).map((_, index) => index).filter((index) => !covered.has(index));
      return missing.length === 0 ? null : `${code} 第 ${missing.map((index) => index + 1).join('、')} 段`;
    },
    '条在用线路',
    '暂无在用的线路',
  );
}

// —— 第 5 步：商业策略。

/** 策略册的一行：正文册带生效区间，别的册没有这两格。 */
export interface PolicyWindow {
  effectiveStartsAt?: string;
  effectiveEndsAt?: string;
}

/**
 * 没有状态维的策略册「已发布」怎么认：行上带生效区间的，此刻至少一版在期；都不带的，至少登了一行。还没到起点或已过终点的版本
 * 不算——委托接进来解析时选不中它们。
 */
export function policyInForceVerdict(rows: readonly PolicyWindow[], now: Date): CheckVerdict {
  if (rows.length === 0) return { met: false, fact: '暂无' };
  const windowed = rows.filter((row) => row.effectiveStartsAt !== undefined);
  if (windowed.length === 0) return { met: true, fact: `已有 ${rows.length} 条` };
  const current = windowed.filter((row) => inForce(row.effectiveStartsAt, row.effectiveEndsAt, now)).length;
  return current > 0 ? { met: true, fact: `当前生效 ${current} 条` } : { met: false, fact: `已登记 ${rows.length} 条，当前均不在生效期内` };
}

// —— 第 8 步：清关配置。

/**
 * 在用线路经过的每个网点都有此刻在用的关务区域。按全部在用网点核，不只核跨关区的那几段：跨不跨关区本身要两端网点都登了区域
 * 才判得出，还没登的时候分不出哪段跨，所以每个在用网点都要登。
 */
export function nodeZoneVerdict(
  lines: readonly NetworkVersionRecord[],
  connections: readonly NetworkVersionRecord[],
  zones: readonly Pick<NodeCustomsZoneRecord, 'node' | 'appliesFrom' | 'appliesUntil'>[],
  now: Date,
): CheckVerdict {
  const covered = new Set(zones.filter((zone) => inForce(zone.appliesFrom, zone.appliesUntil, now)).map((zone) => zone.node));
  return everyCovered(nodesInUse(lines, connections, now), (node) => (covered.has(node) ? null : node), '个在用线路经过的网点', '暂无在用的线路');
}

// —— 第 8 步：在用线路跨境的两侧。一条线从起点网点出发、到终点网点交付：起点是哪国的揽收网点、终点是哪国的派送网点，看服务
// 区域登的覆盖；两国不同就跨境，起点那一国是出口一侧，终点那一国是进口一侧。

/** 跨境的一侧：哪一国、出口还是进口。 */
export interface BorderSide {
  country: string;
  direction: 'EXPORT' | 'IMPORT';
}

const sideKey = (side: BorderSide): string => `${side.country} ${side.direction === 'EXPORT' ? '出口' : '进口'}`;

/**
 * 在用线路跨境的各侧，去重后按国家排。起点或终点网点没被任何在用服务区域登为揽收 / 派送网点的线路说不出两端在哪国，不算——
 * 那条线本就排不出路线（路线规划按服务区域找起讫网点）。
 */
export function borderSidesInUse(
  lines: readonly NetworkVersionRecord[],
  connections: readonly NetworkVersionRecord[],
  areas: readonly NetworkVersionRecord[],
  now: Date,
): BorderSide[] {
  const liveConnections = inForceByKey(connections, (row) => row.code, now);
  const liveAreas = [...inForceByKey(areas, (row) => row.code, now).values()];
  const countriesOf = (node: string | undefined, nodesOf: (area: NetworkVersionRecord) => readonly string[] | undefined): string[] =>
    node === undefined ? [] : unique(liveAreas.filter((area) => nodesOf(area)?.includes(node)).map((area) => area.coverage?.country));
  const sides = new Map<string, BorderSide>();
  for (const line of inForceByKey(lines, (row) => row.code, now).values()) {
    const segments = line.segments ?? [];
    const first = line.soleNode ?? liveConnections.get(segments[0] ?? '')?.fromNode;
    const last = line.soleNode ?? liveConnections.get(segments[segments.length - 1] ?? '')?.toNode;
    for (const origin of countriesOf(first, (area) => area.coverage?.originNodes)) {
      for (const destination of countriesOf(last, (area) => area.coverage?.destinationNodes)) {
        if (origin === destination) continue;
        for (const side of [
          { country: origin, direction: 'EXPORT' },
          { country: destination, direction: 'IMPORT' },
        ] as const) {
          sides.set(sideKey(side), side);
        }
      }
    }
  }
  return [...sides.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([, side]) => side);
}

type CoverageRow = Pick<JurisdictionCoverageRecord, 'jurisdiction' | 'countries' | 'inForce'>;

/** 此刻覆盖到这一国的辖区。 */
function jurisdictionsCovering(country: string, coverages: readonly CoverageRow[]): Set<string> {
  return new Set(coverages.filter((row) => row.inForce && row.countries.includes(country)).map((row) => row.jurisdiction));
}

/**
 * 跨境的每一侧都登了「何时要立清关单」：覆盖到这一国的辖区里，有一条同方向的规则（要立、不用立都算——「不用立」也是带依据的
 * 决定，没登才是未决）。辖区要登覆盖：没登覆盖的辖区说不出管哪国，待建清关单把它的规则列给所有国家由人核，算不上这一侧定了。
 */
export function caseRequirementSidesVerdict(
  sides: readonly BorderSide[],
  rules: readonly Pick<CaseRequirementRuleRecord, 'jurisdiction' | 'direction'>[],
  coverages: readonly CoverageRow[],
): CheckVerdict {
  return everyCovered(
    sides.map(sideKey),
    (key) => {
      const side = sides.find((candidate) => sideKey(candidate) === key) as BorderSide;
      const covering = jurisdictionsCovering(side.country, coverages);
      return rules.some((rule) => rule.direction === side.direction && covering.has(rule.jurisdiction)) ? null : key;
    },
    '个跨境的一侧',
    '暂无跨境的在用线路',
  );
}

/**
 * 跨境的每一侧都有此刻生效的申报路径：方向对得上，经的口岸此刻在册、登的国家就是这一国。关务适用性判断就是这样两级对的，缺了
 * 这一侧，经它的候选路线答不可用。
 */
export function declarationPathSidesVerdict(
  sides: readonly BorderSide[],
  ports: readonly Pick<CandidatePortRecord, 'port' | 'country' | 'appliesFrom' | 'appliesUntil'>[],
  paths: readonly Pick<DeclarationPathRecord, 'port' | 'direction' | 'appliesFrom' | 'appliesUntil'>[],
  now: Date,
): CheckVerdict {
  const portCountry = new Map(
    ports.filter((port) => inForce(port.appliesFrom, port.appliesUntil, now)).map((port) => [port.port, port.country] as const),
  );
  const livePaths = paths.filter((path) => inForce(path.appliesFrom, path.appliesUntil, now));
  return everyCovered(
    sides.map(sideKey),
    (key) => {
      const side = sides.find((candidate) => sideKey(candidate) === key) as BorderSide;
      return livePaths.some((path) => path.direction === side.direction && portCountry.get(path.port) === side.country) ? null : key;
    },
    '个跨境的一侧',
    '暂无跨境的在用线路',
  );
}

/**
 * 答要立清关单的每个辖区都登了此刻生效的「放行结果」读法：海关回执逐层按读法判读，放行结果那一层读不出，清关单就等不到放行，
 * 等放行的那几步一直卡着。没有要立的规则时没有要判的辖区，算做到。
 */
export function releaseReadingVerdict(
  rules: readonly Pick<CaseRequirementRuleRecord, 'jurisdiction' | 'required'>[],
  readings: readonly Pick<InterpretationRuleRecord, 'layer' | 'jurisdiction' | 'appliesFrom' | 'appliesUntil'>[],
  now: Date,
): CheckVerdict {
  const required = unique(rules.filter((rule) => rule.required).map((rule) => rule.jurisdiction));
  if (required.length === 0) return { met: true, fact: '没有要立清关单的辖区' };
  const read = new Set(
    readings
      .filter((reading) => reading.layer === 'RELEASE_RESULT' && inForce(reading.appliesFrom, reading.appliesUntil, now))
      .map((reading) => reading.jurisdiction),
  );
  return everyCovered(required, (jurisdiction) => (read.has(jurisdiction) ? null : jurisdiction), '个要立清关单的辖区', '');
}

/**
 * 有进口清关时，清关单要认得出这一步在不在自己辖区里：在用网点的关务区域写产品国家 / 地区目录里的码（countries），答要立进口单
 * 的辖区登了覆盖。认不出时放行检查照旧逐单读门禁，进口单会在出口国就把货卡住（进口国海关只在货到之后才放行）。没有要立的进口
 * 规则时不涉及。
 */
export function importJurisdictionVerdict(
  rules: readonly Pick<CaseRequirementRuleRecord, 'jurisdiction' | 'direction' | 'required'>[],
  coverages: readonly CoverageRow[],
  nodes: readonly string[],
  zones: readonly Pick<NodeCustomsZoneRecord, 'node' | 'zone' | 'appliesFrom' | 'appliesUntil'>[],
  countries: ReadonlySet<string>,
  now: Date,
): CheckVerdict {
  const importing = unique(rules.filter((rule) => rule.required && rule.direction === 'IMPORT').map((rule) => rule.jurisdiction));
  if (importing.length === 0) return { met: true, fact: '没有要立进口清关单的规则，不涉及' };
  const covered = new Set(coverages.filter((row) => row.inForce).map((row) => row.jurisdiction));
  const zoneOf = new Map(zones.filter((zone) => inForce(zone.appliesFrom, zone.appliesUntil, now)).map((zone) => [zone.node, zone.zone] as const));
  const missing = [
    ...importing.filter((jurisdiction) => !covered.has(jurisdiction)).map((jurisdiction) => `${jurisdiction}（辖区没登覆盖）`),
    ...nodes.filter((node) => !countries.has(zoneOf.get(node) ?? '')).map((node) => `${node}（区域不是国家 / 地区码）`),
  ];
  return missing.length === 0
    ? { met: true, fact: `${importing.length} 个进口辖区、${nodes.length} 个在用网点均已齐备` }
    : { met: false, fact: `缺：${listed(missing)}` };
}

type GateKey = Pick<GateRuleKeyRecord, 'scope' | 'action' | 'boundary'>;

const gateKeyOf = (row: GateKey): string => `${row.scope}\u0000${row.action}\u0000${row.boundary}`;

/**
 * 要等放行的每一步（门禁目录上没写明不受检查的那几份）都登了税费付款与毛重差异两条规则：缺一条，放行检查在那一步答规则未配置。
 * 「不是这一步的前提」也算登了。键要逐字对上——某批次登了自己的目录，两条规则也只认批次自己的，不拿监管程序那一份补。目录一份都
 * 没登时不算做到；登了的全写明不受检查，就没有要登规则的步骤。actionLabel 把动作码说成中文，由调用方给。
 */
export function gateRulesVerdict(
  gates: readonly (GateKey & Pick<GateConditionCatalogueRecord, 'notGuarded'>)[],
  dutyRules: readonly GateKey[],
  weightRules: readonly GateKey[],
  actionLabel: (code: string) => string,
): CheckVerdict {
  if (gates.length === 0) return { met: false, fact: '尚未登记放行检查目录' };
  const guarded = new Map(gates.filter((gate) => !gate.notGuarded).map((gate) => [gateKeyOf(gate), gate] as const));
  if (guarded.size === 0) return { met: true, fact: `已登记的 ${gates.length} 份目录均注明无需检查，没有需要登记规则的步骤` };
  const duty = new Set(dutyRules.map(gateKeyOf));
  const weight = new Set(weightRules.map(gateKeyOf));
  return everyCovered(
    [...guarded.keys()].sort(),
    (key) => {
      const hasDuty = duty.has(key);
      const hasWeight = weight.has(key);
      if (hasDuty && hasWeight) return null;
      const gate = guarded.get(key);
      const where = gate === undefined ? key : `${actionLabel(gate.action)}·${gate.boundary}${gate.scope === '*' ? '' : `·批次 ${gate.scope}`}`;
      return `${where} 的${!hasDuty && !hasWeight ? '两条规则' : hasDuty ? '毛重差异规则' : '税费付款规则'}`;
    },
    '个要等放行的步骤',
    '没有要等放行的步骤',
  );
}

/**
 * 在用线路与在用路线策略指名的每个适用范围，都取得到唯一一份此刻生效的路线策略：路线规划先取指名这个产品的策略，没有再取网络服务
 * 形态通用的那份，取到的那一层零份或不止一份都判不出线路（目录判不了），那个范围的包裹就排不出路线。只有策略指名的产品也要对——
 * 它的线路可能都登成网络服务形态，两份策略同时指名它照样判不下去。范围项是网络服务形态时只看指名它的；别的项看作产品编码，没有
 * 指名它的再看网络服务形态通用的那份。网络服务形态就是派发进程排路线所用的服务目的，与种子说明里那一句同值。同一个策略编码只认
 * 此刻在用的那一版。
 */
export function routeStrategyVerdict(lines: readonly NetworkVersionRecord[], strategies: readonly NetworkVersionRecord[], now: Date): CheckVerdict {
  const liveLines = [...inForceByKey(lines, (row) => row.code, now).values()];
  if (liveLines.length === 0) return { met: false, fact: '暂无在用的线路' };
  const live = [...inForceByKey(strategies, (row) => row.code, now).values()];
  const scopes = unique([...liveLines, ...live].flatMap((row) => row.applicableScopes ?? []));
  const naming = (scope: string) => unique(live.filter((strategy) => (strategy.applicableScopes ?? []).includes(scope)).map((strategy) => strategy.code));
  return everyCovered(
    scopes,
    (scope) => {
      const named = naming(scope);
      const fallsBack = named.length === 0 && scope !== routedForm;
      const matched = fallsBack ? naming(routedForm) : named;
      if (matched.length === 1) return null;
      const where = fallsBack ? '没有指名它的选线规则，网络服务通用的' : '';
      return matched.length === 0
        ? `${scope}（${where || '没有生效的选线规则'}${fallsBack ? '也没有' : ''}）`
        : `${scope}（${where}同时有 ${matched.length} 份生效：${matched.join('、')}）`;
    },
    '个在用的适用范围',
    '暂无在用的线路',
  );
}

/** 在用的每份路线策略都登了冻结方式：没登的，用它的包裹运输途中每次复核都判不成，路线失效了系统也看不出来。 */
export function freezeFormVerdict(strategies: readonly NetworkVersionRecord[], now: Date): CheckVerdict {
  const live = [...inForceByKey(strategies, (row) => row.code, now).values()];
  return everyCovered(
    unique(live.map((row) => row.code)),
    (code) => (live.some((row) => row.code === code && !row.freezeForm) ? `${code}（没定还剩几段路时不再改道）` : null),
    '份在用的选线规则',
    '暂无在用的选线规则',
  );
}

/** 排路线的服务形态：面单渠道形态的产品不要求路线判断。 */
const routedForm = 'NETWORK_SERVICE';

// —— 第 6 步：价卡。

export interface CardInForce {
  planId: string;
  planVersion: string;
  effectiveFrom: string;
  effectiveTo?: string;
  selectionEndsAt?: string;
  retiredAt?: string;
}

/** 一张价卡此刻在不在用：适用期覆盖此刻，且没退役、没截止（退役与截止是册上另记的收尾，不改适用期）。 */
export function cardInForce(card: CardInForce, now: Date): boolean {
  const passed = (value: string | undefined) => !Number.isNaN(instant(value)) && instant(value) <= now.getTime();
  return inForce(card.effectiveFrom, card.effectiveTo, now) && !passed(card.selectionEndsAt) && !passed(card.retiredAt);
}

/** 同一个价格方案此刻只该有一版在用：两版同时在用时计价取哪一版要人来裁，费用会停下。 */
export function singleVersionVerdict(cards: readonly CardInForce[], now: Date): CheckVerdict {
  const versions = new Map<string, string[]>();
  for (const card of cards.filter((candidate) => cardInForce(candidate, now))) {
    versions.set(card.planId, [...(versions.get(card.planId) ?? []), card.planVersion]);
  }
  const doubled = [...versions.entries()].filter(([, held]) => held.length > 1).sort(([left], [right]) => left.localeCompare(right));
  if (doubled.length === 0) return { met: true, fact: `在用的 ${versions.size} 个方案均只有一个版本` };
  return { met: false, fact: `多个版本同时在用：${listed(doubled.map(([plan, held]) => `${plan}（${[...held].sort().join('、')}）`))}` };
}

/** 读回的一版价卡：标识与规范化文档；文档读不到（查无、本构建读不了）时是 undefined。 */
export interface CardDocument {
  planId: string;
  planVersion: string;
  /** SELL 是给客户的价，BUY 是供应商的价。 */
  direction?: string;
  document: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** 每张在用的价卡都声明了金额取整：没声明的卡算出的费用结算侧不收（金额精度未声明），费用停在那里。 */
export function amountRoundingVerdict(cards: readonly CardDocument[]): CheckVerdict {
  const refOf = (card: CardDocument) => `${card.planId}@${card.planVersion}`;
  const declared = new Set(cards.filter((card) => isRecord(card.document) && card.document.amountRounding !== undefined).map(refOf));
  return everyCovered(unique(cards.map(refOf)), (ref) => (declared.has(ref) ? null : ref), '张在用的价卡', '暂无在用的价卡');
}

/**
 * 汇率与费率有没有过期没登的。先说该登的，再说没定公布周期的——没定周期的系统看不出旧不旧，不能算「都没过期」。按期公布的金额只在旺季
 * 这类时段有期次，窗外本来就没有数值，读口不把它算作该登。新一期登了还没复核的，读口也不算该登，但计价用不上它，同样不能算没过期。
 */
export function seriesFreshnessVerdict(
  series: readonly { kind?: string; standing?: string; needsRegistration?: boolean; unreviewedVersionCount?: number }[],
): CheckVerdict {
  if (series.length === 0) return { met: false, fact: '暂无' };
  const lapsed = series.filter((row) => row.needsRegistration === true).length;
  if (lapsed > 0) return { met: false, fact: `${lapsed} 项该登新一期` };
  const unusable = series.filter(
    (row) => row.standing === 'NOT_IN_FORCE' || row.standing === 'OVERDUE' || (row.standing === 'OUT_OF_PERIOD' && row.kind !== 'PUBLISHED_AMOUNT'),
  );
  const waiting = unusable.filter((row) => (row.unreviewedVersionCount ?? 0) > 0).length;
  if (waiting > 0) return { met: false, fact: `${waiting} 项登了新数值，等复核通过才能用` };
  if (unusable.length > 0) return { met: false, fact: `${unusable.length} 项现在没有可用的数值` };
  const unknown = series.filter((row) => row.standing === undefined || row.standing === 'UNSCHEDULED').length;
  if (unknown > 0) return { met: false, fact: `${unknown} 项没定公布周期，看不出旧不旧` };
  return { met: true, fact: `${series.length} 项都没过期` };
}

/** 一张价卡会出的计价费用代码：基础运费、各条固定费与附加费规则的码，声明了总额上下限的再加补足与冲减那两个码。 */
export function chargeCodesOf(document: unknown): string[] {
  if (!isRecord(document)) return [];
  const codes: unknown[] = [document.baseChargeCode];
  for (const rules of [document.rules, document.surchargeRules]) {
    if (Array.isArray(rules)) codes.push(...rules.filter(isRecord).map((rule) => rule.code));
  }
  const bounds = document.totalChargeBounds;
  if (isRecord(bounds)) {
    if (bounds.minimum !== undefined) codes.push('MINIMUM_CHARGE');
    if (bounds.maximum !== undefined) codes.push('MAXIMUM_CHARGE');
  }
  return unique(codes);
}

// —— 第 10 步：结算参数。各本册由同一个读口一次交回，行是「列名 → 串」。

const fieldsOf = (rows: readonly SettlementParameterRow[], register: string) => rows.filter((row) => row.register === register).map((row) => row.fields);

const valuesOf = (rows: readonly SettlementParameterRow[], register: string, field: string) => new Set(fieldsOf(rows, register).map((fields) => fields[field]));

export function receivableAccounts(rows: readonly SettlementParameterRow[]): string[] {
  return unique(fieldsOf(rows, 'settlement-account').filter((fields) => fields.direction === 'RECEIVABLE').map((fields) => fields.account_id));
}

/** 每个应收结算账户都采用了计费时点（按件或按票任一本）：没采用的账户，它的包裹不发起计费。 */
export function billingMomentVerdict(rows: readonly SettlementParameterRow[]): CheckVerdict {
  const adopted = new Set([...valuesOf(rows, 'sell-billing-moment-adoption', 'account_id'), ...valuesOf(rows, 'shipment-billing-moment-adoption', 'account_id')]);
  return everyCovered(receivableAccounts(rows), (account) => (adopted.has(account) ? null : account), '个应收结算账户', '暂无应收结算账户');
}

/** 合同的一版：对象与版本，与各费用范围的财务控制约定（指名策略即要做控制，带不适用依据即不做）。 */
export interface ControlledContract {
  objectId: string;
  version: string;
  bindings: readonly { policyId?: string; inapplicabilityBasis?: string }[];
}

/** 结算政策的一版：属于哪一版客户合同（`对象/版本`），按哪个法人、相对方与币种结。 */
export interface ContractSettlementPolicy {
  objectId: string;
  contractLabel: string;
  legalEntity: string;
  counterparty: string;
  currency: string;
}

/**
 * 要做接受前财务控制的合同，结算账户都采用了受理前估价：冻结与信用占用的金额就是这份估价，没采用的账户控制判不出占多少，委托接
 * 不下。账户的认法照接受时的作用域：委托的商业解析采用属于这一版合同的结算政策，结算账户按政策的（法人、相对方、币种、政策对象）
 * 加应收方向在册上找。相对方是政策上登的结算相对方（客户参与方），不是合同指名的客户账户，两者不拿来互比。合同还没有结算政策、
 * 政策还没有对应的应收账户，同样说出来。
 */
export function estimateVerdict(
  rows: readonly SettlementParameterRow[],
  contracts: readonly ControlledContract[],
  policies: readonly ContractSettlementPolicy[],
): CheckVerdict {
  const controlled = contracts.filter((contract) => contract.bindings.some((binding) => binding.policyId));
  if (controlled.length === 0) return { met: true, fact: '在用合同均不做接受前财务控制，无需配置' };
  const receivable = fieldsOf(rows, 'settlement-account').filter((fields) => fields.direction === 'RECEIVABLE');
  const adopted = valuesOf(rows, 'pre-acceptance-estimate-adoption', 'account_id');
  const labels = unique(controlled.map((contract) => `${contract.objectId}/${contract.version}`));
  const missing = labels.flatMap((label) => {
    const bound = policies.filter((policy) => policy.contractLabel === label);
    if (bound.length === 0) return [`${label}（尚无所属的结算政策）`];
    return unique(bound.map((policy) => policy.objectId)).flatMap((policyId) => {
      const versions = bound.filter((policy) => policy.objectId === policyId);
      const accounts = unique(
        receivable
          .filter((fields) =>
            versions.some(
              (policy) =>
                fields.settlement_policy_id === policy.objectId &&
                fields.legal_entity_id === policy.legalEntity &&
                fields.counterparty_id === policy.counterparty &&
                fields.currency === policy.currency,
            ),
          )
          .map((fields) => fields.account_id),
      );
      if (accounts.length === 0) return [`${label}（结算政策 ${policyId} 尚无应收结算账户）`];
      return accounts.filter((account) => !adopted.has(account)).map((account) => `${account}（合同 ${label}）`);
    });
  });
  return missing.length === 0 ? { met: true, fact: `${labels.length} 份做财务控制的合同均已采用` } : { met: false, fact: `缺：${listed(missing)}` };
}

/** 在用合同指名的财务控制策略里，有没有一份用到预付冻结。 */
export function prepaidFreezeRequired(
  contracts: readonly Pick<ControlledContract, 'bindings'>[],
  policies: readonly { objectId: string; content?: { controls: readonly { control: string }[] } }[],
): boolean {
  const bound = new Set(contracts.flatMap((contract) => contract.bindings.map((binding) => binding.policyId)));
  return policies.some((policy) => bound.has(policy.objectId) && (policy.content?.controls ?? []).some((item) => item.control === 'PREPAID_FREEZE'));
}

/**
 * 财务控制用到预付冻结时，至少一笔确认到账已记进客户的余额：预付冻结从入账余额里占，余额那一行随到账映射到客户作用域才有，
 * 一笔都没有时每一票都判余额不足。没有预付冻结的控制就不需要。
 */
export function prepaidBalanceVerdict(prepaidRequired: boolean, scopedReceipts: number): CheckVerdict {
  if (!prepaidRequired) return { met: true, fact: '在用的财务控制不使用预付冻结，无需配置' };
  return scopedReceipts > 0 ? { met: true, fact: `已有 ${scopedReceipts} 笔到账记入客户余额` } : { met: false, fact: '暂无记入客户余额的到账' };
}

/** 每家在用的公司主体都登了账套：没登的那一家，记账凭证编不出来。 */
export function ledgerBookVerdict(
  entities: readonly { legalEntityId: string; partyName?: string; deactivatedAt?: string }[],
  books: readonly { legalEntity: string }[],
): CheckVerdict {
  const booked = new Set(books.map((book) => book.legalEntity));
  const names = new Map(entities.filter((entity) => entity.deactivatedAt === undefined).map((entity) => [entity.legalEntityId, entity.partyName ?? entity.legalEntityId]));
  return everyCovered([...names.keys()].sort(), (id) => (booked.has(id) ? null : (names.get(id) ?? id)), '家公司主体的账套', '暂无在用的公司主体');
}

/** 在用价卡会出的每个计价费用代码都映射到了本公司的费用项目：没映射的码，费用落不到项目上，确认与对账都走不下去。 */
export function feeItemMappingVerdict(rows: readonly SettlementParameterRow[], cards: readonly CardDocument[]): CheckVerdict {
  const mapped = valuesOf(rows, 'fee-item-mapping', 'pricing_charge_code');
  const codes = unique(cards.flatMap((card) => chargeCodesOf(card.document)));
  return everyCovered(codes, (code) => (mapped.has(code) ? null : code), '个在用价卡上的计价费用代码', '暂无在用的价卡');
}

/**
 * 在用的销售价卡映射到的每个费用项目都定了几时算数与归在哪天：缺前一样的费用确认不了，缺后一样的进不了对账期。两样只管客户费用，
 * 只记成本的项目不用定。看的是销售价卡上的计价费用代码经映射落到的那几个项目——映射里还有、在用价卡已不出的项目不挡；还没映射
 * 的码由映射那一项说。
 */
export function feeItemTermsVerdict(rows: readonly SettlementParameterRow[], cards: readonly CardDocument[]): CheckVerdict {
  const confirmed = valuesOf(rows, 'charge-confirmation-condition', 'fee_item');
  const attributed = valuesOf(rows, 'charge-attribution', 'fee_item');
  const codes = new Set(cards.filter(({ direction }) => direction !== 'BUY').flatMap((card) => chargeCodesOf(card.document)));
  if (codes.size === 0) return { met: false, fact: '暂无在用的销售价卡' };
  return everyCovered(
    unique(fieldsOf(rows, 'fee-item-mapping').filter((fields) => codes.has(fields.pricing_charge_code)).map((fields) => fields.fee_item)),
    (item) => {
      const gaps = [confirmed.has(item) ? '' : '几时算数', attributed.has(item) ? '' : '归在哪天'].filter(Boolean);
      return gaps.length === 0 ? null : `${item}（${gaps.join('、')}）`;
    },
    '个在用销售价卡映射到的费用项目',
    '在用销售价卡的计价费用代码尚未映射到费用项目',
  );
}

/** 一张价卡的计价币种：费率表上登的那一种。 */
export function cardCurrencyOf(document: unknown): string | undefined {
  if (!isRecord(document) || !isRecord(document.rateTable)) return undefined;
  const currency = document.rateTable.currency;
  return typeof currency === 'string' && currency !== '' ? currency : undefined;
}

/**
 * 在用价卡不止一种币时，每种外币都登了本位币换算：客户费用与各段成本币种不同时，经营核算要把各笔折成本位币才算得出毛利，缺一种
 * 外币，那几票的经营结果就停在换算未登。只有一种币时不需要。本位币取换算册上登的那一种（一户一种）。
 */
export function operatingConversionVerdict(rows: readonly SettlementParameterRow[], cards: readonly CardDocument[]): CheckVerdict {
  const currencies = unique(cards.map((card) => cardCurrencyOf(card.document)));
  if (currencies.length <= 1) {
    return { met: true, fact: currencies.length === 0 ? '暂无在用的价卡，无需配置' : `在用价卡只有一种币种（${currencies[0]}），无需配置` };
  }
  const conversions = fieldsOf(rows, 'operating-conversion');
  const reporting = unique(conversions.map((fields) => fields.reporting_currency));
  if (reporting.length === 0) return { met: false, fact: `缺：本位币换算（在用价卡有 ${currencies.join('、')}）` };
  const converted = new Set(conversions.map((fields) => fields.from_currency));
  return everyCovered(
    currencies.filter((currency) => !reporting.includes(currency)),
    (currency) => (converted.has(currency) ? null : `${currency}（折 ${reporting.join('、')}）`),
    '种外币',
    '在用价卡的币种均为本位币',
  );
}

const settlementMomentWords: Record<string, string> = { CONFIRM: '确认费用', CUT_OFF: '截单出账' };

/** 结算时点「确认费用」与「截单出账」都登了：两步各要放行一次，缺哪一步就停在哪一步。 */
export function settlementMomentVerdict(rows: readonly SettlementParameterRow[]): CheckVerdict {
  const registered = valuesOf(rows, 'settlement-moment', 'moment');
  const missing = Object.keys(settlementMomentWords).filter((moment) => !registered.has(moment));
  return missing.length === 0 ? { met: true, fact: '两个时点均已登记' } : { met: false, fact: `缺：${missing.map((moment) => settlementMomentWords[moment]).join('、')}` };
}

/** 每个应收结算账户都登了对账安排与对账周期：两样缺一，这个账户出不了对账单。 */
export function statementVerdict(rows: readonly SettlementParameterRow[]): CheckVerdict {
  const arranged = valuesOf(rows, 'statement-arrangement', 'account_id');
  const cycled = valuesOf(rows, 'statement-cycle', 'account_id');
  return everyCovered(
    receivableAccounts(rows),
    (account) => {
      const gaps = [arranged.has(account) ? '' : '对账安排', cycled.has(account) ? '' : '对账周期'].filter(Boolean);
      return gaps.length === 0 ? null : `${account}（${gaps.join('、')}）`;
    },
    '个应收结算账户',
    '暂无应收结算账户',
  );
}

/** 一份在用的供应商协议：哪家供应商、与本公司哪个主体签的。正文没登时两格缺席，这一份不算。 */
export interface SupplierPair {
  supplier?: string;
  legalEntity?: string;
}

/**
 * 每家有协议的供应商（按与之签约的本公司主体分）都登了应付账户、审核授权与升级上限：缺应付账户成本落不到账上，缺审核授权
 * 账单审不了，缺上限每一行都判不出要不要升级。这里只看登没登；超过上限以后谁再批没登不算缺，那几行停着时供应商账单上会说。
 */
export function supplierPayableVerdict(rows: readonly SettlementParameterRow[], agreements: readonly SupplierPair[]): CheckVerdict {
  const pairKey = (fields: Record<string, string>) => `${fields.supplier_id}|${fields.legal_entity_id}`;
  const payable = new Set(fieldsOf(rows, 'supplier-payable-account').map(pairKey));
  const authority = new Set(fieldsOf(rows, 'supplier-audit-authority').map(pairKey));
  const ceiling = new Set(fieldsOf(rows, 'audit-escalation-ceiling').map(pairKey));
  const pairs = unique(agreements.filter((agreement) => agreement.supplier && agreement.legalEntity).map((agreement) => `${agreement.supplier}|${agreement.legalEntity}`));
  return everyCovered(
    pairs,
    (pair) => {
      const gaps = [payable.has(pair) ? '' : '应付账户', authority.has(pair) ? '' : '审核授权', ceiling.has(pair) ? '' : '升级上限'].filter(Boolean);
      const [supplier, legalEntity] = pair.split('|');
      return gaps.length === 0 ? null : `${supplier} / ${legalEntity}（${gaps.join('、')}）`;
    },
    '家有协议的供应商',
    '暂无在用的供应商协议',
  );
}

/** 协议里写了要收费的每种情形都登了供应商成本触发：缺一种，那种事发生时预期成本停着不形成。没有一份协议写收费时照有没有登过答。 */
export function supplierCostTriggerVerdict(
  rows: readonly SettlementParameterRow[],
  agreements: readonly { chargeConditions?: readonly ChargeConditionPayload[] }[],
): CheckVerdict {
  const charged = unique(agreements.flatMap((agreement) => (agreement.chargeConditions ?? []).filter((condition) => condition.charged).map((condition) => condition.reason)));
  if (charged.length === 0) return registeredRowsVerdict(rows, 'buy-evaluation-trigger');
  const registered = new Set(fieldsOf(rows, 'buy-evaluation-trigger').map((fields) => fields.occurrence_reason));
  return everyCovered(charged, (reason) => (registered.has(reason) ? null : (chargeReasonLabels[reason] ?? reason)), '种协议里要收费的情形', '');
}

/** 某本册至少登了一行：经营口径这类整租户一份的参数。 */
export function registeredRowsVerdict(rows: readonly SettlementParameterRow[], register: string): CheckVerdict {
  const count = fieldsOf(rows, register).length;
  return count > 0 ? { met: true, fact: `已登记 ${count} 项` } : { met: false, fact: '尚未登记' };
}

// —— 第 5、6 步：产品与渠道。

// 「在用」的判法与各页共用一份。
export { versionInUse, type VersionInUseFacts } from '../party/version-in-use';

/** 在用的至少一版。 */
export function inUseCountVerdict(rows: readonly unknown[], unit: string): CheckVerdict {
  return rows.length > 0 ? { met: true, fact: `在用的 ${rows.length} ${unit}` } : { met: false, fact: '暂无在用的' };
}

export interface ProductVersion {
  objectId: string;
  version: string;
  form?: string;
  effectiveStartsAt?: string;
  deliveryConditions?: unknown;
}

const productRefOf = (product: Pick<ProductVersion, 'objectId' | 'version'>) => `${product.objectId}@${product.version}`;

const formAbsent = (form: string | undefined) => form === undefined || form.trim() === '';

/**
 * 每个在用的服务产品版本都登了服务形态：发新版本不会带上上一版的形态，没登的版本既不能按网络服务、也不能按面单渠道被选中，
 * 旧版一收尾这个产品就卖不出去。
 */
export function productFormVerdict(products: readonly ProductVersion[]): CheckVerdict {
  const missing = new Set(products.filter((product) => formAbsent(product.form)).map(productRefOf));
  return everyCovered(unique(products.map(productRefOf)), (ref) => (missing.has(ref) ? ref : null), '个在用的服务产品版本', '暂无在用的服务产品');
}

export interface ProductVersionWindow extends ProductVersion {
  scope?: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
  /** 截止过的版本，读面交回更正后的终点。 */
  selectionEndsAt?: string;
  retiredAt?: string;
}

/**
 * 没有同一服务产品两版同时在用：发了新版不收尾旧版，两版区间重叠的那一段解析答「适用冲突」。传进来的是 versionInUse 筛过的
 * 在用版本；还没生效的也在里面，所以仍按各版的选用区间（截止、退役都算进终点）判此刻与以后的重叠。列出重叠的每一对。
 */
export function productOverlapVerdict(products: readonly ProductVersionWindow[], now: Date): CheckVerdict {
  const at = now.getTime();
  const windowOf = (product: ProductVersionWindow): [number, number] => {
    const start = Date.parse(product.effectiveStartsAt);
    const ends = [product.selectionEndsAt ?? product.effectiveEndsAt, product.retiredAt]
      .filter((value): value is string => value !== undefined)
      .map((value) => Date.parse(value))
      .filter((value) => !Number.isNaN(value));
    return [Math.max(start, at), ends.length === 0 ? Number.POSITIVE_INFINITY : Math.min(...ends)];
  };
  const pairs: string[] = [];
  const sorted = [...products].sort((a, b) => productRefOf(a).localeCompare(productRefOf(b), 'en', { numeric: true }));
  sorted.forEach((left, index) => {
    for (const right of sorted.slice(index + 1)) {
      if (left.objectId !== right.objectId || (left.scope ?? '') !== (right.scope ?? '') || left.version === right.version) continue;
      const [leftStart, leftEnd] = windowOf(left);
      const [rightStart, rightEnd] = windowOf(right);
      if (Math.max(leftStart, rightStart) < Math.min(leftEnd, rightEnd)) pairs.push(`${left.objectId}@${left.version} 与 ${right.version}`);
    }
  });
  if (products.length === 0) return { met: false, fact: '暂无在用的服务产品' };
  return pairs.length === 0 ? { met: true, fact: '各服务产品当前及以后均只有一个版本在用' } : { met: false, fact: `重叠：${listed(pairs)}` };
}

/**
 * 每个在用的网络服务产品版本都声明了交付条件：没声明的版本，派送任务与签收判不出该怎么交、交给谁。只数登了网络服务形态的
 * 版本：面单渠道服务不由我方派送；没登形态的版本由 productFormVerdict 点名，在这里算成网络服务会把那一项藏起来。
 */
export function deliveryConditionVerdict(products: readonly ProductVersion[]): CheckVerdict {
  const network = products.filter((product) => product.form === 'NETWORK_SERVICE');
  const refOf = (product: ProductVersion) => `${product.objectId}@${product.version}`;
  const declared = new Set(network.filter((product) => product.deliveryConditions !== undefined).map(refOf));
  return everyCovered(unique(network.map(refOf)), (ref) => (declared.has(ref) ? null : ref), '个在用的网络服务产品版本', '暂无在用的网络服务产品');
}

export interface ChannelMapping {
  productObjectId: string;
  productVersionLabel: string;
  channels: readonly string[];
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
}

/** 此刻生效的产品渠道设置里列到的渠道产品。空数组的设置是登记者明说「这个产品还没有渠道」，不贡献渠道。 */
export function mappedChannels(mappings: readonly ChannelMapping[], now: Date): string[] {
  return unique(mappings.filter((mapping) => inForce(mapping.effectiveStartsAt, mapping.effectiveEndsAt, now)).flatMap((mapping) => [...mapping.channels]));
}

/** 每个要靠渠道出面单的在用产品版本都有产品渠道设置：设置钉在版本上，发了新版没设的，旧版一收尾面单就出不来。 */
export function productChannelVerdict(products: readonly ProductVersion[], mappings: readonly ChannelMapping[], now: Date): CheckVerdict {
  const needing = unique(versionsNeedingChannels(products, mappings, now).map(productRefOf));
  if (needing.length === 0) return { met: true, fact: '没有要靠渠道出面单的服务产品，无需配置' };
  const uncovered = new Set(versionsWithoutChannels(products, mappings, now).map(productRefOf));
  return everyCovered(needing, (ref) => (uncovered.has(ref) ? ref : null), '个要出面单的服务产品版本', '没有要靠渠道出面单的服务产品');
}

export interface AccountUse {
  channel: string;
  status: string;
  effectiveStartsAt: string;
  effectiveEndsAt?: string;
}

/** 产品渠道设置里的每个渠道都有此刻生效的账号使用授权：出面单要用某个账号，没有授权的渠道参不了择优。 */
export function accountUseVerdict(mappings: readonly ChannelMapping[], uses: readonly AccountUse[], now: Date): CheckVerdict {
  const channels = mappedChannels(mappings, now);
  if (channels.length === 0) return { met: true, fact: '产品渠道设置中暂无渠道，无需配置' };
  const granted = new Set(uses.filter((use) => use.status === 'PUBLISHED' && inForce(use.effectiveStartsAt, use.effectiveEndsAt, now)).map((use) => use.channel));
  return everyCovered(channels, (channel) => (granted.has(channel) ? null : channel), '个渠道', '产品渠道设置中暂无渠道');
}

/** 产品渠道设置里的每个渠道都在某份择优取数里是一个候选：取数说明凭哪条授权、哪份协议、哪张采购价卡比价，没有就比不了。 */
export function sourcingVerdict(
  mappings: readonly ChannelMapping[],
  sourcings: readonly { candidates: readonly { candidate: string }[] }[],
  now: Date,
): CheckVerdict {
  const channels = mappedChannels(mappings, now);
  if (channels.length === 0) return { met: true, fact: '产品渠道设置中暂无渠道，无需配置' };
  const sourced = new Set(sourcings.flatMap((row) => row.candidates.map((candidate) => candidate.candidate)));
  return everyCovered(channels, (channel) => (sourced.has(channel) ? null : channel), '个渠道', '产品渠道设置中暂无渠道');
}

// —— 第 9 步：分诊。

/** 至少一版分诊规则此刻生效且有条目：没有时异常信号进不了分诊，全停在待分诊。 */
export function triageRuleVerdict(
  rules: readonly { effectiveFrom: string; effectiveTo?: string; entries: readonly unknown[] }[],
  now: Date,
): CheckVerdict {
  const live = rules.filter((rule) => rule.entries.length > 0 && inForce(rule.effectiveFrom, rule.effectiveTo, now));
  if (live.length > 0) return { met: true, fact: `当前生效 ${live.length} 版` };
  return { met: false, fact: rules.length > 0 ? `已登记 ${rules.length} 版，当前均未生效` : '尚未登记' };
}

/** 状态归类必须收的一类动态：哪个环节报的哪种事实，label 是给人看的说法。 */
export interface RequiredMilestoneFact {
  source: string;
  factKind: string;
  label: string;
}

/**
 * 此刻生效的那一版状态归类把产品会报上来的主要动态都归了类：没归的那一类动态在客户与客服眼里一直是「未归类」，物流状态停在上
 * 一步。生效版取区间覆盖此刻、起用最晚的一版——新版一起用旧版就让位，不拿几版拼起来算。
 */
export function milestoneCoverageVerdict(
  mappings: readonly { version: string; effectiveFrom: string; effectiveTo?: string; entries: readonly { source: string; factKind: string }[] }[],
  required: readonly RequiredMilestoneFact[],
  now: Date,
): CheckVerdict {
  const live = mappings
    .filter((mapping) => inForce(mapping.effectiveFrom, mapping.effectiveTo, now))
    .sort((left, right) => Date.parse(right.effectiveFrom) - Date.parse(left.effectiveFrom))[0];
  if (live === undefined) return { met: false, fact: mappings.length > 0 ? `已登记 ${mappings.length} 版，当前均未生效` : '尚未登记' };
  const mapped = new Set(live.entries.map((entry) => `${entry.source}\u0000${entry.factKind}`));
  const missing = required.filter((fact) => !mapped.has(`${fact.source}\u0000${fact.factKind}`)).map((fact) => fact.label);
  return missing.length === 0
    ? { met: true, fact: `生效版 ${live.version} 已归 ${required.length} 类主要动态` }
    : { met: false, fact: `生效版 ${live.version} 缺：${listed(missing)}` };
}

/**
 * 有生效合同的每个客户账户都在此刻生效的那一版对客披露规则里：不在里面的账户，客户查轨迹时物流状态、预计送达与最终结果一维都
 * 不显示。生效版的取法同状态归类。
 */
export function disclosureCoverageVerdict(
  policies: readonly { version: string; effectiveFrom: string; effectiveTo?: string; entries: readonly { customer: string }[] }[],
  accounts: readonly string[],
  now: Date,
): CheckVerdict {
  const live = policies
    .filter((policy) => inForce(policy.effectiveFrom, policy.effectiveTo, now))
    .sort((left, right) => Date.parse(right.effectiveFrom) - Date.parse(left.effectiveFrom))[0];
  if (live === undefined) return { met: false, fact: policies.length > 0 ? `已登记 ${policies.length} 版，当前均未生效` : '尚未登记' };
  const covered = new Set(live.entries.map((entry) => entry.customer));
  return everyCovered(unique(accounts), (account) => (covered.has(account) ? null : account), '个有生效合同的客户账户', '暂无有生效合同的客户账户');
}

/**
 * 每份生效的客户合同都设定了可索赔范围，且至少保一种索赔：资格审核里「合同保不保」只看这份登记、没有人工裁定，没设的合同下
 * 每一项索赔都过不了。
 */
export function claimScopeVerdict(
  eligibilities: readonly { contract: string; customer?: string; coveredKinds: readonly string[] }[],
  contracts: readonly { objectId: string; customerAccountId?: string }[],
): CheckVerdict {
  const accountOf = new Map(contracts.map((contract) => [contract.objectId, contract.customerAccountId]));
  // 审核按合同连同客户账户去找，合同改挂到另一户以后，原来登的那份就对不上了。
  const theirs = (row: { contract: string; customer?: string }) => !row.customer || !accountOf.get(row.contract) || row.customer === accountOf.get(row.contract);
  const scoped = new Set(eligibilities.filter((row) => row.coveredKinds.length > 0 && theirs(row)).map((row) => row.contract));
  return everyCovered(unique([...accountOf.keys()]), (contract) => (scoped.has(contract) ? null : contract), '份生效的客户合同', '暂无生效的客户合同');
}

/**
 * 每一种运营决定此刻都办得成：有人持有生效的授予，且试点治理已放行这种决定。缺任何一样，办到那一步就停住——有授予而没放行的，
 * 写口照样答不在准入范围。授予在区间之外或已撤销都不算。两样缺的分开说，因为补的地方不同。
 */
export function decisionHoldersVerdict(
  operators: readonly {
    grants: readonly {
      capabilityFace: string;
      decisionKind?: string;
      effectiveStartsAt: string;
      effectiveEndsAt?: string;
      revocation?: { revokedAt: string };
    }[];
  }[],
  admitted: ReadonlySet<string>,
  kinds: readonly string[],
  kindLabel: (kind: string) => string,
  now: Date,
): CheckVerdict {
  const held = (kind: string) =>
    operators.some((operator) =>
      operator.grants.some(
        (grant) =>
          grant.capabilityFace === 'OPERATION_DECISION' &&
          grant.decisionKind === kind &&
          inForce(grant.effectiveStartsAt, grant.effectiveEndsAt, now) &&
          !(grant.revocation !== undefined && instant(grant.revocation.revokedAt) <= now.getTime()),
      ),
    );
  return everyCovered(
    kinds,
    (kind) => {
      const reasons = [...(held(kind) ? [] : ['没人持有授予']), ...(admitted.has(kind) ? [] : ['试点治理未放行'])];
      return reasons.length === 0 ? null : `${kindLabel(kind)}（${reasons.join('、')}）`;
    },
    '步',
    '没有要核的决定',
  );
}

/**
 * 合同保的每种索赔，结算都找得到怎么赔：认定责任之后赔多少按客户服务规则算，找不到的那一类只能每单照合同手填金额、写依据。写「不赔货值」
 * 也算写了——要的是明确，不是一定要赔。一行不点名索赔类型的赔付规则管全部类型。
 *
 * 照结算取条款的次序判：挂在合同上的那一版先答，它没写的落到产品层的规则。合同不指名服务产品、哪个产品都可能下单，所以合同自己没写的
 * 类型，每一版在用的产品层规则都要写；合同层的那一版只对它自己那份合同的类型负责。逐版核：新版发布不收尾旧版，两版都在用时受理照样
 * 选得中旧版，旧版缺的照缺报，去按后继截止它。一版规则都没有的合同单独报。
 */
export function compensationTermsVerdict(
  rules: readonly {
    objectId: string;
    version: string;
    content?: { customerContract?: string; claimCompensations: readonly { claimKind?: string }[] };
  }[],
  contractKinds: ReadonlyMap<string, readonly string[]>,
  kindLabel: (kind: string) => string,
): CheckVerdict {
  const covers = (rule: (typeof rules)[number], kind: string) =>
    (rule.content?.claimCompensations ?? []).some((row) => row.claimKind === undefined || row.claimKind === '' || row.claimKind === kind);
  const named = (kinds: readonly string[]) => kinds.map(kindLabel).join('、');
  const contracts = [...contractKinds.keys()].filter((contract) => unique(contractKinds.get(contract) ?? []).length > 0).sort();
  if (contracts.length === 0) return { met: false, fact: '生效合同还没有设定可索赔的类型' };
  const productLevel = rules.filter((rule) => !rule.content?.customerContract);
  const fallback = new Set<string>();
  const orphaned: string[] = [];
  for (const contract of contracts) {
    const own = rules.filter((rule) => rule.content?.customerContract === contract);
    const left = unique(contractKinds.get(contract) ?? []).filter((kind) => !own.some((rule) => covers(rule, kind)));
    if (left.length === 0) continue;
    left.forEach((kind) => fallback.add(kind));
    if (productLevel.length === 0) orphaned.push(`${contract}（${named(left)}，没有在用的客户服务规则）`);
  }
  const needed = [...fallback].sort();
  const gaps = productLevel
    .map((rule) => ({ name: `${rule.objectId} ${rule.version}`, missing: needed.filter((kind) => !covers(rule, kind)) }))
    .filter((row) => row.missing.length > 0)
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
    .map((row) => `${row.name}（${named(row.missing)}）`);
  const missing = [...orphaned, ...gaps];
  return missing.length === 0
    ? { met: true, fact: `${contracts.length} 份合同保的索赔都写了怎么赔` }
    : { met: false, fact: `缺：${listed(missing)}` };
}

// —— 第 12 步：清关试跑。

/**
 * 要立清关单的每个（辖区，方向）都至少有一票已录入海关放行结果。放行结果的范围是报关批次（或整张清关单），经清关单对回辖区与方向。
 * 只试过出口的租户，进口那一侧的立单、申报、海关结果与放行检查一次都没走过，上线第一票进口才第一次碰到。
 */
export function clearanceTrialVerdict(
  rules: readonly { jurisdiction: string; direction: string; required: boolean }[],
  cases: readonly { case: string; jurisdiction: string; direction: string; units: readonly { unit: string }[] }[],
  releases: readonly { scope?: string; release?: { kind: string } }[],
): CheckVerdict {
  const sideOf = (jurisdiction: string, direction: string) => `${jurisdiction}\u0000${direction}`;
  const sides = new Map<string, string>();
  for (const rule of rules) {
    if (rule.required) sides.set(sideOf(rule.jurisdiction, rule.direction), `${rule.jurisdiction} ${rule.direction === 'EXPORT' ? '出口' : '进口'}`);
  }
  if (sides.size === 0) return { met: true, fact: '没有要立清关单的规则，不涉及' };
  const sideOfScope = new Map<string, string>();
  for (const record of cases) {
    const side = sideOf(record.jurisdiction, record.direction);
    sideOfScope.set(record.case, side);
    for (const unit of record.units) sideOfScope.set(unit.unit, side);
  }
  const released = new Set(
    releases.flatMap((result) => {
      const side = result.release && result.scope !== undefined ? sideOfScope.get(result.scope) : undefined;
      return side === undefined ? [] : [side];
    }),
  );
  return everyCovered(
    [...sides.keys()].sort(),
    (side) => (released.has(side) ? null : (sides.get(side) as string)),
    '个要立清关单的辖区与方向',
    '没有要立清关单的规则',
  );
}

// —— 第 11 步：签收包裹走过的运输段。

/**
 * 签收的包裹走过的运输段都采用了运输委托或声明了本公司自营：两样都没有的段成本无从形成，经营核算里这件包裹的毛利只能答成本未齐。只看包裹自己参与
 * 的段；包裹装在集装单元里时参与记在单元上，这里对不到，以经营核算页上点名的段为准。
 */
export function deliveredSegmentAdoptionVerdict(
  unadopted: readonly string[],
  participations: readonly { segment: string; object: string }[],
  delivered: ReadonlySet<string>,
): CheckVerdict {
  const pending = new Set(unadopted);
  const missing = unique(participations.filter((row) => pending.has(row.segment) && delivered.has(row.object)).map((row) => row.segment));
  if (missing.length > 0)
    return { met: false, fact: `缺：${listed(missing)}` };
  return { met: true, fact: pending.size === 0 ? '各运输段均已采用运输委托或声明本公司自营' : '已签收包裹经过的运输段均已采用委托或声明自营' };
}

// —— 看得见与看不见。

/**
 * 判据读到「还没有」时，这个会话能不能据此说没有：自查口被挡（没有查阅面），或客户可见范围不是全部，那「还没有」可能只是看不见
 * ——管理员常常只持操作者接入管理、没授客户可见范围，读口照答成功、行却全被收窄掉。只在明确知道时答 true；没答出当不知道。
 */
export function absenceUnprovable(held: HeldGrants | undefined): boolean {
  if (held === undefined) return false;
  if (held.readProbeRefused) return true;
  return held.customerVisibility !== undefined && !held.customerVisibility.all;
}
