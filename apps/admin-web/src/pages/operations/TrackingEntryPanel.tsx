import { useMemo, useState } from 'react';
import { RegistrationPanel } from '../../components/registration';
import {
  submitTrackingEntries,
  trackingEntryEndpoint,
  trackingEntryFormHint,
  trackingEntryFormWith,
  trackingEntryHint,
  trackingEntryLines,
  trackingEntryOutcomeLabels,
  trackingEntryProblemNote,
  trackingEntryTitle,
} from './tracking-entry';

/**
 * 录入承运商轨迹：登记面板加一段逐条答复。面板自己只示整批那一格答复，一批里各条各答各的，所以在下面逐条列出来。
 */
export function TrackingEntryPanel({ sources }: { sources: readonly string[] }) {
  const [lines, setLines] = useState<string[]>([]);
  const form = useMemo(() => trackingEntryFormWith(sources.map((source) => ({ value: source, label: source }))), [sources]);
  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <RegistrationPanel
        moduleId="effective-time-judgment"
        title={trackingEntryTitle}
        endpoint={`POST ${trackingEntryEndpoint}`}
        snapshotHint={trackingEntryFormHint}
        form={form}
        snapshotFallback={trackingEntryHint}
        submit={async (snapshot) => {
          const answer = await submitTrackingEntries(snapshot);
          // 没形成答复（整批没处理）时把上一批的逐条结果清掉，不让旧结果挂在新一次提交下面。
          setLines(answer.kind === 'outcome' ? trackingEntryLines(answer.body) : []);
          return answer;
        }}
        outcomeLabels={trackingEntryOutcomeLabels}
        problemNote={trackingEntryProblemNote}
      />
      {lines.length > 0 ? (
        <ul className="shrink-0 max-h-48 overflow-auto border-t border-idpxyz-border px-4 py-3 type-body space-y-1" aria-label="各条的结果">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
