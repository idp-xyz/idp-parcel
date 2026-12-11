import { useState, type ReactNode } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { statusToneBanner } from '../../components/status-tone';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { formatInstant } from '../moment';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { requestRedelivery } from './api';
import { redeliveryAnswerOf, redeliveryReasonProblem, requesterWords, type DeliveryRow, type RedeliveryAnswerView } from './rows';

// 右栏：一份停放投递为什么停、停了多久、接下来会怎样，消费方交回的原始错误原样给；「重新投递」写一句原因后让它经同一条通道
// 再送一次。按钮按运营决定 ENVELOPE_REDELIVERY 收起；摆不摆只是呈现，口上照旧判授予。

const fieldClass = 'w-full rounded border border-idpxyz-border bg-idpxyz-editor px-2 py-1 type-body text-idpxyz-text';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 rounded-md border border-idpxyz-border bg-idpxyz-sidebar px-3 py-2">
      <dt className="type-body text-idpxyz-breadcrumb">{label}</dt>
      <dd className="mt-0.5 break-words type-body font-semibold leading-snug text-idpxyz-textBright">{children}</dd>
    </div>
  );
}

function RedeliveryForm({ row, onAnswered }: { row: DeliveryRow; onAnswered: () => void }) {
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [answer, setAnswer] = useState<RedeliveryAnswerView | null>(null);
  const problem = redeliveryReasonProblem(reason);

  const submit = async () => {
    setTouched(true);
    if (problem) return;
    setPending(true);
    const next = redeliveryAnswerOf(await requestRedelivery({ source: row.record.source, eventId: row.record.eventId, reason: reason.trim() }));
    setPending(false);
    setAnswer(next);
    if (next.landed) onAnswered();
  };

  return (
    <form
      className="space-y-2 rounded-md border border-idpxyz-border px-3 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h3 className="type-value font-semibold text-idpxyz-textBright">重新投递</h3>
      <p className="type-body leading-5 text-idpxyz-breadcrumb">
        {row.record.status === 'WAITING'
          ? '不点也会到点自动再送；依赖已经补上、不想等的时候再点。'
          : '先看原因、把下游修好再点：消费方会再处理一次这份事件，处理不了的还会停回来。'}
      </p>
      <label className="block type-body text-idpxyz-text">
        为什么重新投递
        <textarea
          className={`${fieldClass} mt-1`}
          rows={3}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder="例：结算政策已采用，这份受理可以往下走了"
        />
      </label>
      {touched && problem ? <p className="type-body text-idpxyz-danger">{problem}</p> : null}
      <Button type="submit" size="sm" className={primaryActionClass} disabled={pending}>
        <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
        {pending ? '重新投递中…' : '重新投递'}
      </Button>
      {answer ? (
        <div role="status" className={`rounded border px-3 py-2 type-body leading-5 ${statusToneBanner[answer.tone]}`}>
          <p>{answer.words}</p>
          <TechnicalDetails className="mt-1" rows={answer.technical} />
        </div>
      ) : null}
    </form>
  );
}

export function DeliveryDetailPanel({
  row,
  mayRedeliver,
  onClose,
  onAnswered,
}: {
  row: DeliveryRow;
  mayRedeliver: boolean;
  onClose: () => void;
  onAnswered: () => void;
}) {
  const names = useOperatorNames();
  const { record } = row;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-start justify-between gap-3 border-b border-idpxyz-border px-5 py-3">
        <div className="min-w-0">
          <p className="break-all font-mono type-value text-idpxyz-textBright">{record.eventType}</p>
          <p className="mt-0.5 break-all type-body text-idpxyz-breadcrumb">{record.subject}</p>
        </div>
        <Button className="text-idpxyz-breadcrumb" variant="ghost" size="icon" onClick={onClose} aria-label="关闭详情" title="关闭（Esc）">
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        <p className="flex flex-wrap items-center gap-2 type-body leading-5 text-idpxyz-text">
          <StatusPill label={row.status.label} tone={row.status.tone} />
          <span>{row.status.sentence}</span>
        </p>

        <dl className="grid grid-cols-2 gap-2.5">
          <Fact label="为什么停">{row.reason}</Fact>
          <Fact label="停了多久">{row.waited}</Fact>
          <Fact label="接下来">{row.next}</Fact>
          <Fact label="停放后重投">{row.attempts}</Fact>
        </dl>

        <section>
          <h3 className="type-value font-semibold text-idpxyz-textBright">消费方最后交回的错误</h3>
          <p className="mt-0.5 type-body text-idpxyz-breadcrumb">原样给出：它写着消费方停在哪一站、在等什么。</p>
          <pre className="mt-1.5 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded border border-idpxyz-border bg-idpxyz-sidebar px-3 py-2 font-mono type-caption text-idpxyz-text">
            {record.lastError || '—'}
          </pre>
          {record.lastAttemptedAt ? <p className="mt-1 type-body text-idpxyz-breadcrumb">最后一次送：{formatInstant(record.lastAttemptedAt)}</p> : null}
        </section>

        {record.redelivery ? (
          <section className="type-body leading-5 text-idpxyz-text">
            <h3 className="type-value font-semibold text-idpxyz-textBright">最近一次重新投递</h3>
            <p className="mt-1">
              <span title={record.redelivery.requestedBy}>{requesterWords(record.redelivery.requestedBy, names)}</span> 于{' '}
              {formatInstant(record.redelivery.requestedAt)} 请求：{record.redelivery.reason}
            </p>
          </section>
        ) : null}

        {row.mayRedeliver ? (
          mayRedeliver ? (
            <RedeliveryForm key={row.key} row={row} onAnswered={onAnswered} />
          ) : (
            <p className="type-body text-idpxyz-breadcrumb">重新投递要「重新投递事件」这一种运营决定的授予，需要时请联系管理员。</p>
          )
        ) : null}

        <TechnicalDetails
          rows={[
            { label: '事件号', value: record.eventId },
            { label: '来源', value: record.source },
            { label: '停放时的失败码', value: record.parkedCode },
            { label: '最后的失败码', value: record.lastCode || '—' },
            { label: '停放于', value: formatInstant(record.parkedAt) },
          ]}
        />
      </div>
    </div>
  );
}
