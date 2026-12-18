import { exchangeMasterData, postMasterData } from '../catalogue-api';
import { currentDisplayTimeZone, wallTimeToRfc3339 } from '../moment';
import { faceLabel } from './presentation';

export const kinds = ['commercial', 'priceCardApproval', 'referenceReview'] as const;
export type Kind = (typeof kinds)[number];
export const read = 'MASTER_DATA_AND_OPERATIONS_READ';
const write = 'REGISTRY_CONFIGURATION_WRITE';
const admin = 'OPERATOR_ACCESS_ADMINISTRATION';
export const policy = {
  commercial: {
    title: '商业发布',
    face: 'COMMERCIAL_APPROVAL',
    scope: '服务产品、客户合同、供应商协议及商业规则等发布稿，批准后才能发布。',
  },
  priceCardApproval: { title: '价卡发布', face: 'PRICE_CARD_APPROVAL', scope: '销售价卡和成本价卡的草稿，校验后须先批准才能发布。' },
  referenceReview: {
    title: '计价基础数据',
    face: 'PRICING_REFERENCE_REVIEW',
    scope: '汇率、燃油附加费、分区表和偏远档位表等，人工复核通过后才能使用。来源免复核的系统处理不受影响。',
  },
};
export type Action = 'SUBMIT' | 'APPROVE' | 'REJECT' | 'CANCEL';
export const verbs = { SUBMIT: '提交', APPROVE: '通过复核', REJECT: '驳回', CANCEL: '撤回' };
interface Event {
  action: Action;
  actor: string;
  at: string;
  reason: string;
  requestId: string;
}
export interface Version {
  version: number;
  state: 'APPROVED' | 'PENDING' | 'REJECTED' | 'CANCELLED';
  distinct: boolean;
  required?: string;
  registeredBy?: string;
  registeredAt: string;
  effectiveAt: string;
  events: Event[];
}
export interface Access {
  actor: string;
  face: string;
  name?: string;
  start: string;
  end?: string;
}
export interface Snapshot {
  outcome: 'APPROVAL_POLICIES_LISTED';
  actor: string;
  now: string;
  rules: Record<Kind, Version[]>;
  access: Access[];
}
export interface Change {
  requestId: string;
  action: Action;
  reason: string;
  effectiveAt?: string;
  items: { kind: Kind; version: number; distinct?: boolean; requireRead?: boolean }[];
}
export interface Draft {
  version: number;
  distinct?: boolean;
  requireRead: boolean;
  reason: string;
  scheduled: boolean;
  wall: string;
  others: Partial<Record<Kind, number>>;
}

export function readPolicies() {
  return exchangeMasterData<Snapshot>('/operator-approval-policies');
}
export function sendChange(change: Change) {
  return postMasterData<{ outcome: string }>('/operator-approval-policy-changes', change);
}

export function status(rows: Version[], now: number) {
  const active = rows.filter((v) => v.state === 'APPROVED' && Date.parse(v.effectiveAt) <= now);
  const current = active[active.length - 1] as Version | undefined;
  const last = rows[rows.length - 1] as Version | undefined;
  const pending = last?.state === 'PENDING' || (last?.state === 'APPROVED' && last !== current) ? last : undefined;
  return { current, pending, latest: last?.version ?? 0 };
}

export function startDraft(rows: Version[], now: number): Draft {
  const { current, latest } = status(rows, now);
  return {
    version: latest,
    distinct: current?.distinct,
    requireRead: current?.required === read,
    scheduled: false,
    wall: '',
    reason: '',
    others: {},
  };
}

export function mode(distinct: boolean) {
  return distinct ? '双人审批' : '允许自行审批';
}
export function baseFace(kind: Kind, version?: Version) {
  return version?.events.length === 0 ? write : policy[kind].face;
}
export function describe(kind: Kind, v?: Version) {
  if (!v) return '未登记';
  const base = baseFace(kind, v);
  return [mode(v.distinct), faceLabel(base), v.required && v.required !== base && faceLabel(v.required)].filter(Boolean).join(' · ');
}

export function weakening(v: Version | undefined, distinct: boolean, requireRead: boolean) {
  return !!v && ((v.distinct && !distinct) || (!!v.required && v.required !== (requireRead ? read : undefined)));
}

export function includesEvent(data: Snapshot, change: Change) {
  return change.items.every((item) =>
    data.rules[item.kind].some((v) =>
      v.events.some((e) => e.requestId === change.requestId && e.actor === data.actor && e.action === change.action),
    ),
  );
}

// 按主体合并多条授予。有效区间左闭右开，截止与已安排的撤销取较早者。
export function roster(access: Access[], at: number) {
  const people = new Map<string, Set<string>>();
  for (const grant of access) {
    if (Date.parse(grant.start) > at || (grant.end && Date.parse(grant.end) <= at)) continue;
    const faces = people.get(grant.actor) ?? new Set<string>();
    people.set(grant.actor, faces.add(grant.face));
  }
  return people;
}
export function eligibility(
  people: ReturnType<typeof roster>,
  kind: Kind,
  distinct: boolean | undefined,
  requireRead: boolean,
  existing?: Version,
) {
  const base = baseFace(kind, existing);
  const makers: string[] = [],
    approvers: string[] = [],
    admins: string[] = [];
  const withoutRead: string[] = [];
  for (const [actor, faces] of people) {
    if (faces.has(admin)) admins.push(actor);
    if (faces.has(write)) makers.push(actor);
    if (!faces.has(base) || (requireRead && !faces.has(read)) || (existing?.required && !faces.has(existing.required))) continue;
    approvers.push(actor);
    if (!faces.has(read)) withoutRead.push(actor);
  }
  // 每个录入人至少要有一人能替他批。唯一的审批人也参与录入时，部分单据可能无法通过。
  const blocked = makers.filter((actor) => approvers.length === 0 || (distinct && approvers.length === 1 && approvers[0] === actor));
  const issue = !approvers.length
    ? '缺少审批人'
    : !makers.length
      ? '缺少录入人'
      : blocked.length === makers.length
        ? '缺少另一位审批人'
        : blocked.length
          ? '部分人无法送审'
          : '';
  return { makers, approvers, withoutRead, admins, blocked, issue };
}

export function plan(data: Snapshot, now: number, kind: Kind, draft: Draft) {
  const effectiveAt = draft.scheduled ? (wallTimeToRfc3339(draft.wall, currentDisplayTimeZone()) ?? undefined) : undefined;
  const at = effectiveAt ? Date.parse(effectiveAt) : now;
  const targets = [kind, ...kinds.filter((k) => k !== kind && draft.others[k] !== undefined)];
  const items = targets.map((k) => ({
    kind: k,
    version: k === kind ? draft.version : draft.others[k]!,
    distinct: draft.distinct,
    requireRead: draft.requireRead,
  }));
  let problem = '';
  for (const item of items) {
    const { current, pending, latest } = status(data.rules[item.kind], now);
    const title = policy[item.kind].title;
    if (item.version !== latest) {
      problem = title + '已有新版本，请重新载入配置。';
      break;
    }
    if (pending) {
      problem = title + '有未完成的变更，请先处理。';
      break;
    }
    if (current?.events.length && current.distinct === draft.distinct && (current.required === read) === draft.requireRead) {
      problem = title + '与现行规则相同，无需重复保存。';
      break;
    }
  }
  if (!draft.reason.trim()) problem = '请填写变更原因。';
  if (draft.scheduled && (!effectiveAt || at <= now)) problem = '请选择将来的有效时间。';
  if (draft.distinct === undefined) problem = '请选择审批方式。';
  return { at, problem, body: { items, effectiveAt, action: 'SUBMIT' as const, reason: draft.reason.trim() } };
}
