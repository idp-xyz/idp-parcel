import type { GuidedFormDefinition, GuidedSelectOption } from '../../components/guided-form/guided-forms';
import type { RegistrationResponseBody } from '../../components/registration';
import { postMasterData, type ApiResult } from '../catalogue-api';
import { currentDisplayTimeZone, zoneLabel } from '../moment';

/**
 * 承运商轨迹的手工录入与批量导入（dox/decisions.md「产品形态」）：没有对接承运商或轨迹聚合平台时，照承运商给的材料把
 * 轨迹录进来。逐格表单一次录一份材料：来源与所凭原件在表头填一遍，轨迹一行一条；底下留着粘贴 JSON 的原文框，一批里原件各不相同时
 * 用它。还没有 Excel 上传。
 */

export const trackingEntryEndpoint = '/transport-fulfillment-external-tracking-manual-entries';

export const trackingEntryTitle = '录入承运商轨迹';

export const trackingEntryHint =
  '请填 entries（数组，一次 1 到 200 条）。每条填：source（轨迹来源，与时间确认规则、里程碑映射里登记的同一个词）、credential（承运商运单号等外部承运凭证，' +
  '要先在「外部承运凭证」里登记到包裹上）、status（承运商的原始状态词，原样填，不用翻译）、occurredAt（承运商给的发生时间，RFC 3339；承运商没给就不填，' +
  '不要拿录入时间顶替）、original（所凭原件：邮件、截图或对账表的编号或存档引用，必填）。可选：eventId（事件号，只需在这一张运单内不重复；' +
  '不填时系统按来源、运单、状态和发生时间派生一个，同一条重复导入会被认出来——同一张运单同一秒有两条状态相同的轨迹时请自己填 eventId 区分）、' +
  'correctionOf（要更正的那一条的 eventId，填当初录入时用的那个即可；只能更正同一张运单上人工录入的轨迹，找不到时会如实告诉你）。' +
  '系统会在事件号前加 TRKMANUAL/ 和运单号，与接口来的轨迹分开。所属公司与录入人由系统按登录身份记下；需要持有「录入承运商轨迹」的授予。' +
  '录进来的轨迹和接口来的一样，要经过时间确认才进物流动态。';

/** 一次最多几条，与服务端同一个数。 */
export const trackingEntryLimit = 200;

/** 逐格表单上方的提示，不提字段名。 */
export const trackingEntryFormHint =
  '照承运商给的材料录：一份材料录一次，来源和所凭原件填一遍，下面一行一条轨迹，最多 200 条。同一条重复录会被认出来，不会多出一条。' +
  '录进来的轨迹和接口来的一样，要经过时间确认才进物流动态。所属公司与录入人由系统按登录身份记下；需要持有「录入承运商轨迹」的授予。';

/** 事件号去掉系统加的前缀：答复里抄回来的与录入时填的是同一个号。 */
function ownEvent(entry: Record<string, string | undefined>, event: string | undefined): string | undefined {
  const prefix = `TRKMANUAL/${entry.credential}/`;
  return event?.startsWith(prefix) ? event.slice(prefix.length) : event;
}

/** sources 是读回来的轨迹来源，挂作建议值；读不回时是空表，照样能手填。 */
export function trackingEntryFormWith(sources: readonly GuidedSelectOption[]): GuidedFormDefinition {
  return {
    fields: [
      {
        path: 'source',
        label: '轨迹来源',
        kind: 'text',
        required: true,
        suggestions: sources,
        hint: '与时间确认规则、里程碑映射里登记的是同一个词',
      },
      { path: 'original', label: '所凭原件', kind: 'text', required: true, hint: '邮件、截图或对账表的编号或存档引用；下面各条共用这一份' },
      {
        path: 'entries',
        label: '轨迹',
        kind: 'rows',
        required: true,
        rowLabel: '轨迹',
        rowFields: [
          { path: 'credential', label: '承运商运单号', kind: 'text', required: true, hint: '或别的外部承运凭证；要先登记到包裹上' },
          { path: 'status', label: '承运商的状态词', kind: 'text', required: true, hint: '原样填，不用翻译' },
          { path: 'occurredAt', label: '发生时间', kind: 'datetime', hint: `按页面显示的时区（现在是 ${zoneLabel(currentDisplayTimeZone(), new Date())}）填，材料写的是别处当地时间时先换算；承运商没给就空着，不要拿录入时间顶替` },
          { path: 'eventId', label: '事件号', kind: 'text', hint: '可空；同一张运单同一秒有两条状态相同的轨迹时，填它来区分' },
          { path: 'correctionOf', label: '更正哪一条', kind: 'text', hint: '更正先前录错的一条时，填那一条的事件号，「事件号」一格空着或另起一个；只能更正同一张运单上人工录入的' },
        ],
      },
    ],
    validate: (_values, payload) => {
      const entries = (Array.isArray(payload.entries) ? payload.entries : []) as Record<string, string | undefined>[];
      if (entries.length > trackingEntryLimit) return `一次最多录 ${trackingEntryLimit} 条，这里有 ${entries.length} 条；请分几次录`;
      // 服务端先按事件号认重复、不比内容：更正沿用原号会被答成已经录过，改的内容落不下。
      const reused = entries.find((entry) => entry.correctionOf !== undefined && ownEvent(entry, entry.eventId) === ownEvent(entry, entry.correctionOf));
      return reused ? `更正 ${reused.correctionOf} 时，「事件号」不能还用原来那个：空着或另起一个` : null;
    },
  };
}

/** 表单装出的报文 → 录入口吃的快照：表头那两格落到每一条上。原文框粘进来的没有表头，原样送。 */
export function trackingEntriesSnapshotOf(payload: unknown): unknown {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return payload;
  const { source, original, entries, ...rest } = payload as Record<string, unknown>;
  if (source === undefined || original === undefined || !Array.isArray(entries)) return payload;
  return { ...rest, entries: entries.map((entry) => ({ source, original, ...(entry as Record<string, unknown>) })) };
}

/** 整批的答复只有一格；各条各自的答复在下面逐条列出。 */
export const trackingEntryOutcomeLabels: Record<string, string> = {
  ENTRIES_PROCESSED: '这一批已处理，各条的结果见下',
};

/** 各条答复的中文。 */
export const trackingEntryRowLabels: Record<string, string> = {
  TRACKING_FACT_ADOPTED: '已录入，时间已按规则确认',
  TRACKING_FACT_ADOPTED_PENDING_JUDGMENT: '已录入，等待时间确认',
  DUPLICATE_DELIVERY: '这一条已经录过',
  MATERIAL_LEFT_UNADOPTED: '没有录成事实，原因已记下',
  CORRECTION_TARGET_UNKNOWN: '要更正的那一条找不到，这一条没有录入；请核对更正的事件号',
  INPUT_NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  ADOPTION_UNDECIDED: '暂时定不了，稍后重投整批即可',
  ANSWER_NOT_FORMED: '这一条没有形成答复，稍后重投整批即可',
};

export const trackingEntryReasonLabels: Record<string, string> = {
  CREDENTIAL_UNKNOWN: '这个承运凭证没有登记到任何包裹上',
  OCCURRED_AT_NOT_GIVEN_BY_SOURCE: '没有填发生时间',
  CREDENTIAL_REGISTRY_UNCONFIGURED: '还没有登记任何外部承运凭证',
};

interface TrackingEntryAnswer {
  index: number;
  outcome: string;
  reason?: string;
  eventId?: string;
  object?: string;
}

export interface TrackingEntriesResponseBody extends RegistrationResponseBody {
  counts?: Record<string, number>;
  entries?: TrackingEntryAnswer[];
}

/** 把逐条答复折成几行人读的话，按原顺序。 */
export function trackingEntryLines(body: TrackingEntriesResponseBody): string[] {
  return (body.entries ?? []).map((entry) => {
    const outcome = trackingEntryRowLabels[entry.outcome] ?? entry.outcome;
    const reason = entry.reason ? `（${trackingEntryReasonLabels[entry.reason] ?? entry.reason}）` : '';
    const object = entry.object ? `，包裹 ${entry.object}` : '';
    const event = entry.eventId ? `，事件号 ${entry.eventId}` : '';
    return `第 ${entry.index + 1} 条：${outcome}${reason}${object}${event}`;
  });
}

/** 这一口自己的错误说明：同页「确认时间」那一口的说明讲的是别的格。 */
export function trackingEntryProblemNote(code: string): string {
  if (code === 'MALFORMED_REQUEST') {
    return '内容格式不对：请核对每一条的来源与所凭原件是否填了、发生时间是否写全、一次是否在 200 条以内；整批都没有录入。';
  }
  if (code === 'OPERATOR_NOT_GRANTED') return '你没有「录入承运商轨迹」这一项授予，请联系管理员。';
  return `这次提交没有成功（错误码 ${code}）；稍后原样再录一次，仍不行请记下关联标识联系系统管理员。`;
}

export function submitTrackingEntries(snapshot: unknown): Promise<ApiResult<TrackingEntriesResponseBody>> {
  return postMasterData<TrackingEntriesResponseBody>(trackingEntryEndpoint, trackingEntriesSnapshotOf(snapshot));
}
