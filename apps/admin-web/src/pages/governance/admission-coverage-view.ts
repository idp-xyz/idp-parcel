import { labelFor } from '../../vocabulary/status';
import { formatInstant } from '../catalogue-view';
import type { AdmissionCoverageResponseBody, AdmissionStandingRecord, StageReviewRecord, SuspensionRecord } from './api';
import { stageLabel, verdictText } from './stage-review-view';

// 试点治理页「现状」三格与放行表的读法。族与现状两组封闭码取 internal/accessidentity 的 admission_coverage.go；读口出的码没收录时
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
  NOT_COVERED: '缺生产权威区间',
  NOT_MAPPED: '没登准入对照',
  MAPPING_CONFLICT: '准入对照冲突',
};

export function standingLabel(code: string): string {
  return standingLabels[code] ?? code;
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

/** 页头「本公司生产写入」一格。没配置是对整本的确定陈述，不是「零项放行」。 */
export function coverageHeadline(body: AdmissionCoverageResponseBody): string {
  if (!body.configured) return '本产品在治理登记册里的身份还没配置：本公司的生产写入一项都不放行';
  const summary = summarizeCoverage(body);
  const blocked = summary.total - summary.admitted;
  const tail = blocked === 0 ? '，全部放行' : `，${blocked} 项未放行`;
  return `${summary.total} 项中已放行 ${summary.admitted} 项${tail}`;
}

/** 页头「最近阶段决定」一格：取决定时间最晚的那一条（读口缺省序的头一行）。没有时如实说没有。 */
export function latestDecisionLine(reviews: readonly StageReviewRecord[]): { headline: string; detail?: string } {
  const latest = reviews[0];
  if (latest === undefined) return { headline: '还没有阶段决定' };
  return {
    headline: `${verdictText(latest)} · ${stageLabel(latest.stage)}阶段评审 · ${formatInstant(latest.decidedAt)} 决定`,
    detail: `评审目标 ${latest.objective}`,
  };
}

/**
 * 页头「暂停」一格：名下没有恢复决定的暂停里，生效时间已到的算生效中，未到的算待生效。读口只交回第一页时，条数按 total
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
