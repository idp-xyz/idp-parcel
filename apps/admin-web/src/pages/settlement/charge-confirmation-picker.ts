import type { GuidedSelectOption } from '../../components/guided-form/guided-forms';
import type { RegistrationTarget } from '../../components/registration';
import type { CustomerChargeRecord } from './api';
import { formatMoney } from './money';
import { feeItemLabel, parcelFromRef } from './ops-refs';

// 确认费用那一口的「费用」格从待确认的客户费用里挑：费用标识（SELLCC-…）只在技术详情里，人认的是包裹、客户、金额与
// 费用项目。待确认即还没确认、也没被后一代预估替代（被替代的不再确认）。

export function pendingConfirmationOf(rows: readonly CustomerChargeRecord[]): CustomerChargeRecord[] {
  return rows.filter((row) => row.stage !== 'CONFIRMED' && row.superseded !== true);
}

/** 一笔费用是哪一件：来源事实或确认依据里的包裹号，确认前读计价请求指名的包裹。都没有答空串。 */
export function chargeParcelText(row: CustomerChargeRecord): string {
  return parcelFromRef(row.sourceFact) ?? parcelFromRef(row.confirmationBasis) ?? (row.parcels ?? []).join('、');
}

export function chargeConfirmationOptionLabel(row: CustomerChargeRecord, partyName: (partyId: string | undefined) => string | undefined): string {
  const party = row.counterparty ?? row.pendingCounterparty;
  const customer = partyName(party) ?? party ?? '客户确认时固定';
  const parcel = chargeParcelText(row) || '包裹确认后关联';
  return `${parcel} · ${customer} · ${formatMoney(row.settlementAmount, row.settlementCurrency)} · ${feeItemLabel(row.feeItem)}`;
}

export function chargeConfirmationOptionsOf(
  rows: readonly CustomerChargeRecord[],
  partyName: (partyId: string | undefined) => string | undefined,
): GuidedSelectOption[] {
  return pendingConfirmationOf(rows).map((row) => ({ value: row.charge, label: chargeConfirmationOptionLabel(row, partyName) }));
}

/**
 * 确认那一口的费用格换成待确认费用的下拉；读不到待确认的费用（null）时照旧手填。点中的那一笔不在下拉里（不在第一页）时
 * 补进去，免得带进来的格在下拉里显成空。
 */
export function chargeDecisionTargetsWith(
  targets: readonly RegistrationTarget[],
  options: readonly GuidedSelectOption[] | null,
  picked: string | null,
): RegistrationTarget[] {
  if (options === null) return [...targets];
  const choices = picked && !options.some((option) => option.value === picked) ? [...options, { value: picked, label: picked }] : options;
  return targets.map((target) =>
    target.id !== 'charge-confirmation' || !target.form
      ? target
      : {
          ...target,
          form: {
            ...target.form,
            fields: target.form.fields.map((field) =>
              field.path === 'charge'
                ? { ...field, kind: 'select' as const, options: choices, hint: '待确认的客户费用：包裹 · 客户 · 金额 · 费用项目' }
                : field,
            ),
          },
        },
  );
}
