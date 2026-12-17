import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { CustomerServiceRuleRecord } from './api';
import {
  customerServiceRuleDraftFromRecord,
  emptyClaimDeadlineDraft,
  emptyMinimumMaterialsDraft,
  emptyServiceRuleDraft,
  serviceRuleCodesOf,
  serviceRuleEmptyTableNote,
  serviceRuleFieldPaths,
  serviceRuleLocalProblems,
  serviceRulePayloadOf,
  serviceRuleTightenOnlyNote,
  withClaimDeadlineRowAdded,
  withClaimDeadlineRowPatched,
  withClaimDeadlineRowRemoved,
  withLossDeadlineRowAdded,
  withClaimCompensationRowAdded,
  withClaimCompensationRowPatched,
  withClaimCompensationRowRemoved,
  withMinimumMaterialsRowAdded,
  withMinimumMaterialsRowPatched,
  withMinimumMaterialsRowRemoved,
  type ServiceRuleDraft,
} from './customer-service-rule-form';
import { claimCompensationPayloadOf, emptyClaimCompensationDraft, type ClaimCompensationDraft } from './claim-compensation-form';

// 票 admin-write-faces/18：客户服务规则逐字段表单的纯逻辑。钉的是「草稿 → 载荷」这一步与它对公共半边
// （publication-draft-flow）的两个承诺：载荷形状逐格镜像 Go 的 CommercialPublicationPayload.customerServiceRule
// （适用对象两键恰一 + 父行两格 + 几张子表逐行，键名照批文），表单认领的 JSON 路径覆盖它自己能产出的每一条键
// （子表按行展开、材料清单按项展开）；外加「适用对象二选一控件」「期限种类只吃服务端词表」「两张子表可加行」三条选形。

const filled: ServiceRuleDraft = {
  objectId: ' SYN-CSR-01 ',
  version: 'v2',
  scope: 'SYN-SCOPE-01',
  effectiveStartsAt: '2026-10-01T00:00',
  effectiveEndsAt: '',
  appliesTo: 'serviceProduct',
  appliesToId: ' SYN-PRODUCT-01 ',
  responsible: 'operator-1 ',
  ruleScope: ' SYN-SCOPE-01',
  claimDeadlines: [
    { kind: 'CONCLUSION_REVIEW', claimKind: '', startEvent: ' event-conclusion-notified ', days: ' 15 ', calendar: 'calendar-cn' },
    { kind: 'FIRST_CLAIM', claimKind: '', startEvent: 'event-delivered', days: '30', calendar: ' calendar-cn ' },
  ],
  minimumMaterials: [
    { claimKind: ' claim-loss ', materials: ' material-photo \n\n material-invoice\n' },
  ],
  claimCompensations: [],
};

const scaleOf = (currency: string) => ({ USD: 2, JPY: 0 })[currency];

const goodsRow: ClaimCompensationDraft = {
  claimKind: ' LOSS ',
  basis: 'DECLARED_VALUE',
  ratio: ' 87.5 ',
  currency: 'USD',
  deductible: '',
  parcelCap: '1,100.00',
  kilogramCap: '20',
  freightRefund: '100',
};

// 时刻格是日期时间控件交出的本地墙钟，按显示时区换成 UTC（票 party-commercial-uiux/10）：上海当天零点是前一天 16 点 UTC。
test('草稿组成载荷：kind 固定 CUSTOMER_SERVICE_RULE，适用对象同一个值送进正文与壳上的指名引用，各格去首尾空白，期限行管全部类型时四键 days 是整数，材料一行一项，本地墙钟按显示时区换成 UTC', () => {
  deepEqual(serviceRulePayloadOf(filled, 'Asia/Shanghai'), {
    kind: 'CUSTOMER_SERVICE_RULE',
    objectId: 'SYN-CSR-01',
    version: 'v2',
    scope: 'SYN-SCOPE-01',
    effectiveStartsAt: '2026-09-30T16:00:00Z',
    references: { SERVICE_PRODUCT: 'SYN-PRODUCT-01' },
    customerServiceRule: {
      serviceProduct: 'SYN-PRODUCT-01',
      responsible: 'operator-1',
      scope: 'SYN-SCOPE-01',
      claimDeadlines: [
        { kind: 'CONCLUSION_REVIEW', startEvent: 'event-conclusion-notified', days: 15, calendar: 'calendar-cn' },
        { kind: 'FIRST_CLAIM', startEvent: 'event-delivered', days: 30, calendar: 'calendar-cn' },
      ],
      minimumMaterials: [{ claimKind: 'claim-loss', materials: ['material-photo', 'material-invoice'] }],
    },
  });
});

// 适用对象恰一由服务端裁（票 18）：表单只把二选一控件的取值折成两键之一。选客户合同即 customerContract + 壳上
// CUSTOMER_CONTRACT；未选即两键都缺席、壳上不带引用——服务端点名 customerServiceRule.applicability；选了却没填标识，
// 正文键在场为空串（服务端同样答 applicability），壳上不带一个空引用。
test('适用对象：选合同送 customerContract 与壳上 CUSTOMER_CONTRACT；未选两键皆缺席；选了没填标识只送空串不送壳引用', () => {
  const contract = serviceRulePayloadOf({ ...filled, appliesTo: 'customerContract', appliesToId: 'SYN-CONTRACT-01' });
  equal(contract.customerServiceRule!.customerContract, 'SYN-CONTRACT-01');
  ok(!('serviceProduct' in contract.customerServiceRule!));
  deepEqual(contract.references, { CUSTOMER_CONTRACT: 'SYN-CONTRACT-01' });

  const unchosen = serviceRulePayloadOf({ ...filled, appliesTo: '' });
  ok(!('serviceProduct' in unchosen.customerServiceRule!));
  ok(!('customerContract' in unchosen.customerServiceRule!));
  ok(!('references' in unchosen));

  const blank = serviceRulePayloadOf({ ...filled, appliesToId: '  ' });
  equal(blank.customerServiceRule!.serviceProduct, '');
  ok('serviceProduct' in blank.customerServiceRule!);
  ok(!('references' in blank));
});

// 服务端按键在场与否分辨「没有上界」；几张表零行仍各送 `[]`——「几张表合起来至少一行」是跨行的门，由构造门答，表单不拦；
// 行序原样送，文档按种类序 / 索赔类型序归一是服务端规范化的事（换行序摘要不变由 Go 侧测试钉）。
test('区间上界留空即键缺席；几张表零行仍送空数组；行序原样送', () => {
  const payload = serviceRulePayloadOf({ ...filled, claimDeadlines: [], minimumMaterials: [] });
  ok(!('effectiveEndsAt' in payload));
  deepEqual(payload.customerServiceRule!.claimDeadlines, []);
  deepEqual(payload.customerServiceRule!.minimumMaterials, []);
  ok('claimDeadlines' in payload.customerServiceRule! && 'minimumMaterials' in payload.customerServiceRule!);

  const bounded = serviceRulePayloadOf({ ...filled, effectiveEndsAt: '2027-01-01T00:00' }, 'Asia/Shanghai');
  equal(bounded.effectiveEndsAt, '2026-12-31T16:00:00Z');

  deepEqual(
    serviceRulePayloadOf(filled).customerServiceRule!.claimDeadlines.map((row) => row.kind),
    ['CONCLUSION_REVIEW', 'FIRST_CLAIM'],
  );
});

// 期限种类的码原样送（只去空白）：未选是空串而不是缺键，服务端点名那一格；表单不改大小写、不查表——改了就是本地在裁。
// 起算事件、日历、索赔类型是开放引用，同样原样送。
test('未选的期限种类是空串而不是缺键；码与引用只去空白不改写', () => {
  const payload = serviceRulePayloadOf({
    ...filled,
    claimDeadlines: [{ ...filled.claimDeadlines[0], kind: '', startEvent: ' Event-X ' }],
  });
  equal(payload.customerServiceRule!.claimDeadlines[0].kind, '');
  ok('kind' in payload.customerServiceRule!.claimDeadlines[0]);
  equal(payload.customerServiceRule!.claimDeadlines[0].startEvent, 'Event-X');
});

// 时长是整数格：空即缺席（服务端把缺席读成 0、点名 .days），编不进 JSON 整数的文本也缺席且记进本地问题——那不是替
// 服务端判，是根本组不出那份载荷（判据同 pre-acceptance-financial-control-policy-form 的顺序格）。零与负数照发，让服务端说「须为正」。
test('时长留空即键缺席；非整数文本缺席并记进本地问题；零与负数照发', () => {
  const draft: ServiceRuleDraft = {
    ...filled,
    claimDeadlines: [
      { ...filled.claimDeadlines[0], days: '' },
      { ...filled.claimDeadlines[1], days: '1.5' },
      { ...emptyClaimDeadlineDraft(), days: 'thirty' },
      { ...emptyClaimDeadlineDraft(), days: '0' },
      { ...emptyClaimDeadlineDraft(), days: '-3' },
    ],
  };
  const rows = serviceRulePayloadOf(draft).customerServiceRule!.claimDeadlines;
  ok(!('days' in rows[0]));
  ok(!('days' in rows[1]));
  ok(!('days' in rows[2]));
  equal(rows[3].days, 0);
  equal(rows[4].days, -3);

  deepEqual(Object.keys(serviceRuleLocalProblems(draft)).sort(), [
    'customerServiceRule.claimDeadlines[1].days',
    'customerServiceRule.claimDeadlines[2].days',
  ]);
  deepEqual(serviceRuleLocalProblems(filled), {});
});

// 票 party-commercial-uiux/10：时刻格换不成时刻是本地问题，落在那一格路径上，挡住预览；空着不是——空着照送由服务端点名。
test('时刻格换不成时刻才是本地问题，落在该格路径上', () => {
  deepEqual(serviceRuleLocalProblems({ ...filled, effectiveStartsAt: '2026-10-01', effectiveEndsAt: 'tomorrow' }, 'Asia/Shanghai'), {
    effectiveStartsAt: ['时间格式不对，请用日期时间选择器重新选'],
    effectiveEndsAt: ['时间格式不对，请用日期时间选择器重新选'],
  });
  deepEqual(serviceRuleLocalProblems(filled, 'Asia/Shanghai'), {});
  deepEqual(serviceRuleLocalProblems(emptyServiceRuleDraft(), 'Asia/Shanghai'), {});
});

// 材料清单是多行文本、一行一项：空行不是项，各项去首尾空白；重复的项照发——「至少一项且不重复」由 NewMinimumMaterialsRule 答。
test('材料清单一行一项：空行不算项、各项去空白、重复照发；全空即空清单', () => {
  const payload = serviceRulePayloadOf({
    ...filled,
    minimumMaterials: [
      { claimKind: 'claim-a', materials: 'material-photo\nmaterial-photo\n  \nmaterial-invoice' },
      { claimKind: 'claim-b', materials: '\n  \n' },
    ],
  });
  deepEqual(payload.customerServiceRule!.minimumMaterials[0].materials, ['material-photo', 'material-photo', 'material-invoice']);
  deepEqual(payload.customerServiceRule!.minimumMaterials[1].materials, []);
});

// 伞票 07 硬句：表单不算摘要、不收也不送批准人；租户与录入者由操作者信封给。本册特有：只发布 PC 这一侧的正文——
// 载荷里除本册一格外没有别册的正文键。
test('载荷里没有身份、没有摘要，正文只有本册一格', () => {
  const payload = serviceRulePayloadOf(filled);
  const text = JSON.stringify(payload);
  for (const forbidden of ['tenant', 'submitter', 'approver', 'contentDigest', 'approval', 'canonicalization']) {
    ok(!text.includes(`"${forbidden}`), `载荷不该带 ${forbidden}`);
  }
  const bodyKeys = Object.keys(payload).filter(
    (key) => !['kind', 'objectId', 'version', 'scope', 'effectiveStartsAt', 'effectiveEndsAt', 'references'].includes(key),
  );
  deepEqual(bodyKeys, ['customerServiceRule']);
});

// 公共半边把服务端点名、表单没认领的路径单列为「未认领」。表单自己能产出的每一条键都必须已认领，两张子表按行展开、
// 材料按项展开；反向只许多认领三样：行本身（服务端在各格立得住而行拼不成时点名整行）与 applicability 一格（两键恰一
// 由服务端判成这一格的问题，载荷里没有这个键）。
test('表单认领的 JSON 路径覆盖载荷能产出的每一条键；多认领的只有行本身、applicability 与留成全部类型的索赔类型', () => {
  const draft: ServiceRuleDraft = {
    ...filled,
    effectiveEndsAt: '2027-01-01T00:00',
    minimumMaterials: [...filled.minimumMaterials, { claimKind: 'claim-damage', materials: 'material-photo' }],
  };
  const payload = serviceRulePayloadOf(draft);
  const produced: string[] = [];
  const walk = (prefix: string, value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(`${prefix}[${index}]`, item));
    } else if (value !== null && typeof value === 'object') {
      for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
        walk(prefix === '' ? key : `${prefix}.${key}`, nested);
      }
    } else {
      produced.push(prefix);
    }
  };
  for (const [key, value] of Object.entries(payload)) {
    if (key === 'kind') continue;
    walk(key, value);
  }
  const claimed = serviceRuleFieldPaths(draft);
  for (const path of produced) {
    ok(claimed.includes(path), `路径 ${path} 未被表单认领`);
  }
  deepEqual(
    claimed.filter((path) => !produced.includes(path)),
    [
      'customerServiceRule.applicability',
      'customerServiceRule.claimDeadlines[0]',
      'customerServiceRule.claimDeadlines[1]',
      'customerServiceRule.claimDeadlines[1].claimKind',
      'customerServiceRule.minimumMaterials[0]',
      'customerServiceRule.minimumMaterials[1]',
    ],
  );
  // 认领表随控件与行数走：选合同即认领合同那两条、不再认领产品那两条；删一行少一组路径。
  const contract = serviceRuleFieldPaths({ ...draft, appliesTo: 'customerContract' });
  ok(contract.includes('references.CUSTOMER_CONTRACT') && contract.includes('customerServiceRule.customerContract'));
  ok(!contract.includes('references.SERVICE_PRODUCT') && !contract.includes('customerServiceRule.serviceProduct'));
  ok(!serviceRuleFieldPaths({ ...draft, claimDeadlines: [draft.claimDeadlines[0]] }).some((path) => path.includes('claimDeadlines[1]')));
});

// 期限种类下拉只吃服务端词表（票 20：一口按 kind 答各册正文的封闭集，集合名就是载荷里那格的键名）：本文件不内置
// FIRST_CLAIM / MATERIAL_SUPPLEMENT / CONCLUSION_REVIEW，只按名取集；没有那一集就是没有，表单据此显占位、不自造码。
test('从词表答复里按名取一集的码；缺席交回 null 而不是空数组', () => {
  const sets = [{ name: 'kind', codes: ['FIRST_CLAIM', 'MATERIAL_SUPPLEMENT', 'CONCLUSION_REVIEW'] }];
  deepEqual(serviceRuleCodesOf(sets, 'kind'), ['FIRST_CLAIM', 'MATERIAL_SUPPLEMENT', 'CONCLUSION_REVIEW']);
  equal(serviceRuleCodesOf(sets, 'startEvent'), null);
  equal(serviceRuleCodesOf([], 'kind'), null);
  deepEqual(serviceRuleCodesOf([{ name: 'kind', codes: [] }], 'kind'), []);
});

test('两张表各自加行、删行、改行：加行追加一行空行，删行按下标，改行只动那一行', () => {
  const added = withClaimDeadlineRowAdded(filled);
  equal(added.claimDeadlines.length, 3);
  deepEqual(added.claimDeadlines[2], emptyClaimDeadlineDraft());
  deepEqual(added.minimumMaterials, filled.minimumMaterials);

  const removed = withClaimDeadlineRowRemoved(filled, 0);
  deepEqual(removed.claimDeadlines, [filled.claimDeadlines[1]]);
  deepEqual(withClaimDeadlineRowRemoved(filled, 5).claimDeadlines, filled.claimDeadlines);

  const patched = withClaimDeadlineRowPatched(filled, 1, { days: '45' });
  equal(patched.claimDeadlines[1].days, '45');
  equal(patched.claimDeadlines[1].kind, 'FIRST_CLAIM');
  deepEqual(patched.claimDeadlines[0], filled.claimDeadlines[0]);

  const materialsAdded = withMinimumMaterialsRowAdded(filled);
  equal(materialsAdded.minimumMaterials.length, 2);
  deepEqual(materialsAdded.minimumMaterials[1], emptyMinimumMaterialsDraft());
  deepEqual(withMinimumMaterialsRowRemoved(filled, 0).minimumMaterials, []);
  const materialsPatched = withMinimumMaterialsRowPatched(filled, 0, { claimKind: 'claim-damage' });
  equal(materialsPatched.minimumMaterials[0].claimKind, 'claim-damage');
  equal(materialsPatched.minimumMaterials[0].materials, filled.minimumMaterials[0].materials);
  equal(materialsPatched.objectId, filled.objectId);
});

// 索赔类型只有首次索赔期限分：留成全部类型就不带键，点名一种才带；带着类型的别种期限也把这一格摆出来，好让人看见并去掉。
test('索赔类型：点名一种才进载荷；只在首次索赔期限那一行、或已经带着类型的行上认领', () => {
  const firstClaim = { kind: 'FIRST_CLAIM', claimKind: ' LOSS ', startEvent: 'S', days: '30', calendar: 'C' };
  const draft: ServiceRuleDraft = { ...filled, claimDeadlines: [firstClaim, { ...firstClaim, claimKind: '' }, { ...firstClaim, kind: 'CONCLUSION_REVIEW', claimKind: '' }] };
  const rows = serviceRulePayloadOf(draft).customerServiceRule!.claimDeadlines;
  equal(rows[0].claimKind, 'LOSS');
  ok(!('claimKind' in rows[1]));
  const paths = serviceRuleFieldPaths(draft);
  ok(paths.includes('customerServiceRule.claimDeadlines[1].claimKind'));
  ok(!paths.includes('customerServiceRule.claimDeadlines[2].claimKind'));
  const odd: ServiceRuleDraft = { ...draft, claimDeadlines: [{ ...firstClaim, kind: 'CONCLUSION_REVIEW' }] };
  ok(serviceRuleFieldPaths(odd).includes('customerServiceRule.claimDeadlines[0].claimKind'));
});

// 起算事件各种期限各有各的候选：换了种类还留着原来那一件，服务端会整行拒，人却要自己想明白为什么。
test('换期限种类：不属于新种类的起算事件与索赔类型跟着清掉；没换种类时别的格不动', () => {
  const delivered = 'REFCFG-1:visibility-exception/first-claim-start-events/DELIVERED@1';
  const requested = 'REFCFG-1:visibility-exception/material-supplement-start-events/SUPPLEMENT-REQUESTED@1';
  const row = { kind: 'FIRST_CLAIM', claimKind: 'LOSS', startEvent: delivered, days: '14', calendar: 'C' };
  const draft: ServiceRuleDraft = { ...filled, claimDeadlines: [row] };
  const patch = (change: Parameters<typeof withClaimDeadlineRowPatched>[2]) => withClaimDeadlineRowPatched(draft, 0, change).claimDeadlines[0];
  deepEqual(patch({ kind: 'MATERIAL_SUPPLEMENT' }), { ...row, kind: 'MATERIAL_SUPPLEMENT', claimKind: '', startEvent: '' });
  deepEqual(patch({ kind: 'MATERIAL_SUPPLEMENT', startEvent: requested }), { ...row, kind: 'MATERIAL_SUPPLEMENT', claimKind: '', startEvent: requested });
  deepEqual(patch({ kind: 'FIRST_CLAIM' }), row);
  deepEqual(patch({ days: '7' }), { ...row, days: '7' });
});

test('加一行照上一行的时区；给丢失单列一行插在那一行后面，起算事件与天数留着让人填', () => {
  const shanghai = 'NATURAL-DAYS:Asia/Shanghai';
  const general = { kind: 'FIRST_CLAIM', claimKind: '', startEvent: 'S', days: '14', calendar: shanghai };
  const review = { kind: 'CONCLUSION_REVIEW', claimKind: '', startEvent: 'R', days: '30', calendar: shanghai };
  const draft: ServiceRuleDraft = { ...filled, claimDeadlines: [general, review] };
  deepEqual(withClaimDeadlineRowAdded(draft).claimDeadlines[2], { ...emptyClaimDeadlineDraft(), calendar: shanghai });
  deepEqual(withLossDeadlineRowAdded(draft, 0).claimDeadlines, [
    general,
    { kind: 'FIRST_CLAIM', claimKind: 'LOSS', startEvent: '', days: '', calendar: shanghai },
    review,
  ]);
});

// 不预选、不给默认：适用对象二选一控件起始未选；几张表起始零行——无行是正文说出的真话，预开一行空行会替操作者预设
// 「这张表有内容」，删行才能表达空表。
test('空草稿：壳五格与父行三格全空，适用对象未选，几张表零行', () => {
  const draft = emptyServiceRuleDraft();
  equal(Object.keys(draft).length, 12);
  for (const [key, value] of Object.entries(draft)) {
    if (Array.isArray(value)) continue;
    equal(value, '', `${key} 不为空`);
  }
  deepEqual(draft.claimDeadlines, []);
  deepEqual(draft.minimumMaterials, []);
  deepEqual(draft.claimCompensations, []);
  equal(Object.keys(emptyClaimDeadlineDraft()).length, 5);
  equal(Object.keys(emptyMinimumMaterialsDraft()).length, 2);
});

// 票 customer-service-rule-contract-applicability/05 做什么 1（ADR-0176 决定二）：零行读作什么随适用对象——挂产品即未登记，
// 挂合同即继承同范围产品版；未选时两种都说。文案要与 VE 适配器的行为一致（票 04），不能把合同版的空表说成未登记。
test('零行提示随适用对象：挂产品答未登记、挂合同答继承产品版、未选两种都说', () => {
  const product = serviceRuleEmptyTableNote('serviceProduct');
  ok(product.includes('未登记'));
  ok(!product.includes('继承'));
  const contract = serviceRuleEmptyTableNote('customerContract');
  ok(contract.includes('继承'));
  ok(contract.includes('产品版也没有才按未登记处理'));
  const unchosen = serviceRuleEmptyTableNote('');
  ok(unchosen.includes('未登记') && unchosen.includes('继承'));
});

// 同票做什么 2（ADR-0176 决定三）：只收紧提示只在挂合同时显，并说明没有删减写法、系统不比对两版孰严（判断项 Q3）。
test('只收紧提示只对挂合同的版本显', () => {
  equal(serviceRuleTightenOnlyNote(''), null);
  equal(serviceRuleTightenOnlyNote('serviceProduct'), null);
  const note = serviceRuleTightenOnlyNote('customerContract');
  ok(note !== null && note.includes('只收紧') && note.includes('继承') && note.includes('不比对'));
  // 赔多少是谈成的价码，不在只收紧之列；这一句漏了，合同谈高了的上限会被人当成不许写。
  ok(note !== null && note.includes('可以比产品版多赔也可以少赔'));
});

test('赔付规则：百分数换成万分比、金额换成最小币单位，没填的格不送；零行时不送这一键', () => {
  const row = { claimKind: 'LOSS', basis: 'DECLARED_VALUE', ratioBasisPoints: 8750, currency: 'USD', parcelCapMinor: 110000, kilogramCapMinor: 2000, freightRefundBasisPoints: 10000 };
  deepEqual(serviceRulePayloadOf({ ...filled, claimCompensations: [goodsRow] }, 'UTC', scaleOf).customerServiceRule?.claimCompensations, [row]);
  ok(!('claimCompensations' in serviceRulePayloadOf(filled, 'UTC').customerServiceRule!));
});

// 改选不赔货值之后，先前填的比例与上限在屏上看不见了，也就不能跟着送出去。
test('赔付规则：不赔货值的行不带货值那几格，也不因为里面留着读不出的字被拦', () => {
  const row: ClaimCompensationDraft = { ...goodsRow, claimKind: '', basis: 'NO_GOODS_VALUE', parcelCap: '一百', freightRefund: '' };
  deepEqual(claimCompensationPayloadOf(row, scaleOf), { basis: 'NO_GOODS_VALUE' });
  const draft = { ...filled, claimCompensations: [row] };
  deepEqual(serviceRuleLocalProblems(draft, 'UTC', scaleOf), {});
  deepEqual(
    serviceRuleFieldPaths(draft).filter((path) => path.includes('claimCompensations')),
    ['', '.claimKind', '.basis', '.freightRefundBasisPoints'].map((cell) => `customerServiceRule.claimCompensations[0]${cell}`),
  );
});

test('赔付规则：换不成万分比或最小币单位的格拦在本地，说清楚怎么改', () => {
  const problems = (change: Partial<ClaimCompensationDraft>) =>
    serviceRuleLocalProblems({ ...filled, claimCompensations: [{ ...goodsRow, ...change }] }, 'UTC', scaleOf);
  const cell = (key: string) => `customerServiceRule.claimCompensations[0].${key}`;
  deepEqual(problems({}), {});
  deepEqual(problems({ ratio: '1/2', freightRefund: '12.345' }), {
    [cell('ratioBasisPoints')]: ['写百分数，例如 50 或 12.5；小数至多两位'],
    [cell('freightRefundBasisPoints')]: ['写百分数，例如 50 或 12.5；小数至多两位'],
  });
  deepEqual(problems({ currency: '', kilogramCap: '' }), { [cell('parcelCapMinor')]: ['先选币种'] });
  deepEqual(problems({ currency: 'JPY' }), { [cell('parcelCapMinor')]: ['写金额，这个币种没有小数'] });
  deepEqual(problems({ currency: 'XYZ', kilogramCap: '' }), { [cell('parcelCapMinor')]: ['这个币种的小数位还没读到，稍后再试'] });
});

test('赔付规则：加一行沿用上一行的币种，改一行、删一行不动别的行', () => {
  const two = withClaimCompensationRowAdded({ ...filled, claimCompensations: [goodsRow] });
  deepEqual(two.claimCompensations[1], { ...emptyClaimCompensationDraft(), currency: 'USD' });
  const patched = withClaimCompensationRowPatched(two, 1, { basis: 'PROVEN_VALUE' });
  equal(patched.claimCompensations[1].basis, 'PROVEN_VALUE');
  equal(patched.claimCompensations[0], goodsRow);
  deepEqual(withClaimCompensationRowRemoved(patched, 0).claimCompensations, [patched.claimCompensations[1]]);
});

// 记录上的数 → 输入框 → 载荷走一圈要回到原来的数；币种小数位没读到时写不成主单位，那样的字必须换不回去，不能当成一万一千元送出。
test('基于此版本预填：赔付规则还原成百分数与主单位金额，再组回载荷是同一行', () => {
  const row = { claimKind: 'LOSS', basis: 'DECLARED_VALUE', ratioBasisPoints: 8750, currency: 'USD', deductibleMinor: 500, parcelCapMinor: 110000, freightRefundBasisPoints: 10000 };
  const record: CustomerServiceRuleRecord = {
    ...recordShell,
    contentRegistered: true,
    content: {
      serviceProduct: 'SYN-PRODUCT-01',
      responsibleParty: 'operator-1',
      scope: 'SYN-SCOPE-RULE',
      registeredAt: '2026-01-01T00:00:00Z',
      claimDeadlines: [],
      minimumMaterials: [],
      claimCompensations: [row, { basis: 'NO_GOODS_VALUE', freightRefundBasisPoints: 0 }],
    },
  };
  const draft = customerServiceRuleDraftFromRecord(record, scaleOf);
  deepEqual(draft.claimCompensations, [
    { claimKind: 'LOSS', basis: 'DECLARED_VALUE', ratio: '87.5', currency: 'USD', deductible: '5.00', parcelCap: '1100.00', kilogramCap: '', freightRefund: '100' },
    { ...emptyClaimCompensationDraft(), basis: 'NO_GOODS_VALUE' },
  ]);
  deepEqual(serviceRulePayloadOf(draft, 'UTC', scaleOf).customerServiceRule?.claimCompensations, [row, { basis: 'NO_GOODS_VALUE' }]);
  const unread = customerServiceRuleDraftFromRecord(record, () => undefined);
  equal(unread.claimCompensations[0].parcelCap, '110000（最小币单位）');
  ok(Object.keys(serviceRuleLocalProblems(unread, 'UTC', scaleOf)).includes('customerServiceRule.claimCompensations[0].parcelCapMinor'));
});

const recordShell = {
  objectId: 'SYN-CSR-01',
  version: 'v1',
  scope: 'SYN-SCOPE-01',
  status: 'PUBLISHED',
  effectiveStartsAt: '2026-01-01T00:00:00Z',
  publishedAt: '2026-01-01T00:00:00Z',
};

// Covers: 票 party-commercial-uiux/14——基于此版本发新版本：对象标识、版本适用范围、适用对象（随服务产品）、责任方、正文适用范围
// 与几张子表照抄（时长转文本、材料一行一项）；版本号与版本的生效区间留空，哪怕记录上有终止时刻。
test('基于此版本预填：抄适用对象、责任方、正文范围与几张子表，留版本号与生效区间', () => {
  const record: CustomerServiceRuleRecord = {
    ...recordShell,
    effectiveEndsAt: '2026-12-31T00:00:00Z',
    contentRegistered: true,
    content: {
      serviceProduct: 'SYN-PRODUCT-01',
      responsibleParty: 'operator-1',
      scope: 'SYN-SCOPE-RULE',
      registeredAt: '2026-01-01T00:00:00Z',
      claimDeadlines: [
        { kind: 'FIRST_CLAIM', startEvent: 'event-delivered', durationDays: 30, calendar: 'calendar-cn' },
        { kind: 'CONCLUSION_REVIEW', startEvent: 'event-conclusion-notified', durationDays: 15, calendar: 'calendar-cn' },
      ],
      minimumMaterials: [{ claimKind: 'claim-loss', materials: ['material-photo', 'material-invoice'] }],
      claimCompensations: [],
    },
  };
  const draft = customerServiceRuleDraftFromRecord(record);
  deepEqual(draft, {
    ...emptyServiceRuleDraft(),
    objectId: 'SYN-CSR-01',
    scope: 'SYN-SCOPE-01',
    appliesTo: 'serviceProduct',
    appliesToId: 'SYN-PRODUCT-01',
    responsible: 'operator-1',
    ruleScope: 'SYN-SCOPE-RULE',
    claimDeadlines: [
      { kind: 'FIRST_CLAIM', claimKind: '', startEvent: 'event-delivered', days: '30', calendar: 'calendar-cn' },
      { kind: 'CONCLUSION_REVIEW', claimKind: '', startEvent: 'event-conclusion-notified', days: '15', calendar: 'calendar-cn' },
    ],
    minimumMaterials: [{ claimKind: 'claim-loss', materials: 'material-photo\nmaterial-invoice' }],
  });
  equal(draft.version, '');
  equal(draft.effectiveStartsAt, '');
  equal(draft.effectiveEndsAt, '');

  // 材料按行拼回的文本，经草稿 → 载荷那一步拆回的正是记录上的那一组。
  const payload = serviceRulePayloadOf({ ...draft, version: 'v2', effectiveStartsAt: '2027-01-01T00:00' }, 'UTC');
  deepEqual(payload.customerServiceRule?.minimumMaterials, [
    { claimKind: 'claim-loss', materials: ['material-photo', 'material-invoice'] },
  ]);
  deepEqual(payload.customerServiceRule?.claimDeadlines, [
    { kind: 'FIRST_CLAIM', startEvent: 'event-delivered', days: 30, calendar: 'calendar-cn' },
    { kind: 'CONCLUSION_REVIEW', startEvent: 'event-conclusion-notified', days: 15, calendar: 'calendar-cn' },
  ]);
});

// Covers: 票 party-commercial-uiux/14——适用对象二选一：记录上客户合同在场就选「随客户合同」；两键皆无或皆有（响应不合契约）
// 不替人挑，留作未选而其余照抄；无行的子表还原成零行，不预开空行也不折成缺席。
test('基于此版本预填：适用对象按在场的键定控件，两键皆无或皆有留作未选；空子表还原成零行', () => {
  const body = {
    responsibleParty: 'operator-1',
    scope: 'SYN-SCOPE-RULE',
    registeredAt: '2026-01-01T00:00:00Z',
    claimDeadlines: [],
    minimumMaterials: [{ claimKind: 'claim-loss', materials: ['material-photo'] }],
    claimCompensations: [],
  };
  const contract = customerServiceRuleDraftFromRecord({
    ...recordShell,
    contentRegistered: true,
    content: { ...body, customerContract: 'SYN-CONTRACT-01' },
  });
  equal(contract.appliesTo, 'customerContract');
  equal(contract.appliesToId, 'SYN-CONTRACT-01');
  deepEqual(contract.claimDeadlines, []);
  deepEqual(contract.minimumMaterials, [{ claimKind: 'claim-loss', materials: 'material-photo' }]);

  for (const content of [body, { ...body, serviceProduct: 'SYN-PRODUCT-01', customerContract: 'SYN-CONTRACT-01' }]) {
    const unsure = customerServiceRuleDraftFromRecord({ ...recordShell, contentRegistered: true, content });
    equal(unsure.appliesTo, '');
    equal(unsure.appliesToId, '');
    equal(unsure.responsible, 'operator-1');
    equal(unsure.ruleScope, 'SYN-SCOPE-RULE');
  }

  const emptyTables = customerServiceRuleDraftFromRecord({
    ...recordShell,
    contentRegistered: true,
    content: { ...body, serviceProduct: 'SYN-PRODUCT-01', minimumMaterials: [] },
  });
  deepEqual(emptyTables.claimDeadlines, []);
  deepEqual(emptyTables.minimumMaterials, []);
});

// Covers: 票 party-commercial-uiux/14——读面上可缺的正文：contentRegistered 为假时（响应里没有 content 键）只还原壳那几格，
// 适用对象未选、几张表零行；即便响应带了 content，是否在册也只认这个布尔。
test('基于此版本预填：正文未登记只还原对象标识与版本适用范围', () => {
  const expected = { ...emptyServiceRuleDraft(), objectId: 'SYN-CSR-01', scope: 'SYN-SCOPE-01' };
  deepEqual(customerServiceRuleDraftFromRecord({ ...recordShell, contentRegistered: false }), expected);
  deepEqual(
    customerServiceRuleDraftFromRecord({
      ...recordShell,
      contentRegistered: false,
      content: {
        serviceProduct: 'SYN-PRODUCT-01',
        responsibleParty: 'operator-1',
        scope: 'SYN-SCOPE-RULE',
        registeredAt: '2026-01-01T00:00:00Z',
        claimDeadlines: [],
        minimumMaterials: [],
        claimCompensations: [],
      },
    }),
    expected,
  );
});
