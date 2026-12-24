// 把一张表单拆出的几条按先后登进清关各册。服务端认得出一模一样的重交，所以断了再按一次就是照原样重来：登过的答「已在册」。
// 分版本的几册新版一登旧版就截止，不会说「你看的是旧的」，所以登之前先看册上最近一版还是不是打开表单时那一版。
import type { ApiResult } from '../catalogue-api';
import { currentDisplayTimeZone, formatInstant } from '../moment';
import { listComplianceRules, listJurisdictionCoverages, listPortsPaths, registerCustomsConfiguration, registryConditions } from './api';
import type { CustomsStep } from './customs-draft';
import { everyPage } from './every-page';

export interface CustomsRunTools {
  /** 这个东西登过的各版起点。 */
  starts: (step: CustomsStep) => Promise<ApiResult<string[]>>;
  register: typeof registerCustomsConfiguration;
}
const map = <Row>(answer: ApiResult<Row[]>, startOf: (row: Row) => string | null): ApiResult<string[]> => (answer.kind === 'outcome' ? { ...answer, body: answer.body.flatMap((row) => startOf(row) ?? []) } : answer);

async function starts(step: CustomsStep): Promise<ApiResult<string[]>> {
  const subject = step.versioned?.subject ?? '';
  switch (step.kind) {
    case 'candidate-port':
      return map(await everyPage((after) => listPortsPaths(registryConditions('candidate-port', { q: subject, pageSize: 200 }), after), (body) => body.ports), (row) => (row.port === subject ? row.appliesFrom : null));
    case 'declaration-path':
      return map(await everyPage((after) => listPortsPaths(registryConditions('declaration-path', { q: subject, pageSize: 200 }), after), (body) => body.paths), (row) => (row.path === subject ? row.appliesFrom : null));
    case 'node-zone':
      return map(await everyPage((after) => listPortsPaths(registryConditions('node-zone', { q: subject, pageSize: 200 }), after), (body) => body.zones), (row) => (row.node === subject ? row.appliesFrom : null));
    case 'interpretation-rule':
      return map(await everyPage((after) => listComplianceRules(registryConditions('interpretation', { pageSize: 200 }), after), (body) => body.rules), (row) => (`${row.layer} ${row.jurisdiction}` === subject ? row.appliesFrom : null));
    case 'jurisdiction-coverage': {
      const answer = await listJurisdictionCoverages();
      return answer.kind === 'outcome' ? { ...answer, body: answer.body.coverages.filter((row) => row.jurisdiction === subject).map((row) => row.appliesFrom) } : answer;
    }
    default:
      return { kind: 'outcome', status: 200, body: [] };
  }
}
const live: CustomsRunTools = { starts, register: registerCustomsConfiguration };

function trouble(answer: ApiResult<unknown>, what: string): string {
  switch (answer.kind) {
    case 'transport':
    case 'noAnswer':
      return `登${what}${/\w$/.test(what) ? ' ' : ''}时没有等到答复。再按一次接着登，登过的不会重复。`;
    case 'loginRequired':
      return '登录过期了，重新登录后再试。';
    case 'notGranted':
      return '你没有登记权限，请管理员授予。';
    default:
      return `${what}没有登上，刷新以后再试。`;
  }
}

/**
 * 这张表单交过的：哪一条、什么内容、要的是哪个起用时间、实际按哪个起点交的、登上了没有。没等到答复的照原来的起点重交，服务端认得出。
 * `own` 是交过的各个起点：册上比打开时新的那几版，除了自己这几个，都是别人登的。`told` 是已经告诉过人「那一版登上了、撤不回来」。
 */
export type LandedCustoms = Map<string, { payload: string; asked: string; at: string; done: boolean; own: readonly number[]; told?: true }>;
export const stepKey = (step: CustomsStep) => `${step.kind} ${step.versioned?.subject ?? JSON.stringify([step.payload.scopeRef, step.payload.action, step.payload.boundaryRef, step.payload.jurisdictionRef, step.payload.direction, step.payload.procedureRef])}`;
/** 按下的那一刻，和人自己定的起用时间（没定就是马上）。 */
export interface When {
  pressed: string;
  chosen?: string;
}
const askedFor = (step: CustomsStep, when: When) => (step.versioned ? (step.versioned.at ?? when.chosen ?? '') : '');
const moment = (at: string) => formatInstant(at, { timeZone: currentDisplayTimeZone(), precision: 'minute' });
const timesIn = (starts: readonly string[]) => starts.map((time) => Date.parse(time));

/**
 * 内容没变、只把起用时间改了的那几条：上一次其实登上了的，时间就改不了，得先告诉人，不能悄悄当成照新时间登好了。没登上的照新时间交。
 */
async function settledAlready(steps: readonly CustomsStep[], when: When, landed: LandedCustoms, tools: CustomsRunTools): Promise<string> {
  const held: { what: string; at: string }[] = [];
  for (const step of steps) {
    const before = landed.get(stepKey(step));
    const asked = askedFor(step, when);
    if (!before || !step.versioned || before.payload !== JSON.stringify(step.payload) || before.asked === asked) continue;
    if (!before.done) {
      const answer = await tools.starts(step);
      if (answer.kind !== 'outcome') return trouble(answer, step.what);
      if (!timesIn(answer.body).includes(Date.parse(before.at))) continue;
    }
    landed.set(stepKey(step), { ...before, asked, done: true });
    held.push({ what: step.what, at: before.at });
  }
  if (!held.length) return '';
  return `${[...new Set(held.map((one) => one.what))].join('、')}刚才那一次已经登上了，${moment(held[0].at)} 起用，时间改不了。${held.length < steps.length ? '再按一次，剩下的照新时间登。' : '取消后刷新看看。'}`;
}

/** 全登上答空串；没登上的说停在哪一条、为什么。`going` 答不接着办了，后面的几条就不再登。 */
export async function runCustoms(steps: readonly CustomsStep[], when: When, landed: LandedCustoms, tools: CustomsRunTools = live, going: () => boolean = () => true): Promise<string> {
  const settled = await settledAlready(steps, when, landed, tools);
  if (settled) return settled;
  for (const step of steps) {
    if (!going()) return '停下了';
    const key = stepKey(step);
    const payload = JSON.stringify(step.payload);
    const asked = askedFor(step, when);
    const before = landed.get(key);
    const same = before?.payload === payload && before.asked === asked;
    if (same && before.done) continue;
    let from = same ? before.at : asked || when.pressed;
    if (step.versioned) {
      const held = await tools.starts(step);
      if (held.kind !== 'outcome') return trouble(held, step.what);
      const times = timesIn(held.body);
      const seen = step.versioned.seen ? Date.parse(step.versioned.seen) : -Infinity;
      if (times.some((time) => time > seen && !before?.own.includes(time))) return `${step.what}刚有人改过。取消后重新打开，看过新的再改。`;
      if (before && !same && times.includes(Date.parse(before.at))) {
        // 上一次那一版登上了，撤不回来：改过的内容只能排在它后头另登一版。
        const own = Date.parse(before.at);
        if (step.versioned.at) from = when.pressed;
        const late = Date.parse(from) > own;
        if (!late || (own > Date.parse(when.pressed) && !before.told)) {
          landed.set(key, { ...before, told: true });
          return `${step.what}：刚才填的那一版已经登上了，${moment(before.at)} 起用，撤不回来。${late ? `到 ${moment(from)} 以前先用它；要这样就再按一次。` : '新的要定在它之后。'}`;
        }
      }
    }
    const own = [...(before?.own ?? []), Date.parse(from)];
    landed.set(key, { payload, asked, at: from, done: false, own });
    // 明明白白没收的，不算交过：下一次照当时填的重新来。
    const refused = (why: string) => {
      if (before) landed.set(key, before);
      else landed.delete(key);
      return why;
    };
    const answer = await tools.register(step.kind, step.versioned ? { ...step.payload, appliesFrom: from } : step.kind === 'gate-catalog' ? { ...step.payload, registeredAt: when.pressed } : step.payload);
    if (answer.kind !== 'outcome') return answer.kind === 'transport' || answer.kind === 'noAnswer' ? trouble(answer, step.what) : refused(trouble(answer, step.what));
    switch (answer.body.outcome) {
      case 'REGISTERED':
      case 'EXISTING':
        landed.set(key, { payload, asked, at: from, done: true, own });
        continue;
      case 'CONTENT_CONFLICT':
        if (before && !step.versioned) return refused(`${step.what}刚才已经登上了，登了不能改。取消后刷新看看。`);
        return refused(step.versioned ? `${step.what}在这个时间已经登过别的内容，换一个起用时间再登。` : `${step.what}已经有人定过，和这次填的不一样。登过的不能改，取消后刷新看看。`);
      case 'COUNTRY_NOT_ENABLED':
        return refused(`${step.what}所在的国家还没启用，先到「国家/地区」里启用。`);
      case 'NOT_REGISTERED':
        return refused(`${step.what}没有登上：这一步还没定等不等放行。`);
      default:
        return refused(`${step.what}没有登上，查一下填的内容再试。`);
    }
  }
  return '';
}
