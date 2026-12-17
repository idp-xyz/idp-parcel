// 发布对账单那一口的挑选（纯 TypeScript，node:test 直接测）。
//
// 手工发一张（不按周期的）对账单时，人认的是「这个账户、截到哪一天、哪几笔费用、合计多少」，不是费用标识与最小单位的整数串。
// 所以：账户从结算账户册里的应收账户挑，币种随账户带出；选好账户与本期最后归属日，列出这个账户已确认、还没出过账、归属日不晚于
// 那一天的费用，默认都勾上；申明总额按勾上的合计照元填上，可以改——服务端拿它和费用合计对，对不上答「申明总额与费用合计对不上」，
// 这一格因此留着当人的确认。提交时申明总额按币种的小数位换成最小单位。

import type { GuidedFormDefinition, GuidedFormValues, GuidedSelectOption } from '../../components/guided-form/guided-forms';
import type { RegistrationTarget } from '../../components/registration';
import { currencyMinorScale, currentRefdataNames, type RefdataNames } from '../refdata-names';
import type { CustomerChargeRecord } from './api';
import { majorOfMinor, minorOfMajor } from './money';
import { rowsOfRegister, type SettlementParameterRow } from './parameters';

export const statementPublicationTarget = 'statement-publication';

/** 结算账户册上的一户应收账户在这里用得到的几格。 */
export interface ReceivableAccount {
  account: string;
  currency: string;
  counterparty?: string;
}

export function receivableAccountsOf(rows: readonly SettlementParameterRow[]): ReceivableAccount[] {
  return rowsOfRegister(rows, 'settlement-account')
    .filter((row) => row.fields.direction === 'RECEIVABLE' && row.fields.account_id)
    .map((row) => ({ account: row.fields.account_id, currency: row.fields.currency ?? '', counterparty: row.fields.counterparty_id }));
}

export function accountOptionsOf(
  accounts: readonly ReceivableAccount[],
  partyName: (partyId: string | undefined) => string | undefined,
): GuidedSelectOption[] {
  return accounts.map((entry) => ({
    value: entry.account,
    label: `${entry.account} · ${partyName(entry.counterparty) ?? entry.counterparty ?? '对方未记'} · ${entry.currency}`,
  }));
}

/** 能进这张单的费用：这个账户上已确认、没被替代、还没在哪张未作废的单上、归属日不晚于本期最后归属日。按归属日、费用标识排。 */
export function publishableChargesOf(
  charges: readonly CustomerChargeRecord[],
  account: string,
  lastAttributionDate: string,
): CustomerChargeRecord[] {
  return charges
    .filter(
      (row) =>
        row.stage === 'CONFIRMED' &&
        row.superseded !== true &&
        !row.billedOn &&
        row.settlementAccount === account &&
        row.attributionDate !== undefined &&
        row.attributionDate <= lastAttributionDate,
    )
    .sort((left, right) => (left.attributionDate ?? '').localeCompare(right.attributionDate ?? '') || left.charge.localeCompare(right.charge));
}

/** 勾上的那几笔的结算金额合计，最小单位。读不出的金额不计（服务端照样会对）。 */
export function pickedTotalMinor(charges: readonly CustomerChargeRecord[], picked: ReadonlySet<string>): bigint {
  return charges.reduce((sum, row) => (picked.has(row.charge) && /^\d+$/.test(row.settlementAmount) ? sum + BigInt(row.settlementAmount) : sum), 0n);
}

/** 勾选变了写回表单的那几格：费用标识（照列表的顺序）与按合计照元写的申明总额。币种小数位还没读到时申明总额留空。 */
export function publicationPatch(
  charges: readonly CustomerChargeRecord[],
  picked: ReadonlySet<string>,
  currency: string,
  names: RefdataNames = currentRefdataNames(),
): GuidedFormValues {
  const scale = currencyMinorScale(currency, names);
  return {
    charges: charges.filter((row) => picked.has(row.charge)).map((row) => row.charge),
    declaredTotal: scale === undefined ? '' : majorOfMinor(pickedTotalMinor(charges, picked), scale),
  };
}

/** 申明总额这一格的本地检查：照元写，小数位不多于币种的。0 也收——勾上带走调整与赔付时费用可以一笔都不列。 */
export function declaredTotalProblem(raw: unknown, currency: unknown, names: RefdataNames = currentRefdataNames()): string | null {
  const scale = currencyMinorScale(String(currency ?? ''), names);
  if (scale === undefined) return '先选结算账户；币种的小数位还没读到时稍后再填申明总额';
  if (minorOfMajor(String(raw ?? ''), scale) === null) {
    return scale === 0 ? '申明总额照元写，这个币种没有小数' : `申明总额照元写，例如 96.00；小数至多 ${scale} 位`;
  }
  return null;
}

/** 提交前把申明总额从元换成最小单位的整数串；换不成的原样交，由服务端答格式不对。 */
export function statementPublicationSnapshot(snapshot: unknown, names: RefdataNames = currentRefdataNames()): unknown {
  if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot)) return snapshot;
  const body = snapshot as Record<string, unknown>;
  const scale = currencyMinorScale(String(body.currency ?? ''), names);
  const minor = scale === undefined ? null : minorOfMajor(String(body.declaredTotal ?? ''), scale);
  return minor === null ? body : { ...body, declaredTotal: minor.toString() };
}

/**
 * 发布那一口的表单：读到了应收账户就把账户换成下拉、币种随账户带出不再手填；费用格总由表单下面的勾选写，不画输入框。读不到
 * 账户册时账户与币种照旧手填。
 */
export function statementPublicationFormWith(form: GuidedFormDefinition, accountOptions: readonly GuidedSelectOption[]): GuidedFormDefinition {
  return {
    ...form,
    fields: form.fields.map((field) => {
      if (field.path === 'charges') return { ...field, carried: true };
      if (accountOptions.length === 0) return field;
      if (field.path === 'account') return { ...field, kind: 'select', options: accountOptions, hint: '应收结算账户：账户 · 对方 · 币种' };
      if (field.path === 'currency') return { ...field, carried: true };
      return field;
    }),
  };
}

/** 对账页的几口里把发布那一口换成上面的表单，再挂上表单下面的勾选。 */
export function statementPublicationTargetsWith(
  targets: readonly RegistrationTarget[],
  accountOptions: readonly GuidedSelectOption[],
  companion: RegistrationTarget['formCompanion'],
): RegistrationTarget[] {
  return targets.map((target) =>
    target.id !== statementPublicationTarget || !target.form
      ? target
      : { ...target, form: statementPublicationFormWith(target.form, accountOptions), formCompanion: companion },
  );
}
