import { test } from 'node:test';
import { equal, ok } from 'node:assert/strict';
import {
  customsCaseClosureDecision,
  customsCaseEstablishmentDecision,
  customsInterfaceCorrectionDecision,
  customsManualLodgementDecision,
  customsResultEntryDecision,
  customsSubmissionAuthorizationDecision,
  externalManifestEntryDecision,
  regulatoryCredentialDecision,
  authorizedRerouteDecision,
  statementDisputeRegistrationDecision,
  statementDisputeResolutionDecision,
  supplierBillAuditDecision,
  supplierBillDisputeDecision,
  supplierBillReceptionDecision,
  deliveryHandoverConfirmationDecision,
  effectiveTimeJudgmentDecision,
  etaEntryDecision,
  externalTrackingEntryDecision,
  entryHint,
  entryGateFor,
  mayActForCustomer,
  seesNoCustomer,
  groupedHiddenHints,
  hiddenEntryGateHint,
  mayCallEntry,
  heldGrantsFromSelfQuery,
  heldGrantsOf,
  mayAdministerAccess,
  mayReadOperations,
  hiddenDecisionHint,
  hiddenEntryHint,
  mayMakeDecision,
  mayWriteRegistry,
  pendingIdentityRecheckDecision,
  standingWithoutRead,
  type OperatorGrantsResponseBody,
} from './operator-grants';

// 本文件钉授予自查答复的判读与「摆不摆写入口」的口径（ADR-0315）：只有业务成格才算拿到；明确没有登记册配置写授予才收起
// 入口，各种答不出一律当不知道、入口照摆——摆不摆只是呈现，服务端仍是裁决方。

function resolved(grants: string[], decisions: string[] = []): { kind: 'outcome'; status: number; body: OperatorGrantsResponseBody } {
  return { kind: 'outcome', status: 200, body: { outcome: 'OPERATOR_GRANTS_RESOLVED', grants, decisions } };
}

test('成格才答出授予，面与决定种类各一集', () => {
  const held = heldGrantsOf(resolved(['MASTER_DATA_AND_OPERATIONS_READ', 'REGISTRY_CONFIGURATION_WRITE'], ['MANUAL_REVIEW_COMPLETION']));
  ok(held);
  equal(held.faces.has('REGISTRY_CONFIGURATION_WRITE'), true);
  equal(held.decisions.has('MANUAL_REVIEW_COMPLETION'), true);
});

test('答不出一律是不知道', () => {
  equal(heldGrantsOf({ kind: 'outcome', status: 200, body: { outcome: 'SOMETHING_ELSE', grants: [], decisions: [] } }), undefined);
  equal(heldGrantsOf({ kind: 'outcome', status: 200, body: { outcome: 'OPERATOR_GRANTS_RESOLVED' } as unknown as OperatorGrantsResponseBody }), undefined);
  equal(heldGrantsOf({ kind: 'outcome', status: 200, body: null as unknown as OperatorGrantsResponseBody }), undefined);
  equal(heldGrantsOf({ kind: 'unconfigured' }), undefined);
  equal(heldGrantsOf({ kind: 'loginRequired' }), undefined);
  equal(heldGrantsOf({ kind: 'notGranted' }), undefined);
  equal(heldGrantsOf({ kind: 'noAnswer', status: 503, code: 'IDENTITY_DEPENDENCY_UNAVAILABLE' }), undefined);
  equal(heldGrantsOf({ kind: 'transport', message: 'ECONNREFUSED' }), undefined);
  equal(heldGrantsOf(null), undefined);
});

// Covers: 读不了册的人在各页上看不到登记与决定的入口，只剩接入管理照摆——首个管理员往往只有那一格。
test('自查口没有授予：读不了册就不摆登记与决定入口，接入管理照摆', () => {
  const held = heldGrantsFromSelfQuery({ kind: 'notGranted' });
  ok(held?.readProbeRefused);
  equal(mayReadOperations(held), false);
  equal(mayAdministerAccess(held), true);
  equal(mayWriteRegistry(held), false);
  equal(mayMakeDecision(held, 'MANUAL_REVIEW_COMPLETION'), false);
  equal(mayCallEntry(held, 'POST /settlement-charge-confirmations'), false);
  const gate = entryGateFor(held, 'POST /settlement-charge-confirmations');
  ok(gate);
  equal(hiddenEntryGateHint('确认费用', gate, (code) => ({ MASTER_DATA_AND_OPERATIONS_READ: '数据查看' })[code] ?? code), '确认费用入口只对持数据查看授予的操作者显示。');
});

test('自查被拒时，操作者册的答复只判断管理权限，答不出不猜', () => {
  equal(standingWithoutRead({ kind: 'outcome' }), 'administrator');
  equal(standingWithoutRead({ kind: 'notGranted' }), 'notAdministrator');
  equal(standingWithoutRead({ kind: 'loginRequired' }), 'unknown');
  equal(standingWithoutRead({ kind: 'transport' }), 'unknown');
  equal(standingWithoutRead(null), 'unknown');
});

test('明确没有登记册配置写授予才收起写入口', () => {
  equal(mayWriteRegistry(heldGrantsOf(resolved(['MASTER_DATA_AND_OPERATIONS_READ']))), false);
  equal(mayWriteRegistry(heldGrantsOf(resolved(['MASTER_DATA_AND_OPERATIONS_READ', 'REGISTRY_CONFIGURATION_WRITE']))), true);
  // 没有任何授予也是「明确知道没有」，不是不知道；服务端对这种操作者本来就连读都拒，入口收不收无所谓，口径不为它开例外。
  equal(mayWriteRegistry(heldGrantsOf(resolved([]))), false);
  equal(mayWriteRegistry(undefined), true);
});

test('指向写入口的文案跟着入口走：摆着时说它在哪，收起时说谁能用', () => {
  equal(entryHint(true, '在「登记」页签登记第一个。'), '在「登记」页签登记第一个。');
  equal(entryHint(false, '在「登记」页签登记第一个。'), hiddenEntryHint);
  equal(entryHint(false, '录入在各册的发布页签。', ''), '');
});

// Covers: 线路与运力区决定入口的授予原词逐字等于 accessidentity 的 DecisionKind——拼错了持授予的人会悄悄看不到按钮；收起时那一句
// 与 hiddenEntryHint 同一个说法。
test('线路与运力区的决定授予原词与收起时的说明', () => {
  equal(authorizedRerouteDecision, 'AUTHORIZED_REROUTE');
  equal(statementDisputeRegistrationDecision, 'STATEMENT_DISPUTE_REGISTRATION');
  equal(statementDisputeResolutionDecision, 'STATEMENT_DISPUTE_RESOLUTION');
  equal(supplierBillReceptionDecision, 'SUPPLIER_BILL_RECEPTION');
  equal(supplierBillAuditDecision, 'SUPPLIER_BILL_AUDIT');
  equal(supplierBillDisputeDecision, 'SUPPLIER_BILL_DISPUTE_DECISION');
  equal(deliveryHandoverConfirmationDecision, 'DELIVERY_HANDOVER_CONFIRMATION');
  equal(effectiveTimeJudgmentDecision, 'EFFECTIVE_TIME_JUDGMENT');
  equal(externalTrackingEntryDecision, 'EXTERNAL_TRACKING_ENTRY');
  equal(etaEntryDecision, 'ETA_ENTRY');
  equal(pendingIdentityRecheckDecision, 'PENDING_IDENTITY_RECHECK');
  equal(customsCaseEstablishmentDecision, 'CUSTOMS_CASE_ESTABLISHMENT');
  equal(customsSubmissionAuthorizationDecision, 'CUSTOMS_SUBMISSION_AUTHORIZATION');
  equal(customsManualLodgementDecision, 'CUSTOMS_MANUAL_LODGEMENT');
  equal(customsResultEntryDecision, 'CUSTOMS_EXTERNAL_RESULT_ENTRY');
  equal(customsInterfaceCorrectionDecision, 'CUSTOMS_INTERFACE_RESULT_CORRECTION');
  equal(customsCaseClosureDecision, 'CUSTOMS_CASE_CLOSURE');
  equal(externalManifestEntryDecision, 'EXTERNAL_MANIFEST_ENTRY');
  equal(regulatoryCredentialDecision, 'REGULATORY_CREDENTIAL_REGISTRATION');
  const held = { faces: new Set<string>(), decisions: new Set([deliveryHandoverConfirmationDecision]) };
  equal(mayMakeDecision(held, deliveryHandoverConfirmationDecision), true);
  equal(mayMakeDecision(held, authorizedRerouteDecision), false);
  equal(hiddenDecisionHint('确认', '交付交接确认'), '确认入口只对持交付交接确认授予的操作者显示。');
  // 授予名与动作同名时不念两遍，授予名带不带引号都一样。
  equal(hiddenDecisionHint('标记申报已线下递交', '标记申报已线下递交'), '标记申报已线下递交入口只对持这项授予的操作者显示。');
  equal(hiddenDecisionHint('登记争议', '「登记争议」'), '登记争议入口只对持这项授予的操作者显示。');
});

function withGates(grants: string[], decisions: string[], entries: unknown[]) {
  return heldGrantsOf({ kind: 'outcome', status: 200, body: { outcome: 'OPERATOR_GRANTS_RESOLVED', grants, decisions, entries } as OperatorGrantsResponseBody });
}

const synGates = [
  { path: '/settlement-charge-confirmations', grant: 'OPERATION_DECISION', decisions: ['CHARGE_CONFIRMATION'] },
  { path: '/settlement-supplier-bill-audits', grant: 'OPERATION_DECISION', decisions: ['SUPPLIER_BILL_AUDIT', 'SUPPLIER_BILL_DISPUTE_DECISION'] },
  { path: '/commercial-business-parties/{partyId}/revisions', grant: 'REGISTRY_CONFIGURATION_WRITE', decisions: [] },
];

test('写口按端点表对照收起：运营决定看种类、持任一种即摆，其余看能力面', () => {
  const reader = withGates(['MASTER_DATA_AND_OPERATIONS_READ'], [], synGates);
  equal(mayCallEntry(reader, '/settlement-charge-confirmations'), false);
  equal(mayCallEntry(reader, '/settlement-supplier-bill-audits'), false);
  equal(mayCallEntry(reader, '/commercial-business-parties/SYN-PARTY-01/revisions'), false);
  const auditor = withGates(['MASTER_DATA_AND_OPERATIONS_READ', 'OPERATION_DECISION'], ['SUPPLIER_BILL_DISPUTE_DECISION'], synGates);
  equal(mayCallEntry(auditor, '/settlement-supplier-bill-audits'), true);
  equal(mayCallEntry(auditor, '/settlement-charge-confirmations'), false);
  const writer = withGates(['REGISTRY_CONFIGURATION_WRITE'], [], synGates);
  equal(mayCallEntry(writer, '/commercial-business-parties/SYN-PARTY-01/revisions?x=1'), true);
  // 登记面的口串带方法词，照样认得出。
  equal(mayCallEntry(reader, 'POST /settlement-charge-confirmations'), false);
  equal(mayCallEntry(auditor, 'POST /settlement-supplier-bill-audits'), true);
});

test('不知道就照摆：没答出、答复没带对照、这一口不在对照里、对照行形状不对', () => {
  equal(mayCallEntry(undefined, '/settlement-charge-confirmations'), true);
  equal(mayCallEntry(heldGrantsOf(resolved(['MASTER_DATA_AND_OPERATIONS_READ'])), '/settlement-charge-confirmations'), true);
  const reader = withGates(['MASTER_DATA_AND_OPERATIONS_READ'], [], [...synGates, { path: 'syn-no-slash', grant: 'OPERATION_DECISION' }, null]);
  equal(mayCallEntry(reader, '/operator-grants'), true);
  equal(mayCallEntry(reader, 'syn-no-slash'), true);
  equal(entryGateFor(reader, '/commercial-business-parties//revisions'), undefined);
});

test('收起时那一句说到决定种类，几种之一用「或」连；不是运营决定的说到能力面', () => {
  const reader = withGates(['MASTER_DATA_AND_OPERATIONS_READ'], [], synGates);
  const label = (code: string) => ({ SUPPLIER_BILL_AUDIT: '审核应付', SUPPLIER_BILL_DISPUTE_DECISION: '应付争议', REGISTRY_CONFIGURATION_WRITE: '登记册配置写' })[code] ?? code;
  const audits = entryGateFor(reader, '/settlement-supplier-bill-audits');
  ok(audits);
  equal(hiddenEntryGateHint('审核这一行', audits, label), '审核这一行入口只对持审核应付或应付争议授予的操作者显示。');
  const revisions = entryGateFor(reader, '/commercial-business-parties/SYN-PARTY-01/revisions');
  ok(revisions);
  equal(hiddenEntryGateHint('改资料', revisions, label), '改资料入口只对持登记册配置写授予的操作者显示。');
});

test('一签里收起的几口按要的授予并成句，先后照原次序', () => {
  equal(
    groupedHiddenHints([
      { action: '建立清关单', grant: '立清关单' },
      { action: '登记申报资料已就绪', grant: '报关申报' },
      { action: '提交申报', grant: '报关申报' },
    ]).join('|'),
    '建立清关单入口只对持立清关单授予的操作者显示。|登记申报资料已就绪、提交申报入口只对持报关申报授予的操作者显示。',
  );
});

test('替客户录单只列看得见的客户；全部、点名、一笔没授各答各的，答复没带范围时照列', () => {
  const withVisibility = (customerVisibility: unknown) =>
    heldGrantsOf({ kind: 'outcome', status: 200, body: { outcome: 'OPERATOR_GRANTS_RESOLVED', grants: [], decisions: [], customerVisibility } as OperatorGrantsResponseBody });
  equal(mayActForCustomer(withVisibility({ all: true, accounts: [] }), 'SYN-ACCT-02'), true);
  const named = withVisibility({ all: false, accounts: ['SYN-ACCT-01'] });
  equal(mayActForCustomer(named, 'SYN-ACCT-01'), true);
  equal(mayActForCustomer(named, 'SYN-ACCT-02'), false);
  equal(mayActForCustomer(withVisibility({ all: false, accounts: [] }), 'SYN-ACCT-01'), false);
  equal(mayActForCustomer(withVisibility(undefined), 'SYN-ACCT-01'), true);
  equal(mayActForCustomer(withVisibility({ all: 'yes' }), 'SYN-ACCT-01'), true);
  equal(mayActForCustomer(undefined, 'SYN-ACCT-01'), true);
  // 空列表要说得出是没有还是看不见：只有明确答了一个客户都没授才算看不见。
  equal(seesNoCustomer(withVisibility({ all: false, accounts: [] })), true);
  equal(seesNoCustomer(named), false);
  equal(seesNoCustomer(withVisibility({ all: true, accounts: [] })), false);
  equal(seesNoCustomer(withVisibility(undefined)), false);
  equal(seesNoCustomer(undefined), false);
});
