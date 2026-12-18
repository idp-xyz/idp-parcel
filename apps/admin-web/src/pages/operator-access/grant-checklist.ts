import type { OperatorGrantPayload, OperatorGrantRecord } from './api';
import { grantStandingAt } from './presentation';

export const grantReasons = ['系统初始化', '新员工入职', '岗位调整', '临时授权', '其他'] as const;

export interface GrantReasonDraft {
  reason: string;
  note: string;
}

/** 授权原因和补充说明一同记入现有的依据字段，保留审批单号等原文。 */
export function grantBasis({ reason, note }: GrantReasonDraft): string {
  if (!grantReasons.some((option) => option === reason)) return '';
  const detail = note.trim();
  return detail ? `${reason} · ${detail}` : reason;
}

// 写入已成功但响应丢失时，原样重试会返回已登记，页面也要刷新权限列表。
export function isGrantRecorded(outcome: string): boolean {
  return outcome === 'RECORDED' || outcome === 'ALREADY_REGISTERED';
}

export type GrantDraft = Omit<OperatorGrantPayload, 'grantId'>;

/** 不带细分就不能授的几格：运营决定要种类，作业事实要范围，数据可见范围要种类和引用。 */
const qualifiedFaces = new Set(['OPERATION_DECISION', 'WORK_FACT_REGISTRATION', 'DATA_VISIBILITY']);

export interface GrantChecklistSelection {
  faces: readonly string[];
  decisionKinds: readonly string[];
  workScopes: readonly { kind: string; reference: string }[];
  allVisibilityKinds?: readonly string[];
  visibilities?: readonly { kind: string; reference: string }[];
}

export interface GrantChecklistDraft {
  basis: string;
  /** 未指定时以本次保存的时刻为准。 */
  effectiveStartsAt?: string;
  effectiveEndsAt?: string;
  issuer: string;
  subject: string;
}

export interface GrantChecklistPlan {
  selected: GrantDraft[];
  payloads: GrantDraft[];
  selectedCount: number;
  skipped: number;
  /** 有这句话就不提交。 */
  problem: string | null;
}

function lineKey(line: {
  capabilityFace: string;
  decisionKind?: string;
  workScope?: { kind: string; reference: string };
  dataVisibility?: { kind: string; reference: string };
}): string {
  if (line.decisionKind) return `D:${line.decisionKind}`;
  if (line.workScope) return `W:${line.workScope.kind}:${line.workScope.reference}`;
  if (line.dataVisibility) return `V:${line.dataVisibility.kind}:${line.dataVisibility.reference}`;
  return `F:${line.capabilityFace}`;
}

/** 每张表单在首次提交时逐笔编号。同一项重试沿用原号，防止网络中断后重复授权。 */
export function createGrantNumbering() {
  const ids = new Map<string, string>();
  return (draft: GrantDraft): OperatorGrantPayload => {
    const key = JSON.stringify([draft.issuer, draft.subject, lineKey(draft)]);
    let grantId = ids.get(key);
    if (!grantId) {
      grantId = `GRANT-${crypto.randomUUID()}`;
      ids.set(key, grantId);
    }
    return { ...draft, grantId };
  };
}

/** 已拥有或待生效的权限在面板中标明，避免重复选择。 */
export interface HeldGrantLines {
  faces: ReadonlySet<string>;
  decisionKinds: ReadonlySet<string>;
  allVisibilityKinds: ReadonlySet<string>;
}

/**
 * 清单表单给每一格标「已有」用的。口径与 planGrantChecklist 跳过的那一格相同：生效中或未到的算已有，已撤销、已到期的不算
 * （可以再授）。具体的作业范围和可见范围在提交前逐条去重。
 */
export function heldGrantLines(already: readonly OperatorGrantRecord[], now: Date): HeldGrantLines {
  const faces = new Set<string>();
  const decisionKinds = new Set<string>();
  const allVisibilityKinds = new Set<string>();
  for (const grant of already) {
    const standing = grantStandingAt(grant, now);
    if (standing !== 'effective' && standing !== 'pending') continue;
    if (grant.decisionKind) decisionKinds.add(grant.decisionKind);
    else if (grant.dataVisibility?.reference === '*') allVisibilityKinds.add(grant.dataVisibility.kind);
    else if (!qualifiedFaces.has(grant.capabilityFace)) faces.add(grant.capabilityFace);
  }
  return { faces, decisionKinds, allVisibilityKinds };
}

/** 把勾选收成要登记的载荷。同一格只留一笔。 */
export function planGrantChecklist(
  selection: GrantChecklistSelection,
  draft: GrantChecklistDraft,
  already: readonly OperatorGrantRecord[],
  now: Date,
  removing: readonly OperatorGrantRecord[] = [],
): GrantChecklistPlan {
  const basis = draft.basis.trim();
  const starts = draft.effectiveStartsAt === undefined ? now.toISOString() : draft.effectiveStartsAt.trim();
  let problem: string | null = null;
  if (!basis) problem = '请选择授权原因。';
  else if (!Number.isFinite(Date.parse(starts))) problem = '请检查生效时间。';
  else if (!draft.effectiveEndsAt && basis.split('·')[0].trim() === '临时授权') problem = '临时授权请填写结束时间。';
  else if (draft.effectiveEndsAt !== undefined) {
    const end = Date.parse(draft.effectiveEndsAt);
    if (!Number.isFinite(end)) problem = '请检查结束时间。';
    else if (end <= Date.parse(starts)) problem = '结束时间必须晚于生效时间。';
    else if (end <= now.getTime()) problem = '结束时间已过，请选择未来的时间。';
  }

  const lines: {
    capabilityFace: string;
    decisionKind?: string;
    workScope?: { kind: string; reference: string };
    dataVisibility?: { kind: string; reference: string };
  }[] = [];
  for (const face of selection.faces) {
    if (face.trim() === '' || qualifiedFaces.has(face)) continue;
    lines.push({ capabilityFace: face });
  }
  for (const kind of selection.decisionKinds) {
    if (kind.trim() === '') continue;
    lines.push({ capabilityFace: 'OPERATION_DECISION', decisionKind: kind });
  }
  for (const scope of selection.workScopes) {
    const kind = scope.kind.trim();
    const reference = scope.reference.trim();
    if (kind === '' || reference === '') {
      problem ??= '请选择作业类型并填写范围标识。';
      continue;
    }
    if (reference === '*') {
      problem ??= '作业范围请指定具体标识，不能填星号。';
      continue;
    }
    lines.push({ capabilityFace: 'WORK_FACT_REGISTRATION', workScope: { kind, reference } });
  }
  const all = new Set(selection.allVisibilityKinds);
  for (const kind of all) lines.push({ capabilityFace: 'DATA_VISIBILITY', dataVisibility: { kind, reference: '*' } });
  // 缩小范围时可以同批撤销全部并补授具体项，去重仍按完整的原清单。
  const held = heldGrantLines(already.filter((grant) => !removing.includes(grant)), now);
  for (const scope of selection.visibilities ?? []) {
    const kind = scope.kind.trim();
    const reference = scope.reference.trim();
    if (kind === '' || reference === '') {
      problem ??= '请选择数据类型并填写客户或仓库标识。';
      continue;
    }
    if (reference === '*') {
      problem ??= '请使用全部范围复选框，指定项不能填星号。';
      continue;
    }
    if (all.has(kind) || held.allVisibilityKinds.has(kind)) {
      problem ??= '已有或已选全部范围，请移除同类指定项。';
      continue;
    }
    lines.push({ capabilityFace: 'DATA_VISIBILITY', dataVisibility: { kind, reference } });
  }

  const covered = new Set<string>();
  for (const grant of already) {
    const standing = grantStandingAt(grant, now);
    if (standing === 'effective' || standing === 'pending') covered.add(lineKey(grant));
  }

  const payloads: GrantDraft[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const line of lines) {
    const key = lineKey(line);
    if (seen.has(key)) continue;
    seen.add(key);
    if (covered.has(key)) {
      skipped += 1;
      continue;
    }
    payloads.push({
      issuer: draft.issuer,
      subject: draft.subject,
      capabilityFace: line.capabilityFace,
      ...(line.decisionKind ? { decisionKind: line.decisionKind } : {}),
      ...(line.workScope ? { workScope: line.workScope } : {}),
      ...(line.dataVisibility ? { dataVisibility: line.dataVisibility } : {}),
      effectiveStartsAt: starts,
      ...(draft.effectiveEndsAt ? { effectiveEndsAt: draft.effectiveEndsAt } : {}),
      basis,
    });
  }
  const selectedCount = payloads.length;
  if (!selectedCount) problem ??= skipped ? '所选权限均已拥有或待生效。' : '请选择要新增的权限。';
  return { selected: payloads, payloads: problem ? [] : payloads, selectedCount, skipped, problem };
}
