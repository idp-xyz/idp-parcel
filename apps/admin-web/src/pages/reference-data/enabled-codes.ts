// 「本公司此刻启用着哪些国家 / 地区与币种」给各登记表单用的那一份（纯 TypeScript，node:test 直接测）。
//
// 启用范围管住新登记（用户 2026-12-03 定）：公司主体、往来单位、它们的资料与注册号类型里出现的国家 / 地区与币种，登记那一刻
// 得是本公司启用着的，没登记过与已停用同样不收。裁决在服务端；表单这一侧只做一件事——选单里只列启用着的，让人不必填了
// 再被拒。读不到启用范围时表单退回原来的填法并说明，由服务端去答：读不到不等于一个都没启用。
//
// 只做类型导入，好让 run-tests 的 CommonJS 发射直接加载本文件；读函数在 api.ts。

import type { ApiResult } from '../catalogue-api';
import { countryLabel, currencyLabel, type RefdataNames } from '../refdata-names';
import type { EnablementListResponseBody, EnablementRecord } from './api';

/** 此刻启用着的码，按码排。standing 是读口按它答的那一刻导出的：已停用与只登了将来才生效的都不在内。 */
export function enabledCodesOf(records: readonly EnablementRecord[]): string[] {
  return records
    .filter((record) => record.standing === 'ENABLED')
    .map((record) => record.code)
    .sort();
}

/** 表单拿到的启用范围：读回了是一组码（可以是空的）；还在读或读不到是 null，不折成「一个都没启用」。 */
export function enabledCodesFromAnswer(answer: ApiResult<EnablementListResponseBody> | null): string[] | null {
  return answer?.kind === 'outcome' ? enabledCodesOf(answer.body.enablements) : null;
}

export interface EnabledOption {
  value: string;
  label: string;
}

/** 国家 / 地区选项：值是码，字是「中国（CN）」；名表没读回时只显码。 */
export function enabledCountryOptions(codes: readonly string[], names?: RefdataNames): EnabledOption[] {
  return codes.map((code) => ({ value: code, label: countryLabel(code, names) }));
}

/** 币种选项：值是码，字是「人民币（CNY）」。 */
export function enabledCurrencyOptions(codes: readonly string[], names?: RefdataNames): EnabledOption[] {
  return codes.map((code) => ({ value: code, label: currencyLabel(code, names) }));
}

/**
 * 能进新登记的币种：ISO 已撤销的码目录还留着（已有的金额要靠它查名称与小数位），但不摆进候选——选了也会被拒。
 * 拿整本币种目录当选单的表单都先过这一道。
 */
export function selectableCurrencies<Row extends { withdrawnOn?: string }>(rows: readonly Row[]): Row[] {
  return rows.filter((row) => !row.withdrawnOn);
}

/** 去哪里启用：各表单的空态与选单下的说明都用这两句，入口改名时只改这里。 */
export const enableCountriesHint = '先到「基础数据 › 国家和地区」启用';
export const enableCurrenciesHint = '先到「基础数据 › 币种」启用';

/** 当前值不在启用范围里时（册上原有的、后来停用了的），选单里那一项的括注。 */
export const notEnabledNote = '本公司没有启用';
