import type { CurrencyRecord, EnablementRecord, EnablementStanding } from './api';
import { parseCodes, pendingChange } from './enablement-model';
import { actionFor, standingOf } from './enablement';
import { currencyAlias, isWithdrawnCurrency, usedByEnabledCountries } from './rows';

type Register = ReadonlyMap<string, EnablementRecord>;
export type StatusFilter = 'ALL' | EnablementStanding | 'PENDING' | 'WITHDRAWN';
export type UsageFilter = 'ALL' | 'RELATED' | 'RECOMMENDED';

export function currencyStatusParts(row: CurrencyRecord, records: Register, asOf: string | undefined) {
  const retired = isWithdrawnCurrency(row) ? '已撤销' : '';
  return { retired, showStanding: !retired || !asOf || records.has(row.code) };
}

export function currencyAction(row: CurrencyRecord, record: EnablementRecord | undefined, asOf: string | undefined) {
  if (!asOf || pendingChange(record, asOf)) return null;
  const action = actionFor(record?.standing ?? 'NOT_CONFIGURED');
  return isWithdrawnCurrency(row) && action === 'ENABLE' ? null : action;
}

export function recommendedCurrencies(rows: CurrencyRecord[], records: Register, asOf: string | undefined, countries: string[]) {
  return rows.filter(
    (row) =>
      usedByEnabledCountries(row, countries) &&
      standingOf(records, row.code) === 'NOT_CONFIGURED' &&
      currencyAction(row, records.get(row.code), asOf) === 'ENABLE',
  );
}

export function currencyScopeMatch(row: CurrencyRecord, filter: UsageFilter, countries: string[], recommendations: CurrencyRecord[]) {
  if (filter === 'ALL') return true;
  return filter === 'RELATED' ? usedByEnabledCountries(row, countries) : recommendations.includes(row);
}

export function currencyStatusMatch(row: CurrencyRecord, status: StatusFilter, records: Register, asOf: string | undefined) {
  if (status === 'ALL') return true;
  if (status === 'WITHDRAWN') return isWithdrawnCurrency(row);
  if (!asOf) return false;
  if (status === 'PENDING') return !!pendingChange(records.get(row.code), asOf);
  return (!isWithdrawnCurrency(row) || status === 'ENABLED') && standingOf(records, row.code) === status;
}

export function currencySummary(rows: CurrencyRecord[], records: Register, asOf: string | undefined) {
  const counts: Record<StatusFilter, number> = { ALL: 0, ENABLED: 0, NOT_CONFIGURED: 0, DISABLED: 0, PENDING: 0, WITHDRAWN: 0 };
  for (const key of Object.keys(counts) as StatusFilter[])
    counts[key] = rows.filter((row) => currencyStatusMatch(row, key, records, asOf)).length;
  return counts;
}

export function currencySelection(draft: string, rows: CurrencyRecord[], records: Register, asOf: string) {
  const { codes, ...issues } = parseCodes(
    draft,
    rows.map(({ code }) => ({ code, alpha3: currencyAlias('RMB') === code ? 'RMB' : undefined })),
  );
  const result = { codes: [] as string[], enabled: [] as string[], pending: [] as string[], retired: [] as string[], ...issues };
  for (const code of codes) {
    const row = rows.find((item) => item.code === code)!;
    const record = records.get(code);
    if (pendingChange(record, asOf)) result.pending.push(code);
    else if (isWithdrawnCurrency(row) && record?.standing !== 'ENABLED') result.retired.push(code);
    else {
      result.codes.push(code);
      if (record?.standing === 'ENABLED') result.enabled.push(code);
    }
  }
  return result;
}
