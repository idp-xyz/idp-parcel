import { periodText } from './agreement-period';
import { formatInstant } from '../moment';
// 一份审批稿的右栏要的几样（ADR-0314 决定三）：复述的事实、批准与发布各在哪个状态下可做、读不出内容时怎么恢复。排队的次序、
// 和上一版的比较在 approval-queue.ts。全部是纯函数，node:test 钉着；组件 PendingDraftPanel.tsx 只负责摆。
//
// **本文件不算摘要、不判谁能批准**：摘要原样取自服务端的读回，批准职责由服务端的审批职责规则判。这里只按状态词决定按钮
// 亮不亮——状态词是服务端的，亮了按下去服务端仍会答它的结果。

import type { TechnicalRow } from '../../components/TechnicalDetails';
import { shortPrincipalRef } from '../../components/principal-ref';
import { labelFor } from '../../vocabulary/status';
import { momentText, publicationKindLabels, publicationSummary, type PublicationFact } from './publication-summary';
import type { PublicationDraftRecord } from './publication-draft-api';

/** 批准与发布各在哪个状态下摆出：待批准才能批准，已批准才能发布，已发布两样都不再有。 */
export interface DraftDecisions {
  approve: boolean;
  publish: boolean;
}

export function decisionsOf(status: string): DraftDecisions {
  return { approve: status === 'PENDING_APPROVAL', publish: status === 'APPROVED' };
}

/** 读不出内容的改动（本版系统折不回它的正文）没有可批准或发布的内容：两个动作都不摆，其余照状态。 */
export function draftDecisions(record: Pick<PublicationDraftRecord, 'status' | 'readable' | 'returnReason'>): DraftDecisions {
  return record.readable && !record.returnReason ? decisionsOf(record.status) : { approve: false, publish: false };
}

/**
 * 读不出内容的改动按状态各自的恢复动作。读不出只有两类成因（内容格式是本版系统不认得的，或含本版系统已不再接受的内容），
 * 新录入的摘要必与读不出那一行的不同，所以`待批准`的行可被同一版本号的重新录入替换；`已批准`的内容已固定，只能换版本号；
 * `已发布`的版本已在册，不需要动作。陌生状态词不替服务端猜动作，只说读不出。
 */
export function unreadableRecovery(status: string): string {
  switch (status) {
    case 'PENDING_APPROVAL':
      return '请在原来的页面重新录入一次，系统会排到同一个版本号，新内容替换这一份，之后照常批准。';
    case 'APPROVED':
      return '已批准的内容不能再改；要发布，请在原来的页面重新录入一次，系统会排下一个版本号，再批准、发布。';
    case 'PUBLISHED':
      return '这一版已经发布，已生效的内容不受影响，不需要处理。';
    default:
      return '';
  }
}

/**
 * 详情里给人核对的事实：改的是什么（类别、编号、版本、生效期），谁提交、谁批准、各在什么时候。适用范围引用、两个摘要、
 * 主体引用全串与状态原码只有排查与对接时才用，归 draftTechnicalRows 进「技术详情」——批准者核对的是内容本身。
 *
 * 提交人与批准人登了姓名的示姓名（names 是「发行方#sub」到姓名），没登的示标识那一截。
 */
export function approvalLabel(r: Pick<PublicationDraftRecord, 'status' | 'returnReason'>) {
  if (r.returnReason) return '已退回';
  if (r.status === 'APPROVED') return '已批准待发布';
  if (r.status === 'PENDING_APPROVAL') return '待审批';
  return labelFor(r.status);
}
/** 登了姓名的说姓名，没登的说标识那一截。 */
export const personOf = (reference: string, names: ReadonlyMap<string, string>) => names.get(reference) ?? shortPrincipalRef(reference);
export function draftFacts(
  record: PublicationDraftRecord,
  timeZone: string,
  names: ReadonlyMap<string, string> = new Map(),
  presentation: 'full' | 'panel' = 'full',
): PublicationFact[] {
  const person = (reference: string) => personOf(reference, names);
  const agreement = record.kind === 'SUPPLIER_AGREEMENT';
  const timestamp = (s: string) => (agreement ? formatInstant(s, { timeZone }) : momentText(s, timeZone));
  const facts: PublicationFact[] = agreement
    ? presentation === 'panel'
      ? []
      : [{ label: '有效期', value: periodText(record.effectiveStartsAt, record.effectiveEndsAt, timeZone) }]
    : publicationSummary(record, timeZone).filter((fact) => fact.label !== '适用范围');
  // 指名引用在壳上、不在内容里：批准的是它们连同生效期一起，详情里要看得见。
  for (const reference of record.references) {
    facts.push({
      label: `引用${publicationKindLabels[reference.kind] ?? reference.kind}`,
      value: reference.objectId,
    });
  }
  if (presentation === 'full')
    facts.push(
      { label: '状态', value: agreement ? approvalLabel(record) : labelFor(record.status) },
      { label: '提交人', value: person(record.submitter) },
    );
  facts.push({ label: '提交时间', value: timestamp(record.submittedAt) });
  if (record.approver) facts.push({ label: '批准人', value: person(record.approver) });
  if (record.approvedAt) facts.push({ label: '批准时间', value: timestamp(record.approvedAt) });
  if (record.publishedAt) facts.push({ label: '发布时间', value: timestamp(record.publishedAt) });
  return facts;
}

/** 「技术详情」折叠区的几行：摘要整串不截断——它就是批准与发布时带上去的那一份，对日志的人要拿它去对。 */
export function draftTechnicalRows(record: PublicationDraftRecord): TechnicalRow[] {
  return [
    { label: '适用范围', value: record.scope },
    ...(record.kind === 'SUPPLIER_AGREEMENT'
      ? [
          { label: '原始开始时间', value: record.effectiveStartsAt },
          { label: '原始截止时间（不含）', value: record.effectiveEndsAt ?? '' },
        ]
      : []),
    { label: '状态码', value: record.status },
    { label: '提交人', value: record.submitter },
    { label: '批准人', value: record.approver ?? '' },
    { label: '内容摘要', value: record.contentDigest },
    { label: '摘要算法', value: record.canonicalization },
    { label: '版本壳摘要', value: record.shellDigest },
    { label: '读不出的原因', value: record.unreadableCause ?? '' },
  ];
}

/** 提交内容的缩进文本。内容是服务端按册折出的、摘要盖住的那一份；这里只排版，键序沿用解析后的对象，值不动。 */
export function canonicalDocumentText(content: unknown): string {
  return content === undefined ? '' : JSON.stringify(content, null, 2);
}

/** 读不出内容的叫法。 */
export const unreadableWord = '内容读不出';
