import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { checkDigitFormatFault, checkDigitName, checkDigitPasses } from './registration-number-check-digit';

// Covers: 页面这一侧的校验位算法与服务端同一批已知答案（合成号，校验位按公开算法算出）。
test('三种校验位算法的已知答案', () => {
  const cases: [string, string[], string[]][] = [
    ['CN_UNIFIED_SOCIAL_CREDIT', ['91000000000000001N', '12000000MA0000000U', '9100000000000000AJ', '910000000000000040'], ['91000000000000001X', '91000000000000002N', '910000000000000041', '9100000000000000']],
    ['JP_CORPORATE_NUMBER', ['9000000000000', '8000000000001', '7000000000010'], ['0000000000000', '8000000000000', '900000000000']],
    ['LUHN', ['79927398713', '000000018', '000000000'], ['79927398710', '79927398731', 'A9927398713']],
    ['ISO_7064_MOD_11_10', ['000000003', '000000011', '00000000001'], ['000000000', '000000013', '00000000011', '0000000000A']],
    ['SI_REGISTRATION_NUMBER', ['0000019', '0000027', '0000060', '0000019000', '0000019001'], ['0000010', '0000029', '0000140', '0000141', '00000190']],
    ['FI_BUSINESS_ID', ['0000000-0', '0000001-9', '0000010-7', '0000100-3', '0100000-2'], ['0000000-1', '0000001-0', '0000006-0', '0000006-1', '00000000']],
  ];
  for (const [algorithm, accepted, mistyped] of cases) {
    for (const number of accepted) equal(checkDigitPasses(algorithm, number), true, `${algorithm} ${number}`);
    for (const number of mistyped) equal(checkDigitPasses(algorithm, number), false, `${algorithm} ${number}`);
  }
});

test('不核对的都放行，不认识的算法不在页面这一侧猜', () => {
  equal(checkDigitPasses('', '随便什么'), true);
  equal(checkDigitPasses('MOD11', '123'), null);
  equal(checkDigitName('LUHN'), '卢恩算法');
  equal(checkDigitName('MOD11'), 'MOD11');
});

// Covers: 算法与格式对不上时当场说——这种配法登记得上，登上之后这一类的号一个也过不了。对得上的、看不出来的都不拦。
test('算法与格式对不上时说得出来', () => {
  equal(checkDigitFormatFault('LUHN', '[0-9]{9}'), null);
  equal(checkDigitFormatFault('LUHN', '[0-9]{9}|[0-9]{14}'), null);
  equal(checkDigitFormatFault('LUHN', 'FR[0-9]{9}')?.includes('整个号都是数字'), true);
  equal(checkDigitFormatFault('LUHN', '[0-9]{8}[A-Z]')?.includes('整个号都是数字'), true);
  equal(checkDigitFormatFault('JP_CORPORATE_NUMBER', '[0-9]{13}'), null);
  equal(checkDigitFormatFault('JP_CORPORATE_NUMBER', '[0-9]{12}')?.includes('13 位数字'), true);
  equal(checkDigitFormatFault('JP_CORPORATE_NUMBER', 'T[0-9]{12}')?.includes('13 位数字'), true);
  equal(checkDigitFormatFault('CN_UNIFIED_SOCIAL_CREDIT', '[0-9A-HJ-NPQRTUWXY]{2}[0-9]{6}[0-9A-HJ-NPQRTUWXY]{10}'), null);
  equal(checkDigitFormatFault('CN_UNIFIED_SOCIAL_CREDIT', '[0-9A-Z]{15,20}'), null);
  equal(checkDigitFormatFault('CN_UNIFIED_SOCIAL_CREDIT', '[0-9]{8}')?.includes('18 位'), true);
  equal(checkDigitFormatFault('FI_BUSINESS_ID', '[0-9]{7}-[0-9]'), null);
  equal(checkDigitFormatFault('FI_BUSINESS_ID', '[0-9]{8}')?.includes('9 个字符'), true);
  // 不核对、格式空着、格式读不成人话、页面不认识的算法：都不下结论。
  equal(checkDigitFormatFault('', 'FR[0-9]{9}'), null);
  equal(checkDigitFormatFault('LUHN', ''), null);
  equal(checkDigitFormatFault('LUHN', '(FR)?[0-9]{9}'), null);
  equal(checkDigitFormatFault('MOD11', 'FR[0-9]{9}'), null);
});
