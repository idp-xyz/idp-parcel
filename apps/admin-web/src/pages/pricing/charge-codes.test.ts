import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { chargeCodeDraftProblems, chargeCodeRefusalText, normalizeChargeCode, suggestedChargeCodes } from './charge-codes';
import { uncataloguedChargeCodesText } from './price-card-import';

// 本文件钉「费用代码」签的登记表单与导入检查里点名缺码的那一句。

test('登记表单：代码按领域的判据收，名称不能空、最多 40 个字；输入时规整成代码的写法', () => {
  equal(normalizeChargeCode('peak season-fee'), 'PEAK_SEASON_FEE');
  deepEqual(chargeCodeDraftProblems({ chargeCode: 'PEAK_SEASON_FEE', name: '旺季附加费' }), []);
  deepEqual(chargeCodeDraftProblems({ chargeCode: '9PEAK', name: ' ' }), ['代码只能是大写字母、数字和下划线，且以字母开头', '请填写名称']);
  deepEqual(chargeCodeDraftProblems({ chargeCode: 'PEAK', name: '费'.repeat(41) }), ['名称最多 40 个字']);
});

test('常用代码：参考译法里、目录上还没有的，不含内置两码', () => {
  const suggestions = suggestedChargeCodes({ loaded: true, entries: [{ chargeCode: 'BASE_FREIGHT', name: '基础运费' }] });
  const codes = suggestions.map((suggestion) => suggestion.code);
  ok(!codes.includes('BASE_FREIGHT'));
  ok(!codes.includes('MINIMUM_CHARGE') && !codes.includes('MAXIMUM_CHARGE'));
  deepEqual(suggestions.find((suggestion) => suggestion.code === 'FUEL_SURCHARGE'), { code: 'FUEL_SURCHARGE', name: '燃油附加费' });
});

test('未受理按服务端点名的那一格说', () => {
  equal(chargeCodeRefusalText({ outcome: 'REGISTERED', chargeCode: 'PEAK' }), '已登记');
  equal(chargeCodeRefusalText({ outcome: 'NOT_ACCEPTED', field: 'name' }), '没有登记：名称不能为空，最多 40 个字');
  equal(chargeCodeRefusalText({ outcome: 'NOT_ACCEPTED', field: 'chargeCode' }), '没有登记：代码只能是大写字母、数字和下划线，且以字母开头');
});

test('导入检查答「代码不在目录里」时点名是哪几个码', () => {
  equal(
    uncataloguedChargeCodesText({ outcome: 'CHARGE_CODE_NOT_CATALOGUED', uncataloguedChargeCodes: ['PEAK', 'SYN_HANDLING'] }),
    '目录里没有的代码：PEAK、SYN_HANDLING',
  );
  equal(uncataloguedChargeCodesText({ outcome: 'VALIDATED' }), null);
});
