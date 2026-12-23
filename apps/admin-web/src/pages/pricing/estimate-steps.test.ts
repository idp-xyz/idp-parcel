import { test } from 'node:test';
import { deepEqual } from 'node:assert/strict';
import { plainSteps, ruleNamesOf } from './estimate-steps';

// 步骤原句由 internal/parcelpricing/domain 各处的 explain 写；本文件钉给人看的那一份怎么换。
const rules = ruleNamesOf([
  { key: 'base', name: '基础运费' },
  { key: 'surcharge:SYN-RULE-1', name: '超尺寸费' },
  { key: 'surcharge:SYN-RULE-10', name: '超重费' },
  { key: 'fixed:SYN-FIX-1', name: '操作费' },
]);

// Covers: 规则编号换成费用名称，编号互为开头的不串；单位代码换成中文；取整没变的不摆，变了的说清是哪一项。
test('步骤换成人看的说法', () => {
  deepEqual(
    plainSteps(
      [
        '计价重量取实重与体积重较大者：进位前 1.5 KG；向上进位，进位单位 0.5 KG；进位后 1.5 KG',
        '金额取整（逐行 base:SYN-RATE-2）：78 CNY → 78 CNY（四舍五入到 0.01）',
        '附加费 SYN-RULE-1 不收：条件不成立（满足其一（最长边 > 100 CM，长加周长 > 300 CM））',
        '附加费 SYN-RULE-10 收 25',
        '附加费 SYN-RULE-1 条件成立但不收：在互斥组 SYN-GROUP 里让位给 SYN-RULE-10',
        '固定费用 SYN-FIX-1 加收 3.333 CNY',
        '金额取整（逐行 fixed:SYN-FIX-1）：3.333 CNY → 3.33 CNY（四舍五入到 0.01）',
        '合计上下限：各行合计 78 CNY，低于卡上下限 120.99 CNY，补收 42.99 CNY（MINIMUM_CHARGE）',
        '金额取整（合计）：120.994 CNY → 120.99 CNY（四舍五入到 0.01）',
      ],
      rules,
    ),
    [
      '计价重量取实重与体积重较大者：进位前 1.5 千克；向上进位，进位单位 0.5 千克；进位后 1.5 千克',
      '超尺寸费 不收：条件不成立（满足其一（最长边 > 100 厘米，长加周长 > 300 厘米））',
      '超重费 收 25',
      '超尺寸费 条件成立但不收：同一组只收一项，让给超重费',
      '操作费 加收 3.333 CNY',
      '操作费取整：3.333 CNY → 3.33 CNY（四舍五入到 0.01）',
      '合计上下限：各行合计 78 CNY，低于卡上下限 120.99 CNY，补收 42.99 CNY',
      '合计取整：120.994 CNY → 120.99 CNY（四舍五入到 0.01）',
    ],
  );
});

// Covers: 编号是录卡的人起的，叫「1」「2」也行，附加费和固定费用同号也行：别处的数字一个不改，各叫各的名字。
test('编号像数字、两类同号都不串', () => {
  const short = ruleNamesOf([
    { key: 'surcharge:1', name: '超尺寸费' },
    { key: 'surcharge:2', name: '超重费' },
    { key: 'fixed:1', name: '操作费' },
  ]);
  deepEqual(
    plainSteps(
      [
        '目的邮编 90012 查得 Z2',
        '附加费 1 收 35',
        '附加费 2 按件收：12 CNY × 21 件',
        '附加费 1 条件成立但不收：在互斥组 1 里让位给 2',
        '固定费用 1 加收 7.5 CNY',
        '金额取整（逐行 fixed:1）：7.125 CNY → 7.13 CNY（四舍五入到 0.01）',
      ],
      short,
    ),
    ['目的邮编 90012 查得 Z2', '超尺寸费 收 35', '超重费 按件收：12 CNY × 21 件', '超尺寸费 条件成立但不收：同一组只收一项，让给超重费', '操作费 加收 7.5 CNY', '操作费取整：7.125 CNY → 7.13 CNY（四舍五入到 0.01）'],
  );
});

// Covers: 价卡内容没读到时没有名称可换，编号照原样留着；认不出的句子一字不动。
test('没有名称、认不出的照原样', () => {
  deepEqual(plainSteps(['附加费 SYN-RULE-1 收 25', 'SYN-KG 1 某种没见过的说法'], new Map()), ['附加费 SYN-RULE-1 收 25', 'SYN-KG 1 某种没见过的说法']);
});
