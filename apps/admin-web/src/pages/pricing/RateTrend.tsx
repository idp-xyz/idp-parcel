import { useRef, useState, type PointerEvent } from 'react';
import { dayText, untilText } from '../party/party-network';
import type { SeriesPeriodRecord } from './api';
import { seriesValueText } from './series-values';

const width = 440;
const height = 96;
const pad = { top: 10, bottom: 18, left: 2, right: 2 };

/** 一项的数值怎么一路变过来：每期从起点起横着走，到下一期才跳。空着的日子断开。指着哪儿就说哪一期；数值表就在它下面。 */
export function RateTrend({ periods, kind, currency, now }: { periods: readonly SeriesPeriodRecord[]; kind: string; currency?: string; now: number }) {
  const [at, setAt] = useState<number | null>(null);
  const box = useRef<SVGSVGElement>(null);
  const points = periods.map((p) => ({ ...p, from: Date.parse(p.startsAt), to: p.endsAt ? Date.parse(p.endsAt) : null, y: Number(p.value) })).filter((p) => Number.isFinite(p.y) && Number.isFinite(p.from));
  if (points.length < 2) return null;
  const first = points[0].from;
  const last = points[points.length - 1];
  // 末期一直用着的画到今天；今天还没到它的，给它留出一期的宽度。
  const end = last.to ?? (last.from < now ? now : last.from + (last.from - first) / (points.length - 1));
  const low = Math.min(...points.map((p) => p.y));
  const high = Math.max(...points.map((p) => p.y));
  const x = (t: number) => pad.left + ((t - first) / (end - first)) * (width - pad.left - pad.right);
  const y = (v: number) => (high === low ? (height - pad.bottom + pad.top) / 2 : height - pad.bottom - ((v - low) / (high - low)) * (height - pad.top - pad.bottom));
  let path = '';
  points.forEach((p, i) => {
    const joined = i > 0 && points[i - 1].to === p.from;
    path += `${joined ? 'L' : 'M'}${x(p.from).toFixed(1)} ${y(p.y).toFixed(1)}H${x(p.to ?? end).toFixed(1)}`;
  });
  const move = (e: PointerEvent) => {
    const rect = box.current?.getBoundingClientRect();
    if (!rect) return;
    const t = first + (((e.clientX - rect.left) / rect.width) * width - pad.left) * ((end - first) / (width - pad.left - pad.right));
    const found = points.reduce((best, p, i) => (p.from <= t ? i : best), 0);
    setAt(found);
  };
  const shown = at === null ? null : points[at];
  const today = now > first && now < end ? x(now) : null;
  return (
    <figure className="relative m-0" aria-label={`从 ${dayText(points[0].startsAt)} 到 ${dayText(last.startsAt)} 的变化，最低 ${seriesValueText(kind, points.find((p) => p.y === low)!.value, currency)}，最高 ${seriesValueText(kind, points.find((p) => p.y === high)!.value, currency)}`}>
      <svg ref={box} viewBox={`0 0 ${width} ${height}`} className="block w-full" aria-hidden onPointerMove={move} onPointerLeave={() => setAt(null)}>
        <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} stroke="var(--idpxyz-border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {today !== null ? <line x1={today} x2={today} y1={pad.top - 6} y2={height - pad.bottom} stroke="var(--idpxyz-breadcrumb)" strokeWidth={1} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" /> : null}
        {shown ? <rect x={x(shown.from)} width={Math.max(2, x(shown.to ?? end) - x(shown.from))} y={pad.top - 6} height={height - pad.bottom - pad.top + 6} fill="var(--idpxyz-hover)" /> : null}
        <path d={path} fill="none" stroke="var(--idpxyz-accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        {shown ? <circle cx={x(shown.from)} cy={y(shown.y)} r={4} fill="var(--idpxyz-accent)" stroke="var(--idpxyz-bg)" strokeWidth={2} /> : null}
      </svg>
      <figcaption className="relative flex justify-between type-caption tabular-nums text-idpxyz-breadcrumb">
        {today !== null && !shown && today > width * 0.25 && today < width * 0.72 ? (
          <span className="absolute -translate-x-1/2" style={{ left: `${(today / width) * 100}%` }}>
            今天
          </span>
        ) : null}
        {shown ? (
          <span className="text-idpxyz-text">
            {dayText(shown.startsAt)} 起 {seriesValueText(kind, shown.value, currency)}
          </span>
        ) : (
          <span>{dayText(points[0].startsAt)}</span>
        )}
        <span>{shown ? '' : last.to ? untilText(last.endsAt!) : last.from > now ? dayText(last.startsAt) : '今天'}</span>
      </figcaption>
    </figure>
  );
}
