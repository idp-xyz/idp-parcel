// 「列表」看法里的几本册：每一册列哪几格。册子一版收好几条，一条占一行。
import type { CatalogueConditions } from '../catalogue-query';
import { book, type Book } from '../customs/BookRegister';
import { momentText } from '../network/network-fields';
import type { RowStatus } from '../network/route-workbench';
import { listVisibilityCatalogues, visibilityCatalogueConditions } from './catalogue-api';
import { visibilityCatalogueKindLabels } from './presentation';
import { ruleBookKeywordHints, ruleRowsOf, type RuleBookKind, type RuleLifecycle } from './rule-books';

const columns: Record<RuleBookKind, Book['columns']> = {
  MILESTONE_MAPPING: [['fact', '报上来的动态'], ['source', '环节'], ['milestone', '归成状态'], ['effective', '生效期'], ['approvedBy', '谁定的']],
  TRIAGE_RULE: [['signal', '哪种异常'], ['confidence', '有多大把握'], ['outcome', '怎么处理'], ['team', '交给谁'], ['effective', '生效期'], ['approvedBy', '谁定的']],
  CONFLICT_SIGNAL_RULE: [['signal', '报成哪种异常'], ['confidence', '有多大把握'], ['registeredAt', '何时登的'], ['approvedBy', '谁定的']],
  DEPARTURE_GATE_SIGNAL_RULE: [['signal', '报成哪种异常'], ['confidence', '有多大把握'], ['registeredAt', '何时登的'], ['approvedBy', '谁定的']],
  NOTIFICATION_POLICY: [['policy', '跟着哪一版异常告不告诉'], ['channel', '怎么通知'], ['deadline', '多久之内'], ['obligation', '怎样算通知到'], ['approvedBy', '谁定的']],
  DISCLOSURE_POLICY: [['customer', '客户'], ['milestones', '物流状态'], ['eta', '预计送达'], ['final', '最终结果'], ['note', '备注'], ['effective', '生效期'], ['approvedBy', '谁定的']],
  EXCEPTION_DISCLOSURE_RULE: [['customer', '客户'], ['signal', '哪种异常'], ['confidence', '有多大把握'], ['told', '告诉客户吗'], ['effective', '生效期'], ['approvedBy', '谁定的']],
};
const standings: Record<RuleLifecycle, RowStatus> = {
  EFFECTIVE: { tone: 'good', label: '在用' },
  REGISTERED: { tone: 'info', label: '还没起用' },
  EXPIRED: { tone: 'muted', label: '用完了' },
};
const versioned: ReadonlySet<RuleBookKind> = new Set(['MILESTONE_MAPPING', 'TRIAGE_RULE', 'DISCLOSURE_POLICY', 'EXCEPTION_DISCLOSURE_RULE']);
const listOf = <Kind extends RuleBookKind>(kind: Kind): Book => ({
  ...(versioned.has(kind) ? { totalNoun: '版' } : {}),
  ...book(
    visibilityCatalogueKindLabels[kind],
    ruleBookKeywordHints[kind],
    columns[kind],
    (conditions: CatalogueConditions, after) => listVisibilityCatalogues(visibilityCatalogueConditions<RuleBookKind>(kind, conditions), after),
    (body, names) =>
      ruleRowsOf(body, names.name, new Date()).map((row) => ({
        key: row.key,
        subject: row.cells.customer ?? row.key,
        cells: { ...row.cells, approvedBy: names.person(row.cells.approvedBy) },
        ...(row.lifecycle ? { status: standings[row.lifecycle] } : {}),
        technical: row.audit,
      })),
  ),
});

export const trackingLists = {
  MILESTONE_MAPPING: listOf('MILESTONE_MAPPING'),
  TRIAGE_RULE: listOf('TRIAGE_RULE'),
  CONFLICT_SIGNAL_RULE: listOf('CONFLICT_SIGNAL_RULE'),
  DEPARTURE_GATE_SIGNAL_RULE: listOf('DEPARTURE_GATE_SIGNAL_RULE'),
};
export const disclosureLists = {
  DISCLOSURE_POLICY: listOf('DISCLOSURE_POLICY'),
  EXCEPTION_DISCLOSURE_RULE: listOf('EXCEPTION_DISCLOSURE_RULE'),
  NOTIFICATION_POLICY: listOf('NOTIFICATION_POLICY'),
};
export const claimLists = {
  CLAIM_ELIGIBILITY: book(
    visibilityCatalogueKindLabels.CLAIM_ELIGIBILITY,
    '搜合同编号、版本号',
    [['contract', '客户合同'], ['customer', '客户'], ['kinds', '能索赔什么'], ['registeredAt', '何时登的'], ['approvedBy', '谁定的']],
    (conditions, after) => listVisibilityCatalogues(visibilityCatalogueConditions('CLAIM_ELIGIBILITY', conditions), after),
    (body, names) =>
      body.catalogues.map((record) => ({
        key: `scope:${record.contract}`,
        subject: record.contract,
        cells: { contract: record.contract, customer: record.customer ? names.name(record.customer) : '', kinds: record.coveredKinds.map(names.name).join('、'), registeredAt: record.registeredAt ? momentText(record.registeredAt) : '没记', approvedBy: names.person(record.approvedBy) },
        technical: [{ label: '版本号', value: record.version }, { label: '客户账户', value: record.customer }, { label: '类型码', value: record.coveredKinds.join('、') }, { label: '谁定的', value: record.approvedBy }],
      })),
  ),
  CLAIM_AUTHORIZATION: book(
    visibilityCatalogueKindLabels.CLAIM_AUTHORIZATION,
    '搜客户编码、版本号',
    [['customer', '客户'], ['people', '谁能替他提索赔'], ['registeredAt', '何时登的'], ['approvedBy', '谁定的']],
    (conditions, after) => listVisibilityCatalogues(visibilityCatalogueConditions('CLAIM_AUTHORIZATION', conditions), after),
    (body, names) =>
      body.catalogues.map((record) => ({
        key: `people:${record.customer}`,
        subject: record.customer,
        cells: { customer: names.name(record.customer), people: record.applicants.join('、') || '谁来提都不受理', registeredAt: record.registeredAt ? momentText(record.registeredAt) : '没记', approvedBy: names.person(record.approvedBy) },
        technical: [{ label: '版本号', value: record.version }, { label: '客户账户', value: record.customer }, { label: '谁定的', value: record.approvedBy }],
      })),
  ),
};
