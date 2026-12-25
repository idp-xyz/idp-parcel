import { useAnswer } from '../../query/answers';
import { labelFor } from '../../vocabulary/status';
import { shortInstant } from './shipment-journey';
import { findCurrentProjection, listTrackingProjections, type TrackingProjectionRecord } from '../visibility/api';
import { timelineOf } from '../visibility/tracking-list';
import { lookUpParcelNumbers, parcelNumbersPerRequest, type ShipmentRequestSummary } from './api';
import { parcelIdBatches } from './parcel-numbers';

/** 一页最多替这么多件问走到哪一步；一票几百件的照旧只写状态。 */
const parcelsAsked = 300;
const parcelsPerRequest = 100;

/** 几件走到不同的地方时，走得最靠后的说在前头，各有几件写在后面。 */
export function stepWord(records: readonly TrackingProjectionRecord[]): string {
  const steps = new Map<string, { count: number; at: string }>();
  for (const record of records) {
    const entries = timelineOf(record.entries);
    const milestone = entries.find((entry) => entry.milestone)?.milestone;
    if (!milestone) continue;
    const word = labelFor(milestone);
    const at = entries[0].occurredAt;
    const step = steps.get(word);
    steps.set(word, { count: (step?.count ?? 0) + 1, at: step && step.at > at ? step.at : at });
  }
  const sorted = [...steps].sort(([, a], [, b]) => (a.at < b.at ? 1 : -1));
  if (!sorted.length) return '';
  if (sorted.length === 1) return `${sorted[0][0]} ${sorted[0][1].at ? shortInstant(sorted[0][1].at) : ''}`.trim();
  return sorted.map(([word, { count }]) => `${word} ${count} 件`).join('、');
}

async function readSteps(ids: readonly string[]): Promise<Map<string, string>> {
  const parcelsOf = new Map<string, string[]>();
  for (const batch of parcelIdBatches(ids, parcelNumbersPerRequest)) {
    const answer = await lookUpParcelNumbers(batch);
    if (answer.kind !== 'outcome') continue;
    for (const match of answer.body.matches) if (!match.cancelled) parcelsOf.set(match.shipmentRequestId, [...new Set([...(parcelsOf.get(match.shipmentRequestId) ?? []), match.parcel])]);
  }
  // 整票整票地问：一票里只问到几件会把它说成别的样子。
  const asked: string[] = [];
  const shipments: string[] = [];
  for (const [shipment, parcels] of parcelsOf) {
    if (asked.length + parcels.length > parcelsAsked) continue;
    asked.push(...parcels);
    shipments.push(shipment);
  }
  const records = new Map<string, TrackingProjectionRecord>();
  await Promise.all(
    parcelIdBatches(asked, parcelsPerRequest).map(async (batch) => {
      if (batch.length === 1) {
        const answer = await findCurrentProjection(batch[0]);
        if (answer.kind === 'outcome' && 'projection' in answer.body && answer.body.projection) records.set(batch[0], answer.body.projection);
        return;
      }
      const answer = await listTrackingProjections({ filters: { parcel: batch }, pageSize: 200 });
      // 旧后端给几件也只答头一件、形状也不同：没有这张清单就当没读到。
      if (answer.kind === 'outcome' && Array.isArray(answer.body.projections)) for (const record of answer.body.projections) records.set(record.parcel, record);
    }),
  );
  return new Map(shipments.map((shipment) => [shipment, stepWord((parcelsOf.get(shipment) ?? []).flatMap((parcel) => records.get(parcel) ?? []))]));
}

/** 已受理、还没走完的那几票各走到哪一步。读不到的不写。 */
export function useShipmentSteps(rows: readonly ShipmentRequestSummary[]): ReadonlyMap<string, string> {
  const ids = rows.filter((row) => row.state === 'ACCEPTED' && !(row.completion && row.completion.finalized >= row.completion.total)).map((row) => row.shipmentRequestId);
  const { answer } = useAnswer<Map<string, string>>(['visibility', 'shipment-steps', ids.join(',')], async () => ({ kind: 'outcome', status: 200, body: await readSteps(ids) }), { enabled: ids.length > 0 });
  return answer?.kind === 'outcome' ? answer.body : none;
}
const none: ReadonlyMap<string, string> = new Map();
