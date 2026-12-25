import { useMemo } from 'react';
import { useAnswer } from '../../query/answers';
import { everyPage } from '../customs/every-page';
import { listTrackingProjections, type TrackingProjectionRecord } from '../visibility/api';
import { listETAPredictions, type ETAPredictionRecord } from '../visibility/eta-predictions';
import { listCarrierTraces, traceConditions, type CarrierTraceRecord } from './tracking-registers';

// 一页包裹各自走到哪、预计几时到、还有几条等定时间：各问一次，不逐件去问。

const grouped = <Row>(rows: readonly Row[] | undefined, parcelOf: (row: Row) => string): ReadonlyMap<string, Row[]> | null => {
  if (!rows) return null;
  const found = new Map<string, Row[]>();
  for (const row of rows) found.set(parcelOf(row), [...(found.get(parcelOf(row)) ?? []), row]);
  return found;
};
const keyOf = (parcels: readonly string[]) => [...new Set(parcels)].sort();
const rowsOf = <Row>(answer: { kind: string; body?: unknown } | null) => (answer?.kind === 'outcome' ? (answer.body as Row[]) : undefined);

/** 读到以前、没有读到时是 null：说「没有」要等读到了才说。 */
export function useEtas(parcels: readonly string[], enabled = true) {
  const ids = keyOf(parcels);
  const { answer, retry } = useAnswer(
    ['visibility', 'etas-of', ids.join('|')],
    () =>
      everyPage(
        (after) => listETAPredictions({ filters: { parcel: ids }, pageSize: 200 }, after),
        (body) => body.predictions ?? [],
      ),
    { enabled: enabled && ids.length > 0 },
  );
  const rows = rowsOf<ETAPredictionRecord>(answer);
  return { of: useMemo(() => grouped(rows, (row) => row.parcel), [rows]), failed: !!answer && answer.kind !== 'outcome', retry };
}
export function useWaitingTraces(parcels: readonly string[], enabled = true) {
  const ids = keyOf(parcels);
  const { answer, retry } = useAnswer(
    ['operations', 'waiting-traces', ids.join('|')],
    () =>
      everyPage(
        (after) => listCarrierTraces(traceConditions('pending', { filters: { object: ids }, pageSize: 200 }), after),
        (body) => body.facts ?? [],
      ),
    { enabled: enabled && ids.length > 0 },
  );
  const rows = rowsOf<CarrierTraceRecord>(answer);
  return { of: useMemo(() => grouped(rows, (row) => row.object), [rows]), failed: !!answer && answer.kind !== 'outcome', retry };
}
export function useProjections(parcels: readonly string[], enabled = true) {
  const ids = keyOf(parcels);
  const { answer, retry } = useAnswer(
    ['visibility', 'projections-of', ids.join('|')],
    () =>
      everyPage(
        (after) => listTrackingProjections({ sort: '-lastMovedAt', filters: { parcel: ids }, pageSize: 200 }, after),
        (body) => body.projections ?? [],
      ),
    { enabled: enabled && ids.length > 0 },
  );
  const rows = rowsOf<TrackingProjectionRecord>(answer);
  return { of: useMemo(() => (rows ? new Map(rows.map((row) => [row.parcel, row])) : null), [rows]), failed: !!answer && answer.kind !== 'outcome', retry };
}
