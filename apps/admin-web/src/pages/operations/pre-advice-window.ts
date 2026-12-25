// 客户报的送货预报，提前多久、过后多久到的还算数。公司没定以前，照预报认不出客户自己编的号。纯逻辑，不带 React。

import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { good, read, type Reading, type ShipmentJob } from '../shipment-request/shipment-draft';

export interface PreAdviceWindow {
  leadMinutes: number;
  graceMinutes: number;
  effectiveFrom: string;
  effectiveUntil?: string;
  basis: string;
  registeredAt: string;
  closure?: { closedAt: string; basis: string; registeredAt: string };
}
/** 本公司定过的，起算晚的在前。 */
export const listPreAdviceWindows = (): Promise<ApiResult<{ outcome: string; windows: PreAdviceWindow[] }>> => exchangeMasterData('/node-operations-pre-advice-windows');

export const endOf = ({ closure, effectiveUntil }: PreAdviceWindow): string | undefined => closure?.closedAt ?? effectiveUntil;
/** 此刻照哪一条。 */
export const windowAt = (windows: readonly PreAdviceWindow[], now: number): PreAdviceWindow | undefined =>
  windows.find((window) => Date.parse(window.effectiveFrom) <= now && (!endOf(window) || Date.parse(endOf(window)!) > now));

const spell = (minutes: number): string => {
  const [days, hours, rest] = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60), minutes % 60];
  return [days ? `${days} 天` : '', hours ? `${hours} 小时` : '', rest ? `${rest} 分钟` : ''].filter(Boolean).join(' ');
};
export const windowText = ({ leadMinutes, graceMinutes }: Pick<PreAdviceWindow, 'leadMinutes' | 'graceMinutes'>): string =>
  [leadMinutes ? `早到 ${spell(leadMinutes)}以内` : '不能早到', graceMinutes ? `晚到 ${spell(graceMinutes)}以内` : '不能晚到'].join('、');

export interface WindowDraft {
  /** 按小时填，可以带小数。 */
  lead: string;
  grace: string;
  /** 从什么时候起算；空着就按按下去那一刻。 */
  from: string;
  basis: string;
}
const minutesOf = (hours: string): number | null => {
  const minutes = /^\d{1,4}(\.\d{1,2})?$/.test(hours.trim()) ? Number(hours) * 60 : Number.NaN;
  return Number.isInteger(Math.round(minutes * 100) / 100) ? Math.round(minutes) : null;
};
/**
 * 新定的这一条放在哪：起算那一刻还开着的那一条要先收口；后面已经定过别的，就只管到那一条起算。`clash` 是放不下，管到什么时候。
 * 头一次定的人多半从现在起算，回头才发现等着认的货收得更早：往前补一段要补得上。
 */
export function placeOf(windows: readonly PreAdviceWindow[], start: string): { closing?: PreAdviceWindow; until?: string; clash?: string } {
  const at = Date.parse(start);
  const covering = windowAt(windows, at);
  if (covering && (endOf(covering) || Date.parse(covering.effectiveFrom) === at)) return { clash: endOf(covering) ?? covering.effectiveFrom };
  const until = windows.map(({ effectiveFrom }) => effectiveFrom).filter((from) => Date.parse(from) > at).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  return { ...(covering ? { closing: covering } : {}), ...(until ? { until } : {}) };
}
export function windowIssues({ lead, grace, from, basis }: WindowDraft, windows: readonly PreAdviceWindow[], now: number): { lead?: string; grace?: string; from?: string; basis?: string } {
  const at = from ? Date.parse(from) : now;
  const clash = Number.isNaN(at) ? undefined : placeOf(windows, new Date(at).toISOString()).clash;
  return {
    ...(minutesOf(lead) === null ? { lead: '填几个小时；不许早到就填 0' } : {}),
    ...(minutesOf(grace) === null ? { grace: '填几个小时；不许晚到就填 0' } : {}),
    ...(Number.isNaN(at) ? { from: '时间没填全' } : clash ? { from: `那时候已经定过了，要晚于 ${formatInstant(clash)}` } : {}),
    ...(basis.trim() ? {} : { basis: '写一句凭什么定的' }),
  };
}

interface WindowAnswer {
  outcome: string;
  window: PreAdviceWindow;
}
const again = '这次没记上，系统暂时查不到要用的资料。再按一次。';
const problems = { OUTSIDE_ADMISSION_SCOPE: '公司还没放开这一步，没有定上。请管上线的同事放开。', MALFORMED_REQUEST: '有格子没填对，没有定上。核对一遍再来。', NO_ANSWER_FORMED: again };
const changed: Reading = { done: false, over: true, text: '刚才有人也定过，和你填的对不上。关掉重新打开，照新的来。' };

/** 那一刻还开着的那一条先收口，再登新的：两条不能压在一起。断了再按，收过的那一条原样回来，接着登新的。 */
export function windowJob({ lead, grace, from, basis }: WindowDraft, windows: readonly PreAdviceWindow[]): ShipmentJob {
  const terms = { leadMinutes: minutesOf(lead) ?? 0, graceMinutes: minutesOf(grace) ?? 0, basis: basis.trim() };
  return {
    key: 'pre-advice-window',
    name: '预报多早多晚算数',
    content: { ...terms, from },
    run: async (pressed) => {
      const start = from || pressed;
      const { closing: open, until } = placeOf(windows, start);
      if (open) {
        const closing = read(
          await postMasterData<WindowAnswer>('/node-operations-pre-advice-window-closures', { windowEffectiveFrom: open.effectiveFrom, closedAt: start, basis: terms.basis }),
          { PRE_ADVICE_WINDOW_CLOSED: good(''), EXISTING_PRE_ADVICE_WINDOW_CLOSURE: (body: WindowAnswer) => (sameInstant(body.window.closure?.closedAt, start) ? good('') : changed) },
          problems,
        );
        if (!closing.done) return closing;
      }
      return read(
        await postMasterData<WindowAnswer>('/node-operations-pre-advice-window-registrations', { ...terms, effectiveFrom: start, ...(until ? { effectiveUntil: until } : {}) }),
        { PRE_ADVICE_WINDOW_REGISTERED: good(settled), EXISTING_PRE_ADVICE_WINDOW: good(settled), PRE_ADVICE_WINDOW_OVERLAPS: changed },
        problems,
      );
    },
  };
}
const settled = '已经收了、还没认出来的货，要逐件再核对一次。';
const sameInstant = (a: string | undefined, b: string): boolean => !!a && Date.parse(a) === Date.parse(b);
