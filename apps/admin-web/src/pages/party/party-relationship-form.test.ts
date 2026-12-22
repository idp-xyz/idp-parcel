import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { CustomerAccountRecord, PartyRelationshipRecord } from './api';
import { partyRoleLabels } from './presentation';
import {
  accountOwnerIn,
  defaultRelationshipScope,
  deliveryAuthorizationPrefill,
  deliveryCounterpartyAdvice,
  emptyPartyRelationshipDraft,
  partyRelationshipAmendable,
  partyRelationshipAmendIntro,
  partyRelationshipAmendPrefill,
  partyRelationshipApprovalPrefill,
  partyRelationshipFieldPaths,
  partyRelationshipGapSummary,
  partyRelationshipLocalProblems,
  partyRelationshipPayloadOf,
  partyRelationshipServerProblems,
  partyRelationshipSubmitGaps,
  partyRoleOptions,
  relationshipIdFor,
  withGeneratedRelationshipId,
  suggestedPartyRelationshipRevision,
  type PartyRelationshipDraft,
} from './party-relationship-form';

// 本文件钉的是关系表单只做编码层的事：修订号编成整数、各墙钟时刻换成 RFC 3339、**可缺键缺席而不是零值**——
// partyRelationshipDocument 用指针表达 effectiveEndsAt 与 approval 的缺席（缺终点即开区间、缺批准即候选关系），
// 空串或零时刻顶上去在服务端就是另一个意思。载荷不带 tenantId、各格不裁首尾空白，同 business-party-form。

function draft(over: Partial<PartyRelationshipDraft>): PartyRelationshipDraft {
  return {
    ...emptyPartyRelationshipDraft(),
    relationshipId: 'SYN-REL-AGENT-07',
    revision: '1',
    holder: 'SYN-PARTY-AGENT-07',
    counterparty: 'SYN-PARTY-SHIPPER-01',
    role: 'CARRIER_AGENT',
    scope: 'SYN-SCOPE-CN-01',
    basis: 'SYN-REL-BASIS-07',
    effectiveStartsAt: '2026-01-02T08:00',
    effectiveEndsAt: '',
    approved: false,
    approvalReference: '',
    approvedAt: '',
    ...over,
  };
}

// Covers: 全格齐（含终点与批准）→ relationships 一项；各时刻按时区换 UTC；approval 是嵌套对象；顶层无 tenantId。
test('全格草稿组成载荷：终点与批准都在、各时刻换 UTC、无租户格', () => {
  const payload = partyRelationshipPayloadOf(
    draft({
      effectiveEndsAt: '2026-12-31T08:00',
      approved: true,
      approvalReference: 'SYN-APPROVAL-07',
      approvedAt: '2026-01-01T08:00',
    }),
    'Asia/Shanghai',
  );
  deepEqual(payload, {
    relationships: [
      {
        relationshipId: 'SYN-REL-AGENT-07',
        revision: 1,
        holder: 'SYN-PARTY-AGENT-07',
        counterparty: 'SYN-PARTY-SHIPPER-01',
        role: 'CARRIER_AGENT',
        scope: 'SYN-SCOPE-CN-01',
        basis: 'SYN-REL-BASIS-07',
        effectiveStartsAt: '2026-01-02T00:00:00Z',
        effectiveEndsAt: '2026-12-31T00:00:00Z',
        approval: { reference: 'SYN-APPROVAL-07', approvedAt: '2026-01-01T00:00:00Z' },
      },
    ],
  });
  equal('tenantId' in payload, false);
});

// Covers: 终点留空 → effectiveEndsAt 键缺席（开区间）；不勾「已批准」→ approval 键缺席（候选关系），即便批准那几格里
// 残留着字——勾选框才是「有没有批准事实」的声明，残字不是。
test('可缺键缺席：终点留空即开区间、不勾已批准即候选关系', () => {
  const item = partyRelationshipPayloadOf(
    draft({ effectiveEndsAt: '', approved: false, approvalReference: 'SYN-APPROVAL-07', approvedAt: '2026-01-01T08:00' }),
    'UTC',
  ).relationships[0];
  equal('effectiveEndsAt' in item, false);
  equal('approval' in item, false);
  deepEqual(item, {
    relationshipId: 'SYN-REL-AGENT-07',
    revision: 1,
    holder: 'SYN-PARTY-AGENT-07',
    counterparty: 'SYN-PARTY-SHIPPER-01',
    role: 'CARRIER_AGENT',
    scope: 'SYN-SCOPE-CN-01',
    basis: 'SYN-REL-BASIS-07',
    effectiveStartsAt: '2026-01-02T08:00:00Z',
  });
});

// Covers: 勾了已批准而批准时刻留空 → approval 在场、只带 reference，approvedAt 缺席——载荷这层不替它补当前时刻；
// 这样的草稿由 partyRelationshipLocalProblems 拦在送之前。起点留空同理缺席。
test('勾了已批准但时刻留空：approval 只带引用，起点留空缺席', () => {
  const item = partyRelationshipPayloadOf(
    draft({ effectiveStartsAt: '', approved: true, approvalReference: 'SYN-APPROVAL-07', approvedAt: '' }),
    'UTC',
  ).relationships[0];
  equal('effectiveStartsAt' in item, false);
  deepEqual(item.approval, { reference: 'SYN-APPROVAL-07' });
});

// Covers: 首尾空白原样带、空串照送（含角色「未选」的空串——不在封闭集内由服务端点名，表单不预选）。
test('空白原样带、空串照送、角色未选照送空串', () => {
  const item = partyRelationshipPayloadOf(
    draft({ relationshipId: ' SYN-REL-AGENT-07 ', holder: '', role: '', scope: ' s ', basis: '' }),
    'UTC',
  ).relationships[0];
  equal(item.relationshipId, ' SYN-REL-AGENT-07 ');
  equal(item.holder, '');
  equal(item.role, '');
  equal(item.scope, ' s ');
  equal(item.basis, '');
  // 授权交付方以外的角色，合作范围空着就登缺省的那一句：这一格系统不拿来判断，不让人非填不可。
  for (const scope of ['', '   ']) {
    equal(partyRelationshipPayloadOf(draft({ role: 'SUPPLIER', scope }), 'UTC').relationships[0].scope, defaultRelationshipScope);
  }
  equal(defaultRelationshipScope, '全部业务');
});

// Covers: 本地只报编码层——修订号、各时刻换不出来时报在各自路径上；批准那两格只在勾了已批准时才判，空着不算；
// 角色未选、双方为空、区间倒置不在编码层里。必填空格由 partyRelationshipSubmitGaps 在点保存时另报。
test('本地只报编码层问题', () => {
  deepEqual(partyRelationshipLocalProblems(draft({}), 'UTC'), {});
  deepEqual(partyRelationshipLocalProblems(draft({ revision: '2.0' }), 'UTC'), {
    'relationships[0].revision': ['修订号要填正整数'],
  });
  deepEqual(partyRelationshipLocalProblems(draft({ effectiveStartsAt: 'soon' }), 'UTC'), {
    'relationships[0].effectiveStartsAt': ['生效起点要是可解析的日期时间'],
  });
  deepEqual(partyRelationshipLocalProblems(draft({ effectiveEndsAt: '2026-13-01T00:00' }), 'UTC'), {
    'relationships[0].effectiveEndsAt': ['生效终点要是可解析的日期时间'],
  });
  deepEqual(
    partyRelationshipLocalProblems(draft({ approved: true, approvalReference: 'r', approvedAt: 'never' }), 'UTC'),
    { 'relationships[0].approval.approvedAt': ['批准时刻要是可解析的日期时间'] },
  );
  deepEqual(partyRelationshipLocalProblems(draft({ approved: false, approvedAt: 'never' }), 'UTC'), {});
  deepEqual(partyRelationshipLocalProblems(draft({ approved: true, approvalReference: ' ', approvedAt: '' }), 'UTC'), {});
  // 批准单据留空时载荷取来源单据；表单自己要求明确填写，由 partyRelationshipSubmitGaps 在点保存时点名。
  equal(
    partyRelationshipPayloadOf(draft({ approved: true, approvalReference: ' ', approvedAt: '2026-01-02T00:00', basis: 'SYN-BASIS-9' }), 'UTC')
      .relationships[0].approval?.reference,
    'SYN-BASIS-9',
  );
  deepEqual(partyRelationshipLocalProblems(draft({ approved: false, approvalReference: '', approvedAt: '' }), 'UTC'), {});
  deepEqual(
    partyRelationshipLocalProblems(
      draft({ role: '', holder: '', counterparty: '', effectiveStartsAt: '2026-12-31T00:00', effectiveEndsAt: '2026-01-01T00:00' }),
      'UTC',
    ),
    {},
  );
});

// Covers: 票 16——选授权交付方时适用范围由「客户账户」「节点」两格拼成服务端认的那一种串，手填的 scope 残值不进
// 载荷；两格拼不出（账户空）是编码失败：scope 键缺席、问题报在 scope 路径上，表单不送。
test('授权交付方：适用范围由两格拼，拼不出不送', () => {
  const delivery = (over: Partial<PartyRelationshipDraft>) =>
    draft({ role: 'AUTHORIZED_DELIVERING_PARTY', scope: 'SYN-SCOPE-CN-01', ...over });

  equal(
    partyRelationshipPayloadOf(delivery({ scopeCustomerAccount: 'SYN-ACCOUNT-01' }), 'UTC').relationships[0].scope,
    'customerAccount=SYN-ACCOUNT-01',
  );
  const narrowed = delivery({ scopeCustomerAccount: 'A&B=C', scopeNode: 'N/1 2' });
  equal(partyRelationshipPayloadOf(narrowed, 'UTC').relationships[0].scope, 'customerAccount=A%26B%3DC&node=N%2F1+2');
  deepEqual(partyRelationshipLocalProblems(narrowed, 'UTC'), {});

  const missing = delivery({ scopeCustomerAccount: '', scopeNode: 'SYN-NODE-SHA-HUB' });
  equal('scope' in partyRelationshipPayloadOf(missing, 'UTC').relationships[0], false);
  deepEqual(partyRelationshipLocalProblems(missing, 'UTC'), {
    'relationships[0].scope': ['必填，写明替哪个客户账户送货'],
  });
});

// Covers: 其余角色照旧——scope 原样带，授权交付方那两格的残值既不进载荷也不报问题。
test('其余角色的适用范围照旧原样带', () => {
  const other = draft({ role: 'CUSTOMER', scope: ' SYN-SCOPE-CN-01 ', scopeCustomerAccount: '', scopeNode: ' ' });
  equal(partyRelationshipPayloadOf(other, 'UTC').relationships[0].scope, ' SYN-SCOPE-CN-01 ');
  deepEqual(partyRelationshipLocalProblems(other, 'UTC'), {});
});

// Covers: 建议修订号按 relationshipId 数关系册——在册取最新 + 1，不在册 / 列表 null / 标识空一律 1；按原串比不裁空白。
test('建议修订号取关系册最新修订加一，不在册或列表未取到为一', () => {
  const rows: PartyRelationshipRecord[] = [
    {
      tenantId: 'SYN-TENANT-01',
      relationshipId: 'SYN-REL-01',
      revision: 2,
      holderId: 'SYN-PARTY-AGENT-01',
      holderNameKnown: true,
      holderName: 'a',
      counterpartyId: 'SYN-PARTY-SHIPPER-01',
      counterpartyNameKnown: true,
      counterpartyName: 's',
      role: 'CARRIER_AGENT',
      scope: 'SYN-SCOPE-CN-01',
      basis: 'b',
      status: 'EFFECTIVE',
      effectiveStartsAt: '2026-01-02T00:00:00Z',
      registeredAt: '2026-01-02T00:00:00Z',
    },
  ];
  equal(suggestedPartyRelationshipRevision(rows, 'SYN-REL-01'), 3);
  equal(suggestedPartyRelationshipRevision(rows, 'SYN-REL-01 '), 1);
  equal(suggestedPartyRelationshipRevision(rows, 'SYN-REL-99'), 1);
  equal(suggestedPartyRelationshipRevision(rows, ''), 1);
  equal(suggestedPartyRelationshipRevision(null, 'SYN-REL-01'), 1);
});

// Covers: 角色下拉的选项只从 partyRoleLabels 派生——码是它的键、顺序同它，没有第二份封闭集写法；每项只显中文。
test('角色选项从 partyRoleLabels 派生', () => {
  const options = partyRoleOptions();
  deepEqual(
    options.map((option) => option.value),
    Object.keys(partyRoleLabels),
  );
  deepEqual(options[0], { value: 'CUSTOMER', label: '客户' });
  deepEqual(options[options.length - 1], { value: 'AUTHORIZED_DELIVERING_PARTY', label: '授权代送方' });
});

const scopeDetail = 'relationships[0].scope: party commercial: blank value: commercial scope reference';

// Covers: 点保存才报的必填空格——空表点出标了星号而留空的那些，填齐的草稿没有；合作范围不算必填（哪种角色都不报）；
// 勾了已确认的，批准依据与批准时间也要填。
test('点保存才报必填空格', () => {
  // 关系编号不在其内：没填由表单照双方与角色生成。
  deepEqual(Object.keys(partyRelationshipSubmitGaps(emptyPartyRelationshipDraft())), [
    'relationships[0].holder',
    'relationships[0].counterparty',
    'relationships[0].role',
    'relationships[0].basis',
    'relationships[0].effectiveStartsAt',
  ]);
  deepEqual(partyRelationshipSubmitGaps(draft({})), {});
  deepEqual(partyRelationshipSubmitGaps(draft({ scope: '   ' })), {});
  deepEqual(partyRelationshipSubmitGaps(draft({ role: 'AUTHORIZED_DELIVERING_PARTY', scope: '' })), {});
  deepEqual(Object.keys(partyRelationshipSubmitGaps(draft({ approved: true, approvalReference: ' ', approvedAt: '' }))), [
    'relationships[0].approval.reference',
    'relationships[0].approval.approvedAt',
  ]);
});

// Covers: 页脚按表单路径顺序点名，没有空格就没有这句话。
test('必填空格收成页脚一句', () => {
  equal(
    partyRelationshipGapSummary({
      'relationships[0].basis': ['必填，不能留空'],
      'relationships[0].scope': ['必填，不能留空'],
    }),
    '还有 2 项要填：合作范围、来源单据',
  );
  equal(partyRelationshipGapSummary({}), null);
});

// Covers: 服务端点名到合作范围时，原话挂回这一格；格子上已经有必填句就不再挂第二遍；人填上之后空值类原话撤下；
// 对不上路径的散文不挂到任何格子。
test('服务端点名的原话挂回格子', () => {
  deepEqual(partyRelationshipServerProblems(scopeDetail, draft({ scope: '' }), {}), {
    'relationships[0].scope': ['party commercial: blank value: commercial scope reference'],
  });
  deepEqual(
    partyRelationshipServerProblems(scopeDetail, draft({ scope: '' }), {
      'relationships[0].scope': ['必填，不能留空'],
    }),
    {},
  );
  deepEqual(partyRelationshipServerProblems(scopeDetail, draft({ scope: '全部业务' }), {}), {});
  deepEqual(partyRelationshipServerProblems('tenantId must not be carried', draft({}), {}), {});
  deepEqual(
    partyRelationshipServerProblems('relationships[0].effectiveStartsAt/effectiveEndsAt: 终点早于起点', draft({}), {}),
    {
      'relationships[0].effectiveStartsAt': ['终点早于起点'],
      'relationships[0].effectiveEndsAt': ['终点早于起点'],
    },
  );
});

// Covers: 认领的路径表与 partyRelationshipDocument 的键（含嵌套的 approval 各格）一一对应。
test('认领的路径表', () => {
  deepEqual([...partyRelationshipFieldPaths], [
    'relationships[0].relationshipId',
    'relationships[0].revision',
    'relationships[0].holder',
    'relationships[0].counterparty',
    'relationships[0].role',
    'relationships[0].scope',
    'relationships[0].basis',
    'relationships[0].effectiveStartsAt',
    'relationships[0].effectiveEndsAt',
    'relationships[0].approval.reference',
    'relationships[0].approval.approvedAt',
  ]);
});

// Covers: 批准一段待确认的关系——册上那一笔原样带进表单并勾上已批准，时刻换成操作者时区的墙钟、送出时回到同一秒；
// 加上批准两格后组出的载荷与册上内容逐格相同，只多了批准。更新序号不带，由表单算。授权交付方的范围拆回两格。
test('批准预填：照册带出各格、勾上已批准，往返不改内容', () => {
  const row: PartyRelationshipRecord = {
    tenantId: 'SYN-TENANT-01',
    relationshipId: 'SYN-REL-BROKER-01',
    revision: 1,
    holderId: 'SYN-PARTY-BROKER-01',
    holderNameKnown: true,
    holderName: 'b',
    counterpartyId: 'SYN-PARTY-OURS-01',
    counterpartyNameKnown: true,
    counterpartyName: 'o',
    role: 'SUPPLIER',
    scope: '上海口岸出口报关',
    basis: 'SYN-REL-BASIS-BROKER',
    status: 'CANDIDATE',
    effectiveStartsAt: '2026-01-02T16:00:00Z',
    effectiveEndsAt: '2026-12-31T15:59:59Z',
    registeredAt: '2026-01-03T00:00:00Z',
  };
  const prefill = partyRelationshipApprovalPrefill(row, 'Asia/Shanghai');
  deepEqual(prefill, {
    relationshipId: 'SYN-REL-BROKER-01',
    holder: 'SYN-PARTY-BROKER-01',
    counterparty: 'SYN-PARTY-OURS-01',
    role: 'SUPPLIER',
    scope: '上海口岸出口报关',
    basis: 'SYN-REL-BASIS-BROKER',
    effectiveStartsAt: '2026-01-03T00:00:00',
    effectiveEndsAt: '2026-12-31T23:59:59',
    approved: true,
  });
  const payload = partyRelationshipPayloadOf(
    { ...emptyPartyRelationshipDraft(), ...prefill, revision: '2', approvalReference: 'SYN-APPROVAL-01', approvedAt: '2026-01-02T10:00' },
    'Asia/Shanghai',
  );
  deepEqual(payload.relationships[0], {
    relationshipId: row.relationshipId,
    holder: row.holderId,
    counterparty: row.counterpartyId,
    role: row.role,
    basis: row.basis,
    scope: row.scope,
    revision: 2,
    effectiveStartsAt: row.effectiveStartsAt,
    effectiveEndsAt: row.effectiveEndsAt,
    approval: { reference: 'SYN-APPROVAL-01', approvedAt: '2026-01-02T02:00:00Z' },
  });

  const open = partyRelationshipApprovalPrefill({ ...row, effectiveEndsAt: undefined }, 'Asia/Shanghai');
  equal(open.effectiveEndsAt, '');
  const delivery = partyRelationshipApprovalPrefill(
    { ...row, role: 'AUTHORIZED_DELIVERING_PARTY', scope: 'customerAccount=SYN-ACCOUNT-01&node=SYN-NODE-SIN' },
    'Asia/Shanghai',
  );
  deepEqual([delivery.scopeCustomerAccount, delivery.scopeNode], ['SYN-ACCOUNT-01', 'SYN-NODE-SIN']);
});

// Covers: 关系编号照三样拼；同样三样登过就接 -2，-2 也登过接 -3。没填编号而三样齐了才生成；人起了编号、或三样缺一都原样。
test('关系编号照双方与角色生成，撞上就接序号', () => {
  equal(relationshipIdFor('SYN-P-1', 'SUPPLIER', 'SYN-LE-01', []), 'REL-SYN-P-1-SUPPLIER-SYN-LE-01');
  equal(relationshipIdFor('SYN-P-1', 'SUPPLIER', 'SYN-LE-01', ['REL-SYN-P-1-SUPPLIER-SYN-LE-01']), 'REL-SYN-P-1-SUPPLIER-SYN-LE-01-2');
  equal(
    relationshipIdFor('SYN-P-1', 'SUPPLIER', 'SYN-LE-01', ['REL-SYN-P-1-SUPPLIER-SYN-LE-01', 'REL-SYN-P-1-SUPPLIER-SYN-LE-01-2']),
    'REL-SYN-P-1-SUPPLIER-SYN-LE-01-3',
  );
  const blank = draft({ relationshipId: '', holder: 'SYN-P-1', role: 'SUPPLIER', counterparty: 'SYN-LE-01' });
  equal(withGeneratedRelationshipId(blank, []).relationshipId, 'REL-SYN-P-1-SUPPLIER-SYN-LE-01');
  equal(withGeneratedRelationshipId({ ...blank, relationshipId: 'SYN-OWN' }, []).relationshipId, 'SYN-OWN');
  equal(withGeneratedRelationshipId({ ...blank, role: '' }, []).relationshipId, '');
});

// Covers: 送货交接单带来的预填——送货的单位担任授权交付方，范围收到那个客户账户与开单网点，开始时间是开单时间（换成操作者
// 时区的墙钟），不是此刻：授权判断问的是开单那一刻。相对方不带。带着这份预填拼出的载荷，开始时刻往返回到同一秒、范围是
// 服务端认的那一种拼法。
test('授权预填：角色、范围与开始时间照交接单带，开始时刻往返同一秒，不带相对方', () => {
  const preset = { deliveringParty: 'SYN-PARTY-DELIVERER-01', customerAccount: 'SYN-ACCOUNT-01', node: 'SYN-NODE-01', since: '2026-10-20T11:00:05Z' };
  const prefill = deliveryAuthorizationPrefill(preset, 'Asia/Shanghai');
  deepEqual(prefill, {
    holder: 'SYN-PARTY-DELIVERER-01',
    role: 'AUTHORIZED_DELIVERING_PARTY',
    scopeCustomerAccount: 'SYN-ACCOUNT-01',
    scopeNode: 'SYN-NODE-01',
    effectiveStartsAt: '2026-10-20T19:00:05',
  });
  const payload = partyRelationshipPayloadOf(
    { ...draft({}), ...prefill, counterparty: 'SYN-PARTY-SHIPPER-01', approved: true, approvedAt: '2026-10-21T09:00' },
    'Asia/Shanghai',
  );
  equal(payload.relationships[0].effectiveStartsAt, '2026-10-20T11:00:05Z');
  equal(payload.relationships[0].scope, 'customerAccount=SYN-ACCOUNT-01&node=SYN-NODE-01');
  // 开单时间没带：不动开始时间那一格，表单照旧预填此刻。
  equal('effectiveStartsAt' in deliveryAuthorizationPrefill({ ...preset, since: '' }, 'Asia/Shanghai'), false);
});

// Covers: 授权交付方的对方要对上客户账户所属的单位——对方空着就填（fill），填了别家就提醒（mismatch），对上了、账户查不到、
// 或角色不是授权交付方都不说话。账户按编码逐字找，名称册上没答就只有编码。
test('授权交付方的对方：按账户所属单位，空着填、对不上提醒、别的角色不管', () => {
  const account = (over: Partial<CustomerAccountRecord>): CustomerAccountRecord =>
    ({ accountId: 'SYN-ACCOUNT-01', customerPartyId: 'SYN-PARTY-SHIPPER-01', customerPartyName: '合成货主一', customerPartyNameKnown: true, ...over }) as CustomerAccountRecord;
  const accounts = [account({}), account({ accountId: 'SYN-ACCOUNT-02', customerPartyId: 'SYN-PARTY-SHIPPER-02', customerPartyNameKnown: false })];
  deepEqual(accountOwnerIn(accounts, 'SYN-ACCOUNT-01'), { partyId: 'SYN-PARTY-SHIPPER-01', name: '合成货主一' });
  deepEqual(accountOwnerIn(accounts, 'SYN-ACCOUNT-02'), { partyId: 'SYN-PARTY-SHIPPER-02', name: null });
  equal(accountOwnerIn(accounts, 'SYN-ACCOUNT-01 '), null);
  equal(accountOwnerIn(accounts, 'SYN-ACCOUNT-09'), null);

  const owner = accountOwnerIn(accounts, 'SYN-ACCOUNT-01');
  const delivering = { role: 'AUTHORIZED_DELIVERING_PARTY' };
  equal(deliveryCounterpartyAdvice({ ...delivering, counterparty: '' }, owner), 'fill');
  equal(deliveryCounterpartyAdvice({ ...delivering, counterparty: 'SYN-PARTY-SHIPPER-02' }, owner), 'mismatch');
  equal(deliveryCounterpartyAdvice({ ...delivering, counterparty: 'SYN-PARTY-SHIPPER-01' }, owner), null);
  equal(deliveryCounterpartyAdvice({ ...delivering, counterparty: '' }, null), null);
  equal(deliveryCounterpartyAdvice({ role: 'SUPPLIER', counterparty: '' }, owner), null);
});

// Covers: 「修改」只给生效中的关系——待确认的走批准，已结束的（撤销、到期、被替代）不再收新修订。带进表单的内容与批准同一份：
// 各格照册带出、勾着立即生效；改了结束时间再送，载荷是同一个关系编号的一笔带批准的更新，起点往返同一秒、终点是新填的。
// 说明里写清哪几样不能改，授权代送方多一样授权范围。
test('修改：只给生效中的，内容照册带出，改了结束时间送的是同一编号带批准的更新', () => {
  for (const status of ['CANDIDATE', 'REVOKED', 'EXPIRED', 'SUPERSEDED']) equal(partyRelationshipAmendable({ status }), false, status);
  equal(partyRelationshipAmendable({ status: 'EFFECTIVE' }), true);

  const row = {
    tenantId: 'SYN-TENANT-01',
    relationshipId: 'SYN-REL-AGENT-07',
    revision: 2,
    holderId: 'SYN-PARTY-AGENT-07',
    counterpartyId: 'SYN-PARTY-SHIPPER-01',
    role: 'SUPPLIER',
    scope: '华东出口',
    basis: 'SYN-REL-BASIS-07',
    status: 'EFFECTIVE',
    effectiveStartsAt: '2026-01-02T00:00:05Z',
    registeredAt: '2026-01-02T00:00:00Z',
  } as PartyRelationshipRecord;
  const prefill = partyRelationshipAmendPrefill(row, 'Asia/Shanghai');
  deepEqual(prefill, partyRelationshipApprovalPrefill(row, 'Asia/Shanghai'));
  equal(prefill.approved, true);
  equal(prefill.effectiveEndsAt, '');

  const payload = partyRelationshipPayloadOf(
    { ...emptyPartyRelationshipDraft(), ...prefill, revision: '3', effectiveEndsAt: '2027-01-01T00:00', basis: 'SYN-AMEND-01', approvedAt: '2026-12-15T10:00' },
    'Asia/Shanghai',
  );
  const sent = payload.relationships[0];
  equal(sent.relationshipId, 'SYN-REL-AGENT-07');
  equal(sent.revision, 3);
  equal(sent.holder, 'SYN-PARTY-AGENT-07');
  equal(sent.role, 'SUPPLIER');
  equal(sent.scope, '华东出口');
  equal(sent.effectiveStartsAt, '2026-01-02T00:00:05Z');
  equal(sent.effectiveEndsAt, '2026-12-31T16:00:00Z');
  // 批准单据没另填，取这次修改的来源单据：这一版是凭它定下的。
  deepEqual(sent.approval, { reference: 'SYN-AMEND-01', approvedAt: '2026-12-15T02:00:00Z' });

  ok(partyRelationshipAmendIntro('SUPPLIER').includes('合作范围'));
  ok(partyRelationshipAmendIntro('SUPPLIER').includes('不能改'));
  ok(partyRelationshipAmendIntro('AUTHORIZED_DELIVERING_PARTY').includes('客户账户与网点'));
  equal(partyRelationshipAmendIntro('AUTHORIZED_DELIVERING_PARTY').includes('、合作范围'), false);
});
