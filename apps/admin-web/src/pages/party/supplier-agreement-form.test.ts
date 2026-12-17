import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { SupplierAgreementRecord } from './api';
import {
  additionalPurchasePlanPaths,
  emptySupplierAgreementDraft,
  planReferenceOf,
  purchasePlanPath,
  purchasePlansOf,
  supplierAgreementDraftFromRecord,
  supplierAgreementFieldPaths,
  supplierAgreementLocalProblems,
  supplierAgreementPayloadOf,
  supplierAgreementScopeCaution,
  withPurchasePlans,
  type SupplierAgreementDraft,
} from './supplier-agreement-form';
import { chargeConditionsPayloadOf, emptyChargeConditionChoices } from './charge-conditions';
import { emptySupplierLiability } from './supplier-liability-form';

// 票 admin-write-faces/11：供应商协议逐字段表单的纯逻辑。钉的是「草稿 → 载荷」这一步与它对公共半边
// （publication-draft-flow）的两个承诺：载荷形状逐格镜像 Go 的 CommercialPublicationPayload.supplierAgreement，
// 表单认领的 JSON 路径覆盖它自己能产出的每一条键。

const filled: SupplierAgreementDraft = {
  objectId: ' SYN-SUPPLIER-TRUNK-CN-SG-01 ',
  version: 'v2',
  scope: 'SYN-SCOPE-01',
  effectiveStartsAt: '2026-10-01T08:00',
  effectiveEndsAt: '2027-01-01T00:00',
  supplier: 'supplier-1',
  legalEntity: 'legal-1 ',
  purchasePlan: 'plan-buy-1@v3',
  additionalPurchasePlans: [],
  chargeConditions: emptyChargeConditionChoices(),
  liability: emptySupplierLiability(),
};

// 时刻格是日期时间控件的本地墙钟，按显示时区换成 UTC，与登记表单同一条换算（票 party-commercial-uiux/10）。
test('草稿组成载荷：kind 固定 SUPPLIER_AGREEMENT，各格去首尾空白，本地墙钟按显示时区换成 UTC', () => {
  deepEqual(supplierAgreementPayloadOf(filled, 'Asia/Shanghai'), {
    kind: 'SUPPLIER_AGREEMENT',
    objectId: 'SYN-SUPPLIER-TRUNK-CN-SG-01',
    version: 'v2',
    scope: 'SYN-SCOPE-01',
    effectiveStartsAt: '2026-10-01T00:00:00Z',
    effectiveEndsAt: '2026-12-31T16:00:00Z',
    supplierAgreement: {
      supplier: 'supplier-1',
      legalEntity: 'legal-1',
      scope: 'SYN-SCOPE-01',
      purchasePlan: 'plan-buy-1@v3',
      effectiveStartsAt: '2026-10-01T00:00:00Z',
      effectiveEndsAt: '2026-12-31T16:00:00Z',
    },
  });
});

// 服务端按键在场与否分辨「没有上界」，空串会被当成一个填了空的时刻送进构造门；壳与正文两级同一条规矩。
test('区间上界留空即键缺席，不送空串；壳上不带指名引用、不带方向', () => {
  const payload = supplierAgreementPayloadOf({ ...filled, effectiveEndsAt: '  ' });
  ok(!('effectiveEndsAt' in payload));
  ok(!('effectiveEndsAt' in payload.supplierAgreement!));
  ok(!('references' in payload));
  ok(!('direction' in payload.supplierAgreement!));
});

// 发布与「在用」看版本上的范围与区间，委托运输与算成本看正文里的；填得不一样，协议显示在用却用不上。
test('适用范围与区间只填一次，版本与正文写同一份', () => {
  const payload = supplierAgreementPayloadOf(filled, 'Asia/Shanghai');
  equal(payload.supplierAgreement?.scope, payload.scope);
  equal(payload.supplierAgreement?.effectiveStartsAt, payload.effectiveStartsAt);
  equal(payload.supplierAgreement?.effectiveEndsAt, payload.effectiveEndsAt);
});

// 票 party-commercial-uiux/10：时刻格换不成时刻是本地问题，落在那一格路径上，挡住预览；空着不是。
test('时刻格换不成时刻才是本地问题，落在该格路径上', () => {
  deepEqual(
    supplierAgreementLocalProblems({ ...filled, effectiveStartsAt: '2026-10-01', effectiveEndsAt: 'tomorrow' }, 'Asia/Shanghai'),
    {
      effectiveStartsAt: ['时间格式不对，请用日期时间选择器重新选'],
      effectiveEndsAt: ['时间格式不对，请用日期时间选择器重新选'],
    },
  );
  deepEqual(supplierAgreementLocalProblems(filled, 'Asia/Shanghai'), {});
  deepEqual(supplierAgreementLocalProblems(emptySupplierAgreementDraft(), 'Asia/Shanghai'), {});
});

// 伞票 07 硬句：表单不算摘要、不收也不送批准人；租户与录入者由操作者信封给。载荷里出现这些键会被服务端
// 按未知键拒，所以这里钉死它们一个都不在。
test('载荷里没有身份也没有摘要', () => {
  const text = JSON.stringify(supplierAgreementPayloadOf(filled));
  for (const forbidden of ['tenant', 'submitter', 'approver', 'contentDigest', 'approval', 'canonicalization']) {
    ok(!text.includes(`"${forbidden}`), `载荷不该带 ${forbidden}`);
  }
});

// 公共半边把服务端点名、表单没认领的路径单列为「未认领」。表单自己能产出的每一条键都必须已认领，
// 否则本册自己的格出了问题会被显示成别处的问题。
test('表单认领的 JSON 路径覆盖载荷能产出的每一条键', () => {
  const payload = supplierAgreementPayloadOf(filled);
  const produced: string[] = [];
  for (const [key, value] of Object.entries(payload)) {
    if (key === 'kind') continue;
    if (value !== null && typeof value === 'object') {
      for (const nested of Object.keys(value)) produced.push(`${key}.${nested}`);
    } else {
      produced.push(key);
    }
  }
  for (const path of produced) {
    ok(supplierAgreementFieldPaths.includes(path), `路径 ${path} 未被表单认领`);
  }
  // 反向：认领表里没有载荷产不出的路径——多认领一条会把别处的问题吞进本表单。
  for (const path of supplierAgreementFieldPaths) {
    ok(produced.includes(path), `认领了载荷产不出的路径 ${path}`);
  }
});

// 采购方案是 parcel-pricing 方案版本的引用串，从价卡目录行选出；写法与 settlement-accounting 拼方案版本
// 引用同一条（planId@planVersion），表单不读方案内容。
test('价卡目录行 → 方案版本引用串', () => {
  equal(planReferenceOf({ planId: 'PLAN-CN-SG-COST', planVersion: 'v1' }), 'PLAN-CN-SG-COST@v1');
});

// 页面上各张价格表不分主次，载荷里第一张单独一个键：删掉第一张，后一张顶上来。
test('几张价格表按先后合成一列，拆回载荷的两个键', () => {
  const draft = { ...filled, additionalPurchasePlans: ['plan-buy-2'] };
  deepEqual(purchasePlansOf(draft), ['plan-buy-1@v3', 'plan-buy-2']);
  deepEqual(withPurchasePlans(['plan-buy-2']), { purchasePlan: 'plan-buy-2', additionalPurchasePlans: [] });
  deepEqual(withPurchasePlans([]), { purchasePlan: '', additionalPurchasePlans: [] });
  equal(purchasePlanPath(0), 'supplierAgreement.purchasePlan');
  equal(purchasePlanPath(1), 'supplierAgreement.additionalPurchasePlans[0]');
});

test('空草稿各格全空，另约定的价卡一张没有', () => {
  const { additionalPurchasePlans, chargeConditions, liability, ...cells } = emptySupplierAgreementDraft();
  deepEqual(liability, emptySupplierLiability());
  deepEqual(additionalPurchasePlans, []);
  deepEqual(chargeConditionsPayloadOf(chargeConditions), undefined);
  equal(Object.keys(cells).length, 8);
  for (const [key, value] of Object.entries(cells)) equal(value, '', `${key} 不为空`);
});

// 一家渠道商一份协议卖几家承运商、每家一张价卡：另约定的几张按行原样送，行号就是服务端点名的下标，认领表按行数现算。
test('另约定的价卡按行送；全是空行不送；每一行的路径都被认领', () => {
  const draft = { ...filled, additionalPurchasePlans: [' plan-buy-2@v1 ', ''] };
  deepEqual(supplierAgreementPayloadOf(draft, 'Asia/Shanghai').supplierAgreement?.additionalPurchasePlans, ['plan-buy-2@v1', '']);
  deepEqual(additionalPurchasePlanPaths(draft), [
    'supplierAgreement.additionalPurchasePlans[0]',
    'supplierAgreement.additionalPurchasePlans[1]',
  ]);
  const blank = supplierAgreementPayloadOf({ ...filled, additionalPurchasePlans: ['  '] }, 'Asia/Shanghai');
  ok(!('additionalPurchasePlans' in blank.supplierAgreement!));
  deepEqual(
    supplierAgreementDraftFromRecord(agreementRecord({ additionalPurchasePlans: ['plan-buy-2@v1'] })).additionalPurchasePlans,
    ['plan-buy-2@v1'],
  );
});

// 目录里一版供应商协议的读面行：必填字段写全，正文各键由各用例按需加。
function agreementRecord(over: Partial<SupplierAgreementRecord> = {}): SupplierAgreementRecord {
  return {
    objectId: 'SYN-SUPPLIER-TRUNK-CN-SG-01',
    version: 'v2',
    scope: 'SYN-SCOPE-01',
    status: 'PUBLISHED',
    effectiveStartsAt: '2026-01-01T00:00:00Z',
    effectiveEndsAt: '2026-12-31T00:00:00Z',
    publishedAt: '2026-01-01T00:00:00Z',
    contentRegistered: true,
    supplier: 'supplier-1',
    legalEntity: 'legal-1',
    purchasePlan: 'plan-buy-1@v3',
    agreementScope: 'scope-procurement',
    agreementEffectiveStartsAt: '2026-01-01T00:00:00Z',
    agreementEffectiveEndsAt: '2026-12-31T00:00:00Z',
    registeredAt: '2026-01-01T00:00:00Z',
    ...over,
  };
}

// Covers: 票 party-commercial-uiux/14——基于此版本发新版本：对象标识，以及正文里的供应商、责任法人、采购方案、适用范围照抄；版本号与
// 区间留空（抄上一版的区间会让新旧两版重叠，解析时答「适用冲突」）。
test('基于此版本预填：抄对象、算成本用的适用范围与三个引用，留版本号与区间', () => {
  deepEqual(supplierAgreementDraftFromRecord(agreementRecord()), {
    ...emptySupplierAgreementDraft(),
    objectId: 'SYN-SUPPLIER-TRUNK-CN-SG-01',
    scope: 'scope-procurement',
    supplier: 'supplier-1',
    legalEntity: 'legal-1',
    purchasePlan: 'plan-buy-1@v3',
  });
});

test('上一版两个适用范围不一样时点名带出的是哪一个；一样或没有内容时没有这句', () => {
  const named = (scope: string) => `叫法 ${scope}`;
  const caution = supplierAgreementScopeCaution(agreementRecord(), named);
  ok(caution?.includes('算成本用「叫法 scope-procurement」'));
  equal(supplierAgreementScopeCaution(agreementRecord({ agreementScope: 'SYN-SCOPE-01' }), named), undefined);
  equal(supplierAgreementScopeCaution(agreementRecord({ contentRegistered: false }), named), undefined);
});

// Covers: 票 party-commercial-uiux/14——还原是组载荷的反向：人补上版本号与区间后，载荷正文里的供应商、法人、方案与协议范围
// 与记录所读一致。
test('基于此版本预填：人补齐留空的格后，载荷正文与记录一致', () => {
  const payload = supplierAgreementPayloadOf(
    {
      ...supplierAgreementDraftFromRecord(agreementRecord()),
      version: 'v3',
      effectiveStartsAt: '2027-01-01T00:00',
    },
    'Asia/Shanghai',
  );
  deepEqual(payload.supplierAgreement, {
    supplier: 'supplier-1',
    legalEntity: 'legal-1',
    scope: 'scope-procurement',
    purchasePlan: 'plan-buy-1@v3',
    effectiveStartsAt: '2026-12-31T16:00:00Z',
  });
  equal(payload.scope, 'scope-procurement');
  ok(!('effectiveEndsAt' in payload), '上一版的止点没有被带过来');
});

// Covers: 票 party-commercial-uiux/14——contentRegistered 为假时正文各键缺席：只抄对象标识与版本适用范围，正文各格留空，
// 不拿记录上残留的键硬塞，也不崩。
test('基于此版本预填：未登记正文时只抄对象标识与版本适用范围', () => {
  deepEqual(
    supplierAgreementDraftFromRecord(
      agreementRecord({
        contentRegistered: false,
        supplier: undefined,
        legalEntity: undefined,
        purchasePlan: undefined,
        agreementScope: undefined,
        agreementEffectiveStartsAt: undefined,
        agreementEffectiveEndsAt: undefined,
        registeredAt: undefined,
      }),
    ),
    { ...emptySupplierAgreementDraft(), objectId: 'SYN-SUPPLIER-TRUNK-CN-SG-01', scope: 'SYN-SCOPE-01' },
  );
  // 布尔为假时即便记录上带着正文键（响应不合契约）也不抄：先看布尔，不拿键的有无去推。
  const stale = supplierAgreementDraftFromRecord(agreementRecord({ contentRegistered: false }));
  equal(stale.supplier, '');
  equal(stale.purchasePlan, '');
});

// Covers: 票 party-commercial-uiux/14——登记了正文但某个可缺的键缺席时不崩也不硬塞：缺的那一格空着，其余照抄。
test('基于此版本预填：正文里个别键缺席时，缺的格留空、其余照抄', () => {
  const draft = supplierAgreementDraftFromRecord(agreementRecord({ purchasePlan: undefined, agreementScope: undefined }));
  equal(draft.purchasePlan, '');
  equal(draft.scope, 'SYN-SCOPE-01', '正文里没有范围就取版本上的');
  equal(draft.supplier, 'supplier-1');
  equal(draft.legalEntity, 'legal-1');
});
