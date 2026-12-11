// 待建清关单签的行与空态（纯函数，node:test 直接跑）。一行是一件包裹的一侧配一条可用规则：同一侧登了几条要建案的规则时各占
// 一行，每行的「建立清关单」带的就是那一条——辖区与国家之间没有登记册，选哪条由人对着国家定，页面不猜。

import type { PendingCaseParcelBody, PendingCaseParcelsResponseBody } from './api';
import type { RegisterRow } from './register-rows';
import { formatInstant } from '../catalogue-view';

export const pendingCaseSideWords: Record<PendingCaseParcelBody['direction'], string> = { EXPORT: '出口', IMPORT: '进口' };

export function pendingCaseRows(parcels: readonly PendingCaseParcelBody[]): RegisterRow[] {
  return parcels.flatMap((parcel) =>
    parcel.candidates.map((candidate) => ({
      // 行键以 pending: 起头，decision-forms 的 customsDecisionPrefill 按它认出这一行给建立清关单带哪几格。
      key: `pending:${parcel.parcel}:${parcel.direction}:${candidate.jurisdiction}:${candidate.procedure}`,
      values: {
        waybill: parcel.documentNumber ?? '—',
        parcel: parcel.parcel,
        side: pendingCaseSideWords[parcel.direction],
        direction: parcel.direction,
        route: `${parcel.senderCountry} → ${parcel.deliveryCountry}`,
        country: parcel.country,
        jurisdiction: candidate.jurisdiction,
        procedure: candidate.procedure,
        candidates:
          parcel.candidates.length > 1
            ? `这一侧登了 ${parcel.candidates.length} 条要建清关单的规则，按${parcel.country}选对的那一条`
            : '',
        submittedAt: formatInstant(parcel.submittedAt),
        shipmentRequest: parcel.shipmentRequest,
        customer: parcel.customer,
        basis: candidate.basis,
      },
    })),
  );
}

/** 一页的摘要：行数、涉及几件包裹、几条要建清关单的规则；还有没列出的照实说。 */
export function pendingCaseSummary(body: PendingCaseParcelsResponseBody): string {
  const parcels = new Set(body.parcels.map((parcel) => parcel.parcel)).size;
  const sides = body.parcels.length;
  const base = `${parcels} 件包裹 · ${sides} 侧待建 · 要建清关单的规则 ${body.requiredRules} 条`;
  return body.truncated ? `${base} · 还有没列出的，先建完这些再刷新` : base;
}

/** 空态分两种：租户一条要建清关单的规则都没登，与登了而都已建好。两者续办完全不同，不能共用一句。 */
export function pendingCaseEmpty(body: PendingCaseParcelsResponseBody | null): { title: string; description: string } {
  if (body && body.requiredRules === 0) {
    return {
      title: '还没有登记要建清关单的规则',
      description: '合规规则里「何时要立清关单」没有一条答要建，所以这里不列任何运单。跨境运单要清关的，先去登规则。',
    };
  }
  return {
    title: '没有待建的清关单',
    description: '已受理的跨境运单，凡登了要建清关单的那一侧，都已经建了清关单。',
  };
}
