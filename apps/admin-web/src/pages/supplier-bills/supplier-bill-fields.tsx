import { useMemo, useState } from 'react';
import { useAnswer } from '../../query/answers';
import { Do } from '../exceptions/parts';
import type { PickerOption } from '../party/PublicationFormFields';
import { currentRefdataNames } from '../refdata-names';
import { listCurrencyEnablements } from '../reference-data/api';
import { enableCurrenciesHint, enabledCodesFromAnswer, enabledCurrencyOptions } from '../reference-data/enabled-codes';
import { listSettlementParameters } from '../settlement/api';
import { feeItemOptions, noParameterReferences } from '../settlement/parameter-references';
import { PickOne } from '../shipment-request/sheet-parts';
import type { SettlementParameterRow } from '../settlement/parameters';
import { loadSupplierIds } from './supplier-bills-books';
import { companyOptions } from './supplier-bills-words';

// 登账单、登成本两张表单共用的几格：供应商、币种、费用项目。

/** 只列关系册上登成供应商的；册没读到、要找的不在里面时，全部往来单位都能挑。 */
export function SupplierPick({ value, parties, issue, hint, onChange }: { value: string; parties: ReadonlyMap<string, string>; issue?: string; hint?: string; onChange: (supplier: string) => void }) {
  const [all, setAll] = useState(false);
  const { answer } = useAnswer(['party', 'supplier-ids'], loadSupplierIds);
  const suppliers = answer?.kind === 'outcome' && answer.body.size ? answer.body : null;
  const options = useMemo(() => companyOptions(parties, all || !suppliers ? undefined : (id) => suppliers.has(id) || id === value), [parties, all, suppliers, value]);
  return (
    <PickOne
      label="供应商"
      options={options}
      value={value}
      issue={issue}
      empty="选一家"
      hint={
        suppliers && !all ? (
          <>
            {hint ? `${hint}。` : ''}
            只列了登成供应商的。<Do label="别的往来单位也列出来" run={() => setAll(true)} />
          </>
        ) : (
          hint
        )
      }
      onChange={onChange}
    />
  );
}

/** 只列本公司启用着的币种；`used` 是手上的成本已经在用的，没启用也列。 */
export function useCurrencies(used: readonly string[] = []): { options: PickerOption[]; hint: string } {
  const { answer } = useAnswer(['reference-data', 'currency-enablements'], listCurrencyEnablements);
  const enabled = enabledCodesFromAnswer(answer);
  const options = enabledCurrencyOptions([...new Set([...used, ...(enabled ?? [])])], currentRefdataNames());
  return { options, hint: enabled && !options.length ? `没有启用的币种，${enableCurrenciesHint}` : answer && !enabled ? '币种这次没有读到，关掉再打开试试' : '' };
}
export const CurrencyPick = ({ value, options, issue, hint, onChange }: { value: string; options: readonly PickerOption[]; issue?: string; hint?: string; onChange: (currency: string) => void }) => <PickOne label="币种" options={options} value={value} issue={issue} hint={hint || undefined} empty="选一种" onChange={onChange} />;

/** 结算参数：费用项目的目录、怎么分摊、报关费记在哪一项。没读到时是空。 */
export function useParameterRows(): readonly SettlementParameterRow[] | null {
  const { answer } = useAnswer(['settlement', 'parameters', 'all'], () => listSettlementParameters());
  return answer?.kind === 'outcome' ? answer.body.rows : null;
}
export const feeItemsOf = (rows: readonly SettlementParameterRow[] | null): PickerOption[] => feeItemOptions({ ...noParameterReferences, rows: [...(rows ?? [])] }).map(({ value, label }) => ({ value, label }));
