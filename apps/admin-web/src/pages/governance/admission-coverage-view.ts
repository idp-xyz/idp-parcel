import { labelFor } from '../../vocabulary/status';
import type { AdmissionCoverageResponseBody, AdmissionStandingRecord, SuspensionRecord } from './api';

// 试点治理页「现状」与放行清单的读法。族与现状两组封闭码取 internal/accessidentity 的 admission_coverage.go；读口出的码没收录时
// 原样显示——不认识就照实给人看，不猜一个译法。补法里的命令名与子命令以 cmd 下 parcel-governance-register 与
// parcel-access-register 两个登记工具为准。

export interface AdmissionFamilyView {
  code: string;
  label: string;
  /** 谁在提交这一类写入：人看到没放行，才知道去问谁、影响到谁。 */
  submitter: string;
}

/** 族的显示次序与叫法。 */
export const admissionFamilies: readonly AdmissionFamilyView[] = [
  { code: 'OPERATION_DECISION', label: '运营决定', submitter: '操作者在管理台提交' },
  { code: 'WAREHOUSE_DECISION', label: '仓配运营决定', submitter: '操作者在仓配页提交' },
  { code: 'WORK_FACT', label: '作业事实', submitter: '作业设备上报' },
  { code: 'EXTERNAL_FACT', label: '外部结果回传', submitter: '集成客户端回传' },
  { code: 'CUSTOMER_COMMAND', label: '客户命令', submitter: '客户系统提交' },
  { code: 'WAREHOUSE_CUSTOMER_WRITE', label: '仓配货主写入', submitter: '货主系统提交' },
];

const standingLabels: Record<string, string> = {
  ADMITTED: '已放行',
  NOT_COVERED: '未放行 · 范围已定',
  NOT_MAPPED: '未放行',
  MAPPING_CONFLICT: '准入对照冲突',
};

export function standingLabel(code: string): string {
  return standingLabels[code] ?? code;
}

/**
 * 现状一格的语气：从没办过的是中性（还没办），对照在而区间缺、或对照冲突的是登过却不成立，要人处理。五十几项全标成
 * 警示色的话，真正登坏了的那几项反而看不出来。
 */
export function standingTone(code: string): 'good' | 'warn' | 'bad' | 'muted' {
  switch (code) {
    case 'ADMITTED':
      return 'good';
    case 'NOT_COVERED':
      return 'warn';
    case 'MAPPING_CONFLICT':
      return 'bad';
    default:
      return 'muted';
  }
}

const standingNotes: Record<string, string> = {
  ADMITTED: '已归入对象范围，该范围上有本产品生效中的生产权威区间，这项写入会被接受。',
  NOT_COVERED: '已归入对象范围，但该范围上没有本产品生效中的生产权威区间，这项写入提交时会被拒绝。放行时只需定生效起点。',
  NOT_MAPPED: '尚未归入对象范围，这项写入提交时会被拒绝。放行时选定对象范围与生效起点。',
  // 登记口不收重叠的对照，所以这一态只会来自绕过登记口写进库的数据；页上不给办法，免得把一件要查来历的事做成点一下就过去。
  MAPPING_CONFLICT: '同一项写入有两行准入对照同时生效，系统不代为选择。经本页登记不会出现这种情况，请联系部署管理员核对数据并结束其中一行。',
};

// 页上办这件事只有一个词「放行」：没归范围的与归了范围而缺区间的，在办的人看来是同一件事，差别只在要不要选对象范围。
// 一类里未放行的各项按这一格合计时说的是差在哪——「未放行几项」类别行的进度已经说了。
const blockedReasonLabels: Record<string, string> = {
  NOT_COVERED: '范围已定',
  NOT_MAPPED: '待归范围',
};

/** 现状一格悬停时的一句解释。 */
export function standingNote(code: string): string {
  return standingNotes[code] ?? '';
}

/** 一项写入的名字：事实类型的词。仓配作业与货主写入那几族的词在用语词典的 admission-requirement 一册，其余在全局表。 */
export function requirementLabel(standing: Pick<AdmissionStandingRecord, 'factKind'>): string {
  return labelFor(standing.factKind, 'admission-requirement');
}

/**
 * 一组未放行的补法：在服务器上跑的离线命令，与一句要登什么。同一格、同一对象范围的各项补法相同，按组写一次。区间登记一份
 * 文件只登一段，所以缺区间要逐项各登一段；对照登记一份文件可以登多项。
 */
export interface AdmissionRemedy {
  command: string;
  note: string;
}

export function admissionRemedy(standing: Pick<AdmissionStandingRecord, 'standing' | 'objectScope'>): AdmissionRemedy | null {
  switch (standing.standing) {
    case 'NOT_COVERED':
      return {
        command: 'parcel-governance-register authority-interval -input <登记文件>',
        note: `准入对照已把这些项指到对象范围 ${standing.objectScope ?? '（未给）'}，这个范围上还没有本产品生效中的生产权威区间。逐项各登一段：一份登记文件一段，坐标取这个对象范围与该项的能力、事实类型。`,
      };
    case 'NOT_MAPPED':
      return {
        command: 'parcel-access-register admission-scope-mapping-register -input <登记文件>',
        note: '先把这些项登进准入对照、指到一个对象范围（一份登记文件可以登多项）；那个范围上还要有本产品的生产权威区间。',
      };
    case 'MAPPING_CONFLICT':
      return {
        command: 'parcel-access-register admission-scope-mapping-end -input <登记文件>',
        note: '这些项此刻各有两行准入对照同时生效，系统不替你挑；每项结束其中一行。',
      };
    default:
      return null;
  }
}

export interface FamilyTally {
  family: AdmissionFamilyView;
  total: number;
  admitted: number;
  blocked: number;
}

export interface BlockedWrite {
  key: string;
  label: string;
  /** 登记文件里要填的坐标：能力与事实类型。 */
  capability: string;
  code: string;
}

/**
 * 一项写入的坐标给人看的写法。仓配运营决定按字面量判准入，能力词与事实类型词是同一个词，写两遍只是噪音；
 * 登记文件里两格照旧各填一遍，那是 BlockedWrite 上的两个字段，不从这里取。
 */
export function coordinateText(write: Pick<BlockedWrite, 'capability' | 'code'>): string {
  return write.capability === write.code ? write.code : `${write.capability} · ${write.code}`;
}

/** 一族里卡在同一格、同一对象范围的那一组未放行项，补法相同。 */
export interface BlockedGroup {
  key: string;
  family: AdmissionFamilyView;
  standing: string;
  objectScope?: string;
  remedy: AdmissionRemedy;
  writes: BlockedWrite[];
}

export interface CoverageSummary {
  total: number;
  admitted: number;
  tallies: FamilyTally[];
  /** 按族、再按读口给出的先后归组；组内各项照读口的次序。 */
  blocked: BlockedGroup[];
}

function familyView(code: string): AdmissionFamilyView {
  return admissionFamilies.find((family) => family.code === code) ?? { code, label: code, submitter: '' };
}

/** 按族点数、列出未放行的各项。族按 admissionFamilies 的次序；读口出了没收录的族，排在后面、原样显示。 */
export function summarizeCoverage(body: AdmissionCoverageResponseBody): CoverageSummary {
  const order = [...admissionFamilies.map((family) => family.code)];
  for (const standing of body.requirements) {
    if (!order.includes(standing.family)) order.push(standing.family);
  }
  const tallies: FamilyTally[] = [];
  const blocked: BlockedGroup[] = [];
  for (const code of order) {
    const rows = body.requirements.filter((standing) => standing.family === code);
    if (rows.length === 0) continue;
    const family = familyView(code);
    let admitted = 0;
    for (const standing of rows) {
      const remedy = admissionRemedy(standing);
      if (remedy === null) {
        admitted += 1;
        continue;
      }
      const key = `${code}|${standing.standing}|${standing.objectScope ?? ''}`;
      let group = blocked.find((each) => each.key === key);
      if (group === undefined) {
        group = { key, family, standing: standing.standing, objectScope: standing.objectScope, remedy, writes: [] };
        blocked.push(group);
      }
      group.writes.push({
        key: `${standing.capability}:${standing.factKind}`,
        label: requirementLabel(standing),
        capability: standing.capability,
        code: standing.factKind,
      });
    }
    tallies.push({ family, total: rows.length, admitted, blocked: rows.length - admitted });
  }
  const admitted = tallies.reduce((sum, tally) => sum + tally.admitted, 0);
  return { total: body.requirements.length, admitted, tallies, blocked };
}

/** 放行清单的一行：一项写入连同它此刻的现状。放行的也列，人才能核「这一项到底开没开」。 */
export interface CoverageRow extends BlockedWrite {
  familyCode: string;
  standing: string;
  objectScope?: string;
}

/** 读口给的每一项各成一行，次序照读口。 */
export function coverageRows(body: AdmissionCoverageResponseBody): CoverageRow[] {
  return body.requirements.map((standing) => ({
    key: `${standing.capability}:${standing.factKind}`,
    label: requirementLabel(standing),
    capability: standing.capability,
    code: standing.factKind,
    familyCode: standing.family,
    standing: standing.standing,
    objectScope: standing.objectScope,
  }));
}

/** 一族没放行的各项卡在哪几格、各几项：族那一行收起时也看得到原因，不必展开才知道差的是对照还是区间。 */
export function blockedReasonsOf(summary: CoverageSummary, familyCode: string): { standing: string; label: string; count: number }[] {
  const reasons: { standing: string; label: string; count: number }[] = [];
  for (const group of summary.blocked) {
    if (group.family.code !== familyCode) continue;
    const reason = reasons.find((each) => each.standing === group.standing);
    if (reason) reason.count += group.writes.length;
    else reasons.push({ standing: group.standing, label: blockedReasonLabels[group.standing] ?? standingLabel(group.standing), count: group.writes.length });
  }
  return reasons;
}

/**
 * 现状「暂停状态」一格：名下没有恢复决定的暂停里，生效时间已到的算生效中，未到的算待生效。读口只交回第一页时，条数按 total
 * 说「共几条未恢复」，范围只列这一页里的。
 */
export function suspensionLine(rows: readonly SuspensionRecord[], total: number | null, now: Date): { headline: string; detail?: string } {
  const effective = rows.filter((row) => new Date(row.effectiveAt).getTime() <= now.getTime());
  const pending = rows.length - effective.length;
  if (rows.length === 0) return { headline: '没有生效中的暂停' };
  const parts: string[] = [];
  if (effective.length > 0) parts.push(`${effective.length} 项生效中`);
  if (pending > 0) parts.push(`${pending} 项待生效`);
  const more = total !== null && total > rows.length ? `（共 ${total} 条未恢复，这里列前 ${rows.length} 条）` : '';
  const scopes = [...new Set(rows.map((row) => row.scope))].join('、');
  return {
    headline: `${parts.join('，')}${more}`,
    detail: `拦的是这些范围版本上的新委托纳入：${scopes}`,
  };
}
