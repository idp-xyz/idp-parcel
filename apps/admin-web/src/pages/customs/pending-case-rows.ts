// 待建清关单签的行与空态（纯函数，node:test 直接跑）。一行是一件包裹的一侧配一条可用规则：同一侧有几条可用的规则时各占
// 一行，每行的「建立清关单」带的就是那一条。读口已按辖区覆盖把管不到这一侧国家的规则去掉；辖区没登覆盖的规则去不掉，
// 行上写明，由人对着国家核对，页面不猜。

import type { PendingCaseParcelBody, PendingCaseParcelsResponseBody } from './api';
import type { RegisterRow } from './register-rows';
import { formatInstant } from '../catalogue-view';
import { labelFor } from '../../vocabulary/status';

export const pendingCaseSideWords: Record<PendingCaseParcelBody['direction'], string> = { EXPORT: '出口', IMPORT: '进口' };

/**
 * 同一票委托的几件包裹在同一侧、同一条规则上还没建单的那几件，行上一起带给建案表单：关务义务按运单号写，分开建的话第二件会撞上
 * 辖区、方向、程序、义务四项相同的那一张。
 */
function waybillParcels(parcels: readonly PendingCaseParcelBody[], of: PendingCaseParcelBody, candidate: PendingCaseParcelBody['candidates'][number]) {
  return parcels
    .filter(
      (parcel) =>
        parcel.shipmentRequest === of.shipmentRequest &&
        parcel.direction === of.direction &&
        parcel.candidates.some((other) => other.jurisdiction === candidate.jurisdiction && other.procedure === candidate.procedure),
    )
    .map((parcel) => parcel.parcel);
}

/**
 * 清单被截断时可能只列了一部分包裹的那几票。读口按建单先后、同一委托相邻地列：列不下的从末尾截，末一票可能缺件；只扫了最近
 * 受理的一批时，起头那一票可能有几件落在没扫到的那一边。
 */
export function possiblyPartialShipments(body: PendingCaseParcelsResponseBody): ReadonlySet<string> {
  const partial = new Set<string>();
  if (body.parcels.length === 0) return partial;
  if (body.truncated) partial.add(body.parcels[body.parcels.length - 1].shipmentRequest);
  if (body.olderUnscanned) partial.add(body.parcels[0].shipmentRequest);
  return partial;
}

export function pendingCaseRows(parcels: readonly PendingCaseParcelBody[], partial: ReadonlySet<string> = new Set()): RegisterRow[] {
  return parcels.flatMap((parcel) =>
    parcel.candidates.map((candidate) => ({
      // 行键以 pending: 起头，decision-forms 的 customsDecisionPrefill 按它认出这一行给建立清关单带哪几格。
      key: `pending:${parcel.parcel}:${parcel.direction}:${candidate.jurisdiction}:${candidate.procedure}`,
      values: {
        waybill: parcel.documentNumber ?? '—',
        parcel: parcel.parcel,
        waybillParcels: waybillParcels(parcels, parcel, candidate).join('\n'),
        side: pendingCaseSideWords[parcel.direction],
        direction: parcel.direction,
        route: `${parcel.senderCountry} → ${parcel.deliveryCountry}`,
        country: parcel.country,
        jurisdiction: candidate.jurisdiction,
        procedure: candidate.procedure,
        candidates: candidateNote(parcel, candidate, partial.has(parcel.shipmentRequest)),
        submittedAt: formatInstant(parcel.submittedAt),
        shipmentRequest: parcel.shipmentRequest,
        customer: parcel.customer,
        basis: candidate.basis,
        finalOutcome: parcel.finalOutcome ? labelFor(parcel.finalOutcome) : '',
        finalAt: parcel.finalAt ? formatInstant(parcel.finalAt) : '',
      },
    })),
  );
}

/** 「规则」那一格：辖区登了覆盖的不用再核；没登的说明要核什么；几条并列时说清是几条。 */
function candidateNote(parcel: PendingCaseParcelBody, candidate: PendingCaseParcelBody['candidates'][number], partial: boolean): string {
  const notes: string[] = [];
  if (partial) notes.push('清单没列全，这一票可能还有别的包裹，建之前先核对');
  if (!candidate.coverageRegistered) notes.push(`这个辖区没登覆盖哪些国家，请核对它管不管${parcel.country}`);
  if (parcel.candidates.length > 1) notes.push(`这一侧有 ${parcel.candidates.length} 条可用的规则，选对的那一条`);
  return notes.join('；');
}

// 读口只扫最近受理的一批跨境运单；更早受理的没查到时，那几件不会因为刷新而出现，只能按包裹号去建。
const olderUnscannedNote = '更早受理的没有再查，那几件若还没建，到「运营决定」签用「建立清关单」按包裹号建';

/**
 * 一页的摘要：行数、涉及几件包裹、几条要建清关单的规则。更早受理的没查与还有没列出的分开说：前者这一批里列没列全说不准，
 * 只说没查；后者刷新就能看到。
 */
export function pendingCaseSummary(body: PendingCaseParcelsResponseBody): string {
  const parcels = new Set(body.parcels.map((parcel) => parcel.parcel)).size;
  const sides = body.parcels.length;
  const base = `${parcels} 件包裹 · ${sides} 侧待建 · 要建清关单的规则 ${body.requiredRules} 条`;
  if (body.olderUnscanned) return `${base} · 只查了最近受理的一批跨境运单，${olderUnscannedNote}`;
  return body.truncated ? `${base} · 还有没列出的，先建完这些再刷新` : base;
}

/** 已走完那一组的摘要：读口只列最近走完的一页，列不全时说清列了几侧。 */
export function endedCaseSummary(body: PendingCaseParcelsResponseBody): string {
  const scope = body.olderUnscanned ? '最近受理的一批里，' : '';
  const base = `${scope}${body.endedCount} 侧已走完、没建过清关单`;
  return body.endedCount > body.endedParcels.length ? `${base} · 这里列最近走完的 ${body.endedParcels.length} 侧` : base;
}

/**
 * 空态分三种：租户一条要建清关单的规则都没登；最近受理的一批都建了而更早的没查；登了而都已建好。续办各不相同，不能共用一句——
 * 更早的没查时说「都建了」，那几件就会没立案出境。
 */
export function pendingCaseEmpty(body: PendingCaseParcelsResponseBody | null): { title: string; description: string } {
  if (body && body.requiredRules === 0) {
    return {
      title: '还没有登记要建清关单的规则',
      description: '合规规则里「何时要立清关单」没有一条答要建，所以这里不列任何运单。跨境运单要清关的，先去登规则。',
    };
  }
  const ended = body && body.endedCount > 0 ? `另有 ${body.endedCount} 侧已经走完、一直没建过单，勾上面那一格查看。` : '';
  if (body?.olderUnscanned) {
    return {
      title: '最近受理的一批里没有待建的清关单',
      description: `只查了最近受理的一批，其中还没走完、登了要建清关单的那一侧都已经建了；${olderUnscannedNote}。${ended}`,
    };
  }
  if (ended !== '') {
    return {
      title: '没有待建的清关单',
      description: `还没走完的跨境运单，凡登了要建清关单的那一侧，都已经建了清关单。${ended}`,
    };
  }
  return {
    title: '没有待建的清关单',
    description: '已受理的跨境运单，凡登了要建清关单的那一侧，都已经建了清关单。',
  };
}
