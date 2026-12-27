// 一件货在网点的经过：收货、认是谁的、称重、装袋、交出去，几本册并成一串。纯逻辑，不带 React。

import type { ActualMeasurementRecord, ConsolidationMemberRecord, PhysicalControlTransitionRecord, ReceptionRecord } from './records-api';
import { sizeText, weightText } from './handling-units';

export interface UnitRecords {
  receptions: readonly ReceptionRecord[];
  measurements: readonly ActualMeasurementRecord[];
  moves: readonly ConsolidationMemberRecord[];
  transitions: readonly PhysicalControlTransitionRecord[];
}
export interface UnitEvent {
  key: string;
  at: string;
  text: string;
  note?: string;
  /** 办的人：操作证据原样，画的时候换成姓名。 */
  by?: string;
}
export interface HistoryNames {
  place: (code: string | undefined) => string;
  parcel: (parcel: string) => string;
}

function receptionEvents(rows: readonly ReceptionRecord[], { place, parcel }: HistoryNames): UnitEvent[] {
  const chains = new Map<string, ReceptionRecord[]>();
  // 补录、再核对与指定各记一版，来源各是各的，怎么收的那几格照抄头一版：照那几格归成同一次收货。
  for (const row of rows) {
    const chain = [row.node, row.receivedAt, row.deliveredBy].join('|');
    chains.set(chain, [...(chains.get(chain) ?? []), row]);
  }
  return [...chains.values()].flatMap((versions) => {
    versions.sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt));
    return versions.map((row, index): UnitEvent => {
      const key = `${row.sourceId}/${row.recordedAt}`;
      const known = row.association ? `认出来了，是 ${parcel(row.association)} 的` : row.kind === 'INTAKE_FORMED' ? '认出来了' : '';
      if (index === 0) return { key, at: row.receivedAt, text: `在 ${place(row.node)} 收下，${row.deliveredBy} 送来的`, note: known || '没认出来是谁的', by: row.enteredBy };
      const before = versions[index - 1];
      if (row.disposition && row.disposition.unit !== row.unit && row.disposition.disposedVersion !== before.disposition?.disposedVersion)
        return { key, at: row.recordedAt, text: `${row.disposition.parcel ? parcel(row.disposition.parcel) : '那件包裹'} 定给了另一件货 ${row.disposition.unit}，这一件不是它`, note: row.disposition.basis, by: row.disposition.operator };
      if (row.disposition && row.disposition.disposedVersion !== before.disposition?.disposedVersion)
        return {
          key,
          at: row.recordedAt,
          text: row.disposition.parcel ? `指定了是 ${parcel(row.disposition.parcel)} 的` : '看过货，号码对上的那几件都不是',
          note: row.disposition.basis,
          by: row.disposition.operator,
        };
      if (row.markSupplement && row.markSupplement.mark !== before.markSupplement?.mark)
        return { key, at: row.recordedAt, text: `补录了号码 ${row.markSupplement.mark}，${known || '还是没认出来'}`, note: row.markSupplement.basis, by: row.markSupplement.recordedBy };
      return { key, at: row.recordedAt, text: `又认了一次，${known || '还是没认出来'}` };
    });
  });
}

export function unitHistoryOf({ receptions, measurements, moves, transitions }: UnitRecords, names: HistoryNames): UnitEvent[] {
  return [
    ...receptionEvents(receptions, names),
    ...measurements.flatMap((row): UnitEvent[] => [
      { key: row.sourceId, at: row.occurredAt, text: `称重 ${weightText(row)}，${sizeText(row)}`, note: [names.place(row.location), `${row.performedBy} 称的`, row.voided && !row.voiding ? '后来作废了' : ''].filter(Boolean).join(' · ') },
      ...(row.voiding ? [{ key: `${row.sourceId}/voided`, at: row.voiding.recordedAt, text: `作废了 ${weightText(row)} 这一次称重`, note: [row.voiding.reason, `${row.voiding.performedBy} 作废的`].join(' · ') }] : []),
    ]),
    ...moves.map((row): UnitEvent => ({ key: row.sourceId, at: row.occurredAt, text: row.action === 'ADD_MEMBER' ? `装进 ${row.unitId}` : `从 ${row.unitId} 取出来`, note: row.performedBy ? `${row.performedBy} 办的` : '', by: row.enteredBy })),
    // 没推进的那几版交接没有动到这件货在网点的状态，去查处在运输班次那边。
    ...transitions
      .filter(({ outcome }) => outcome === 'ADVANCED')
      .map((row): UnitEvent => ({ key: `${row.handoverObject}/${row.handoverScope}/${row.handoverVersion}/${row.direction}`, at: row.transferredAt ?? row.occurredAt, text: row.direction === 'OUT' ? `从 ${names.place(row.node)} 交出去了` : `交接到 ${names.place(row.node)}` })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
