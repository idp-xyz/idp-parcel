import { useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Input } from '@idpxyz/ui-primitives';
import { OperatorRefusalNote } from '../../components/states';
import { primaryActionClass } from '../../components/primary-action';
import type { ApiResult } from '../catalogue-api';
import { currentDisplayTimeZone } from '../moment';
import {
  registerSeriesPublicationSchedule,
  type ReferenceSeriesCoverageRecord,
  type SeriesPublicationScheduleBody,
} from './api';
import { problemNote } from './presentation';
import { missedStarts, periodMomentText, publicationCadenceLabels, publicationCadences } from './series-values';

const fieldLabel = 'mb-1 block type-body text-idpxyz-textMuted';
const selectClass =
  'w-full rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 py-1.5 type-value ' +
  'text-idpxyz-text focus:outline-none focus:border-idpxyz-accent';

const refusedFieldText: Record<string, string> = {
  cadence: '多久公布一次没选对',
  graceDays: '晚几天要填 0 到 31 的整数',
  timeZone: '时区不认得',
  seriesId: '这一项还没登记过数值，先登记第一期',
};

/**
 * 定一条序列的公布周期。它只管提醒：到了该有新一期的那天还没登，列表标出来、首页待办里出现；计价照旧用在用的数值，不因为它停算。
 * 登记册按版次追加，改周期就是再登一次，所以没有「编辑」与「删除」；不想再提醒就选「不定期」。
 */
export function SeriesScheduleForm({
  row,
  asOf,
  onRecorded,
  onClose,
}: {
  row: ReferenceSeriesCoverageRecord;
  asOf: string;
  onRecorded: () => void;
  onClose: () => void;
}) {
  const [cadence, setCadence] = useState(row.schedule?.cadence ?? '');
  const [grace, setGrace] = useState(String(row.schedule?.graceDays ?? 0));
  const [timeZone, setTimeZone] = useState(row.schedule?.timeZone ?? currentDisplayTimeZone());
  const [sending, setSending] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<SeriesPublicationScheduleBody> | null>(null);

  const irregular = cadence === 'IRREGULAR';
  const graceDays = irregular ? 0 : Number(grace);
  const graceStands = irregular || (/^\d{1,2}$/.test(grace.trim()) && graceDays <= 31);
  const zones = [...new Set([timeZone, currentDisplayTimeZone(), 'Asia/Shanghai', 'America/New_York', 'America/Los_Angeles', 'UTC'])];
  const lastPeriod = row.upcomingPeriod ?? row.currentPeriod ?? row.previousPeriod;
  const nextStart =
    cadence !== '' && !irregular && lastPeriod !== undefined
      ? missedStarts(lastPeriod.startsAt, { cadence, graceDays, timeZone }, lastPeriod.startsAt)[0]
      : undefined;
  const recorded = answer?.kind === 'outcome' && answer.body.outcome !== 'NOT_ACCEPTED';

  const change = (apply: () => void) => {
    apply();
    setAnswer(null);
  };
  const send = () => {
    setSending(true);
    void registerSeriesPublicationSchedule({ seriesId: row.seriesId, kind: row.kind, cadence, graceDays, timeZone }).then((result) => {
      setSending(false);
      setAnswer(result);
      if (result.kind === 'outcome' && result.body.outcome !== 'NOT_ACCEPTED') onRecorded();
    });
  };

  return (
    <Card className="m-4 max-w-3xl">
      <CardHeader>
        <CardTitle>
          定公布周期 <span className="font-mono type-value">{row.seriesId}</span>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="type-body leading-5 text-idpxyz-textMuted">
          告诉系统来源多久公布一次新数值。到了该有新一期的那天还没登，列表会标出来，首页待办里也会出现。它只用来提醒，不影响计价。
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block">
            <span className={fieldLabel}>多久公布一次 *</span>
            <select className={selectClass} value={cadence} onChange={(event) => change(() => setCadence(event.target.value))}>
              <option value="">请选择</option>
              {publicationCadences.map((code) => (
                <option key={code} value={code}>
                  {publicationCadenceLabels[code]}
                  {code === 'IRREGULAR' ? '（不提醒）' : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className={fieldLabel}>晚几天内不算漏</span>
            <Input
              value={irregular ? '0' : grace}
              disabled={irregular}
              inputMode="numeric"
              className="type-value"
              onChange={(event) => change(() => setGrace(event.target.value))}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>按哪里的日期算</span>
            <select className={selectClass} value={timeZone} onChange={(event) => change(() => setTimeZone(event.target.value))}>
              {zones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </select>
          </label>
        </div>
        {nextStart && lastPeriod ? (
          <p className="type-body text-idpxyz-text">
            最近登的一期从 {periodMomentText(lastPeriod.startsAt)} 起，按这个周期，下一期是 {periodMomentText(nextStart)}
            {Date.parse(nextStart) + graceDays * 86_400_000 <= Date.parse(asOf) ? '，已经过了，保存后会马上提醒补登。' : '。'}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button className={primaryActionClass} disabled={cadence === '' || !graceStands || sending || recorded} onClick={send}>
            {sending ? '保存中…' : '保存'}
          </Button>
          <Button variant="outline" onClick={onClose}>
            返回
          </Button>
          {!graceStands ? <span className="type-body text-idpxyz-danger">{refusedFieldText.graceDays}</span> : null}
          {answer ? <ScheduleAnswer answer={answer} /> : null}
        </div>
      </CardContent>
    </Card>
  );
}

function ScheduleAnswer({ answer }: { answer: ApiResult<SeriesPublicationScheduleBody> }) {
  switch (answer.kind) {
    case 'outcome':
      return answer.body.outcome === 'NOT_ACCEPTED' ? (
        <p className="type-body text-idpxyz-danger">没有保存：{refusedFieldText[answer.body.field ?? ''] ?? '有一格没填对'}</p>
      ) : (
        <p className="type-body text-idpxyz-text">已保存</p>
      );
    case 'loginRequired':
    case 'notGranted':
      return <OperatorRefusalNote kind={answer.kind} what="定公布周期" />;
    case 'unconfigured':
      return <p className="type-body text-idpxyz-danger">没有保存：访问通道尚未配置，请找管理员。</p>;
    case 'callerProblem':
    case 'noAnswer':
      return <p className="type-body text-idpxyz-danger">没有保存：{problemNote(answer.code)}</p>;
    case 'transport':
      return <p className="type-body text-idpxyz-danger">连不上系统，没有保存（{answer.message}）；检查网络后重试。</p>;
  }
}
