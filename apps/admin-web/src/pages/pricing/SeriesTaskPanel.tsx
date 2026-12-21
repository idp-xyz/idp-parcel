import { useRef, type ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { accessRefusalHeadline, isOperatorRefusal } from '../../auth/access-refusal';
import { useAnswer } from '../../query/answers';
import {
  listReferenceSeries,
  type ReferenceSeriesCoverageRecord,
  type ReferenceSeriesListResponseBody,
  type ReferenceSeriesRecord,
} from './api';
import { seriesConditions, type SeriesKey } from './catalogue-filter';
import { pricingAnswersDomain } from './pricing-writes';
import { SeriesRegistrationForm } from './SeriesRegistrationForm';
import { SeriesReviewPanel } from './SeriesReviewPanel';
import { SeriesScheduleForm } from './SeriesScheduleForm';
import { correctionDraftOf, nextPeriodDraftOf } from './series-form';
import { versionToCompare, versionToReview } from './series-values';

/** 从行上开的一件事。复核不点名版本时，看等复核里最新的那一版。 */
export type SeriesTask =
  | { kind: 'review'; series: SeriesKey; version?: string }
  | { kind: 'correct'; series: SeriesKey; version: string }
  | { kind: 'next'; series: SeriesKey; row: ReferenceSeriesCoverageRecord; asOf: string }
  | { kind: 'schedule'; series: SeriesKey; row: ReferenceSeriesCoverageRecord; asOf: string };

/**
 * 从行上开的那件事占满整页，做完点「返回」回到原来那张表。表单与要核对的期次都比一条抽屉宽，压在列表下面会把列表挤没。
 *
 * 打开时现问一遍这条序列的各版本：预填与对照都要对着此刻的册子，缓存里那份可能是别人登记新版之前问到的。问到之后就钉住那一份，
 * 登记或复核成功引起的重取不会把手里的表单换掉。
 */
export function SeriesTaskPanel({ task, onDone, onClose }: { task: SeriesTask; onDone: () => void; onClose: () => void }) {
  if (task.kind === 'schedule') {
    return (
      <div className="flex-1 overflow-auto">
        <SeriesScheduleForm row={task.row} asOf={task.asOf} onRecorded={onDone} onClose={onClose} />
      </div>
    );
  }
  return <SeriesVersionTask task={task} onDone={onDone} onClose={onClose} />;
}

function SeriesVersionTask({
  task,
  onDone,
  onClose,
}: {
  task: Exclude<SeriesTask, { kind: 'schedule' }>;
  onDone: () => void;
  onClose: () => void;
}) {
  const { answer } = useAnswer(
    [pricingAnswersDomain, 'series-versions', task.series.seriesId, task.series.kind],
    () => listReferenceSeries({ ...seriesConditions({ focus: task.series, keyword: '' }), pageSize: 200 }),
    { fresh: true },
  );
  const opened = useRef<ReferenceSeriesListResponseBody | null>(null);
  if (opened.current === null && answer?.kind === 'outcome') opened.current = answer.body;
  const versions = opened.current?.series;

  if (versions === undefined) {
    const note =
      answer === null
        ? '正在读取这一项的各版本…'
        : isOperatorRefusal(answer)
          ? `没读到各版本：${accessRefusalHeadline(answer.kind)}`
          : '没读到各版本，稍后再试。';
    return <TaskNote text={note} onClose={onClose} />;
  }

  const named = (version: string | undefined) => versions.find((row) => row.seriesVersion === version);
  let body: TaskBody;
  switch (task.kind) {
    case 'review':
      body = reviewBody(task.version === undefined ? versionToReview(versions) : named(task.version), versions, onDone, onClose);
      break;
    case 'correct': {
      const row = named(task.version);
      body = row
        ? { content: <SeriesRegistrationForm initialDraft={correctionDraftOf(row, versions)} onRecorded={onDone} onClose={onClose} /> }
        : { missing: `没找到版本 ${task.version}，回到列表刷新后再试。` };
      break;
    }
    case 'next': {
      const base = named(task.row.inForce?.version);
      body = base
        ? {
            content: (
              <SeriesRegistrationForm
                initialDraft={nextPeriodDraftOf(base, versions, task.row.schedule, task.asOf)}
                onRecorded={onDone}
                onClose={onClose}
              />
            ),
          }
        : { missing: '没找到在用的那一版，回到列表刷新后再试。' };
    }
  }
  return 'content' in body ? <div className="flex-1 overflow-auto">{body.content}</div> : <TaskNote text={body.missing} onClose={onClose} />;
}

type TaskBody = { content: ReactNode } | { missing: string };

function reviewBody(
  target: ReferenceSeriesRecord | undefined,
  versions: readonly ReferenceSeriesRecord[],
  onDone: () => void,
  onClose: () => void,
): TaskBody {
  if (target === undefined) return { missing: '这一项现在没有等复核的版本，可能刚有同事复核过。' };
  return {
    content: <SeriesReviewPanel target={target} base={versionToCompare(target, versions)} onReviewed={onDone} onClose={onClose} />,
  };
}

function TaskNote({ text, onClose }: { text: string; onClose: () => void }) {
  return (
    <div className="flex items-center gap-3 p-4 type-body text-idpxyz-textMuted">
      {text}
      <Button variant="outline" onClick={onClose}>
        返回
      </Button>
    </div>
  );
}
