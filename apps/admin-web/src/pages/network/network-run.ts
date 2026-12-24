// 把一张表单拆出的几步按先后登进去。每一步登之前先看册上到了第几版：正是自己这一份的算登过了，断了再按一次就从没登的那一步接着；
// 送出去没等到答复、后来又改了内容的，认得出册上那一版是自己的，接着往下排；别人刚登过新的一版就停下，不拿旧的去盖。
import type { ApiResult } from '../catalogue-api';
import { currentDisplayTimeZone, formatInstant } from '../moment';
import { every } from './read-versions';
import { registerLegPricingZones, registerNetworkCatalogVersion, registrationRefusalReasonLabels, type NetworkVersionRecord } from './api';
import { isOwn, landedKey, sameContent, type Landed, type Plan, type RecordStep } from './network-draft';

export interface RunTools {
  versions: (step: Pick<RecordStep, 'family' | 'subject'>) => Promise<ApiResult<NetworkVersionRecord[]>>;
  register: typeof registerNetworkCatalogVersion;
  zones: typeof registerLegPricingZones;
}
const live: RunTools = { versions: every, register: registerNetworkCatalogVersion, zones: registerLegPricingZones };

/** 没登成的一句话；这几种答复与内容无关，说清是人的事还是网的事。 */
function trouble(answer: ApiResult<unknown>, what: string): string {
  switch (answer.kind) {
    case 'transport':
    case 'noAnswer':
      return `登${what}时没有等到答复。再按一次会先查，登过的不会重复。`;
    case 'loginRequired':
      return '登录过期了，重新登录后再试。';
    case 'notGranted':
      return '你没有登记权限，请管理员授予。';
    default:
      return `${what}没有登上，刷新以后再试。`;
  }
}
const stopped = '停下了';
/** 全登上答空串；没登上的说停在哪一步、为什么。`at` 是这一次起用的时刻，几步同一刻；`going` 答不接着办了，后面的几步就不再登。 */
export async function runPlan(plan: Plan, at: string, landed: Landed, tools: RunTools = live, going: () => boolean = () => true): Promise<string> {
  let line = 0;
  for (const step of plan.records) {
    if (!going()) return stopped;
    const done = await runRecord(step, at, landed, tools);
    if (typeof done === 'string') return done;
    if (step.family === 'line') line = done;
  }
  if (!plan.zones) return '';
  if (!going()) return stopped;
  const { what, line: code, zones } = plan.zones;
  const held = await tools.versions({ family: 'line', subject: { code } });
  if (held.kind !== 'outcome') return trouble(held, what);
  const row = held.body.find((v) => (line ? v.version === line : v.version === Math.max(...held.body.map((x) => x.version))));
  const written = new Map((row?.legPricingZones ?? []).map((z) => [z.segmentIndex, z.zone]));
  const left = zones.filter((z) => written.get(z.index) !== z.zone);
  if (!row || !left.length) return row ? '' : `${what}没有登上，刷新以后再试。`;
  const answer = await tools.zones({ line_code: code, version: row.version, zones: left.map((z) => ({ segment_index: z.index, zone: z.zone, basis: '管理台登记' })) });
  if (answer.kind !== 'outcome') return trouble(answer, what);
  return answer.body.outcome === 'REGISTERED' ? '' : `线路登上了，${what}没登上：${registrationRefusalReasonLabels[answer.body.refusalReason ?? ''] ?? '刷新以后再试'}`;
}

/** 登上了答版本号。 */
async function runRecord(step: RecordStep, at: string, landed: Landed, tools: RunTools): Promise<number | string> {
  const { what, family, subject, content } = step;
  const key = landedKey(step);
  for (let turn = 0; turn < 2; turn += 1) {
    const held = await tools.versions(step);
    if (held.kind !== 'outcome') return trouble(held, what);
    const top = held.body.reduce<NetworkVersionRecord | undefined>((max, v) => (!max || v.version > max.version ? v : max), undefined);
    const mine = !!top && isOwn(landed, step, top);
    const base = mine ? top.version : step.base;
    if (top && (mine || top.version > base) && sameContent(family, top, content)) return top.version;
    if (top && top.version > base) {
      return base ? `${what}刚有人改过。取消后重新打开，看过新的再改。` : `编码 ${subject.code} 已经有人用了，换一个再登。`;
    }
    // 改过再登的排在自己那一版后面：起用时刻也要晚于它，册子才收。
    if (mine && family !== 'availability-adjustment' && top.effectiveFrom && Date.parse(at) <= Date.parse(top.effectiveFrom)) {
      return `${what}刚才已经登上，从 ${formatInstant(top.effectiveFrom, { timeZone: currentDisplayTimeZone(), precision: 'minute' })} 起用。改过的要晚于它：起用时间往后挪一点再登。`;
    }
    const version = base + 1;
    landed.set(key, [...(landed.get(key) ?? []), { version, content }]);
    const answer = await tools.register(family, { ...content, version, ...(family === 'availability-adjustment' ? {} : { effective_from: at }) });
    if (answer.kind !== 'outcome') return trouble(answer, what);
    if (answer.body.outcome === 'REGISTERED') return version;
    // 撞上了同一版：回头看那一版是不是自己这一份。
    if (answer.body.outcome === 'ALREADY_REGISTERED') continue;
    return `${what}没有登上：${registrationRefusalReasonLabels[answer.body.refusalReason ?? ''] ?? '内容不对，改好再试'}`;
  }
  return `${what}刚有人改过。取消后重新打开，看过新的再改。`;
}
