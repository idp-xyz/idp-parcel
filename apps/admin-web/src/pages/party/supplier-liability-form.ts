// 供应商协议「责任条款」一节的草稿：向它提索赔的期限、它赔多少。没有行就是这一版没约定，整节不送。纯函数，node:test 直接跑。

import {
  claimCompensationDraftOf,
  claimCompensationPayloadOf,
  compensationRowLocalProblems,
  compensationRowPaths,
  type ClaimCompensationDraft,
} from './claim-compensation-form';
import type { ScaleOf } from './claim-compensation-terms';
import type { SupplierClaimLimitPayload, SupplierLiabilityPayload } from './publication-draft-api';
import { integerOf, integerProblem } from './publication-form-shared';

export interface SupplierClaimLimitDraft {
  /** 空即管全部类型。 */
  claimKind: string;
  startsFrom: string;
  noticeDays: string;
  claimDays: string;
  calendar: string;
  countsWhen: string;
}

export interface SupplierLiabilityDraft {
  claimLimits: SupplierClaimLimitDraft[];
  compensations: ClaimCompensationDraft[];
}

export function emptySupplierLiability(): SupplierLiabilityDraft {
  return { claimLimits: [], compensations: [] };
}

/** 新加的一行照上一行的时区与「哪一步算提出」填：同一份协议里这两样几乎总是同一个。 */
export function nextSupplierClaimLimit(rows: readonly SupplierClaimLimitDraft[]): SupplierClaimLimitDraft {
  const last = rows[rows.length - 1];
  return { claimKind: '', startsFrom: '', noticeDays: '', claimDays: '', calendar: last?.calendar ?? '', countsWhen: last?.countsWhen ?? '' };
}

export function supplierLiabilityDraftOf(liability: SupplierLiabilityPayload | undefined, scaleOf?: ScaleOf): SupplierLiabilityDraft {
  return {
    claimLimits: (liability?.claimLimits ?? []).map((row) => ({
      claimKind: row.claimKind ?? '',
      startsFrom: row.startsFrom,
      noticeDays: row.noticeDays ? String(row.noticeDays) : '',
      claimDays: row.claimDays === undefined ? '' : String(row.claimDays),
      calendar: row.calendar,
      countsWhen: row.countsWhen,
    })),
    compensations: (liability?.compensations ?? []).map((row) => claimCompensationDraftOf(row, scaleOf)),
  };
}

export const supplierLiabilityPath = 'supplierAgreement.liability';
export const claimLimitPath = (index: number) => `${supplierLiabilityPath}.claimLimits[${index}]`;
export const supplierCompensationPath = (index: number) => `${supplierLiabilityPath}.compensations[${index}]`;

const limitKeys = ['claimKind', 'startsFrom', 'noticeDays', 'claimDays', 'calendar', 'countsWhen'] as const;

/** 这一节认领的路径，按当时的行数现算；SupplierLiabilityFields 显问题的就是这几条。 */
export function supplierLiabilityPaths(draft: SupplierLiabilityDraft): string[] {
  return [
    supplierLiabilityPath,
    ...draft.claimLimits.flatMap((_, index) => [claimLimitPath(index), ...limitKeys.map((key) => `${claimLimitPath(index)}.${key}`)]),
    ...draft.compensations.flatMap((row, index) => compensationRowPaths(row, supplierCompensationPath(index))),
  ];
}

/** 编不进载荷的格：天数不是整数、百分数与金额换不了。别的由服务端答。 */
export function supplierLiabilityLocalProblems(draft: SupplierLiabilityDraft, scaleOf?: ScaleOf): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  draft.claimLimits.forEach((row, index) => {
    for (const key of ['noticeDays', 'claimDays'] as const) {
      const problem = integerProblem(row[key]);
      if (problem !== null) problems[`${claimLimitPath(index)}.${key}`] = [problem];
    }
  });
  draft.compensations.forEach((row, index) => Object.assign(problems, compensationRowLocalProblems(row, supplierCompensationPath(index), scaleOf)));
  return problems;
}

export function supplierClaimLimitPayloadOf(row: SupplierClaimLimitDraft): SupplierClaimLimitPayload {
  const item: SupplierClaimLimitPayload = { startsFrom: row.startsFrom.trim(), calendar: row.calendar.trim(), countsWhen: row.countsWhen.trim() };
  const claimKind = row.claimKind.trim();
  if (claimKind !== '') item.claimKind = claimKind;
  const noticeDays = integerOf(row.noticeDays);
  if (noticeDays !== undefined) item.noticeDays = noticeDays;
  const claimDays = integerOf(row.claimDays);
  if (claimDays !== undefined) item.claimDays = claimDays;
  return item;
}

/** 草稿 → 载荷：两张表都空时没有这一节；只填了一张就只送那一张。 */
export function supplierLiabilityPayloadOf(draft: SupplierLiabilityDraft, scaleOf?: ScaleOf): SupplierLiabilityPayload | undefined {
  if (draft.claimLimits.length === 0 && draft.compensations.length === 0) return undefined;
  const payload: SupplierLiabilityPayload = {};
  if (draft.claimLimits.length > 0) payload.claimLimits = draft.claimLimits.map(supplierClaimLimitPayloadOf);
  if (draft.compensations.length > 0) payload.compensations = draft.compensations.map((row) => claimCompensationPayloadOf(row, scaleOf));
  return payload;
}
