import type { SubdivisionRecord } from './reference-data/api';
import { subdivisionOptionLabel } from './reference-data/country-rules';
import { countryLabel, currencyLabel } from './refdata-names';
import { useRefdataNames } from './use-refdata-names';

// 列表单元格里的国家 / 币种译名：「CN」→「中国（CN）」，「CNY」→「人民币（CNY）」，查不到原样显示（ADR-0335 决定七）。
// 做成组件是为了让单元格自己订阅名表——名表读回时重绘，页面不必为此多接一个钩子。

export function CountryLabel({ code }: { code: string }) {
  return <>{countryLabel(code, useRefdataNames())}</>;
}

export function CurrencyLabel({ code }: { code: string }) {
  return <>{currencyLabel(code, useRefdataNames())}</>;
}

/**
 * 省州那一格的候选：输入框用 list 指到这里。是候选不是限定——目录之外的写法照样能填，表单另有一句提醒。
 * 选中填进去的是面单上的写法。
 */
export function SubdivisionOptions({ id, rows }: { id: string; rows: readonly SubdivisionRecord[] }) {
  return (
    <datalist id={id}>
      {rows.map((row) => (
        <option key={row.key} value={row.key} label={subdivisionOptionLabel(row)} />
      ))}
    </datalist>
  );
}
