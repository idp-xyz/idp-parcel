import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import {
  cardChargeCodeOptions,
  cardChargeCodes,
  emptyChargeCodeCatalogue,
  mappableChargeCodes,
  setCurrentChargeCodeCatalogue,
  type ChargeCodeCatalogue,
} from './charge-code-catalogue';
import { chargeCodeLabel, chargeCodeWithCode, configureVocabularyWarnings, knownChargeCodeName } from './status';

// 本文件钉计价费用代码目录在界面上的三条纪律：名称以租户在目录上起的为准、没起名落参考译法；目录里有的租户自定码不告警；
// 价卡上可选的码不含内置两码，映射上可选的含。

const catalogue: ChargeCodeCatalogue = {
  loaded: true,
  entries: [
    { chargeCode: 'BASE_FREIGHT', name: '首重运费', revision: 2, registeredAt: '2026-12-18T02:00:00Z' },
    { chargeCode: 'FUEL_SURCHARGE', revision: 1, registeredAt: '2026-12-18T02:00:00Z' },
    { chargeCode: 'SYN_HANDLING', revision: 1, registeredAt: '2026-12-18T02:00:00Z' },
    { chargeCode: 'MAXIMUM_CHARGE', name: '最高收费', builtIn: true },
    { chargeCode: 'MINIMUM_CHARGE', name: '最低收费', builtIn: true },
  ],
};

test('费用代码的名称：目录上起的名称优先，没起名落参考译法，租户自定码按码显示且不告警', () => {
  const warnings: string[] = [];
  configureVocabularyWarnings((code) => warnings.push(code));
  try {
    setCurrentChargeCodeCatalogue(catalogue);
    equal(chargeCodeLabel('BASE_FREIGHT'), '首重运费');
    equal(chargeCodeLabel('FUEL_SURCHARGE'), '燃油附加费');
    equal(chargeCodeLabel('SYN_HANDLING'), 'SYN_HANDLING');
    equal(chargeCodeWithCode('BASE_FREIGHT'), '首重运费（BASE_FREIGHT）');
    equal(chargeCodeWithCode('SYN_HANDLING'), 'SYN_HANDLING');
    equal(knownChargeCodeName('SYN_HANDLING'), undefined);
    deepEqual(warnings, []);
    // 目录与参考译法都查不到的码才告警。
    equal(chargeCodeLabel('SYN_NOT_IN_CATALOGUE'), 'SYN_NOT_IN_CATALOGUE');
    deepEqual(warnings, ['SYN_NOT_IN_CATALOGUE']);
  } finally {
    setCurrentChargeCodeCatalogue(emptyChargeCodeCatalogue);
    configureVocabularyWarnings(null);
  }
  // 目录没读回时照旧按参考译法。
  equal(chargeCodeLabel('BASE_FREIGHT'), '基础运费');
});

test('价卡上可选的码不含内置的最低、最高收费；映射上可选的含', () => {
  deepEqual(cardChargeCodes(catalogue), ['BASE_FREIGHT', 'FUEL_SURCHARGE', 'SYN_HANDLING']);
  deepEqual(mappableChargeCodes(catalogue), ['BASE_FREIGHT', 'FUEL_SURCHARGE', 'SYN_HANDLING', 'MAXIMUM_CHARGE', 'MINIMUM_CHARGE']);
});

test('卡上一格的下拉：别处占着的码不列，自己的值留着；不在目录里的值标出来，目录没读回时不标', () => {
  const label = (code: string) => code;
  deepEqual(
    cardChargeCodeOptions(catalogue, 'FUEL_SURCHARGE', ['BASE_FREIGHT', 'FUEL_SURCHARGE'], label).map((option) => option.value),
    ['FUEL_SURCHARGE', 'SYN_HANDLING'],
  );
  deepEqual(cardChargeCodeOptions(catalogue, 'SYN_OLD', ['BASE_FREIGHT'], label)[0], { value: 'SYN_OLD', label: 'SYN_OLD（不在「费用代码」目录里）' });
  deepEqual(cardChargeCodeOptions(emptyChargeCodeCatalogue, 'SYN_OLD', [], label), [{ value: 'SYN_OLD', label: 'SYN_OLD' }]);
});
