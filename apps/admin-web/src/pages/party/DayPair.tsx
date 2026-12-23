import { inputClass } from './party-workspace-parts';
import { Hint, Slot } from './PublicationRun';

/** 从哪天起、到哪天（含）：两格都按天填，值是 `YYYY-MM-DD`，空串是没填。日子落成哪个时刻由各张表单自己定。 */
export function DayPair({
  from,
  to,
  issues = {},
  hints = {},
  onFrom,
  onTo,
}: {
  from: string;
  to: string;
  issues?: { from?: string; to?: string };
  hints?: { from?: string; to?: string };
  onFrom: (day: string) => void;
  onTo: (day: string) => void;
}) {
  const day = (label: string, value: string, issue: string | undefined, hint: string | undefined, onChange: (day: string) => void) => (
    <Slot label={label} issue={issue}>
      <input type="date" max="9999-12-30" className={inputClass} value={value} data-wrong={issue ? '' : undefined} onChange={(e) => onChange(e.target.value)} />
      {hint ? <Hint>{hint}</Hint> : null}
    </Slot>
  );
  return (
    <div className="grid grid-cols-2 gap-3">
      {day('从哪天起', from, issues.from, hints.from, onFrom)}
      {day('最后一天（含）', to, issues.to, hints.to ?? '空着就是长期有效', onTo)}
    </div>
  );
}
