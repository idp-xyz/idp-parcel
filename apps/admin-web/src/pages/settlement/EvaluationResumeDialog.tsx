import { useState } from 'react';
import { X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input } from '@idpxyz/ui-primitives';
import { feedbackFor } from '../../components/action-feedback';
import { generateReadableId } from '../../components/guided-form/guided-forms';
import { primaryActionClass } from '../../components/primary-action';
import type { ApiResult } from '../catalogue-api';
import { resumeEvaluation, type EvaluationResumeResponseBody } from './api';
import { describeResumeAnswer, resumeAdvice, resumeRequestOf } from './evaluation-resume';
import { stallCauseText, stallSourceLabels, type SettlementParameterRow } from './parameters';

type ResumeState =
  | { kind: 'idle' }
  | { kind: 'incomplete'; reason: string }
  | { kind: 'submitting' }
  | { kind: 'answered'; answer: ApiResult<EvaluationResumeResponseBody> };

/**
 * 停着的计费的运营续办（ADR-0229 决定六）：看过停因、确认缺的已经补上，点名这一件续办。续办不登任何参数，缺的没补上只会照实
 * 再停一次；一次续办整笔办或整笔不办，依赖答不出时整笔撤回，用同一个续办引用再交即可。
 */
export function EvaluationResumeDialog({ row, onClose, onResumed }: { row: SettlementParameterRow; onClose: () => void; onResumed: () => void }) {
  const [reference, setReference] = useState(() => generateReadableId('RESUME'));
  const [state, setState] = useState<ResumeState>({ kind: 'idle' });
  const fields = row.fields;

  const submit = () => {
    const built = resumeRequestOf(row, reference);
    if (built.kind === 'incomplete') {
      setState(built);
      return;
    }
    setState({ kind: 'submitting' });
    void resumeEvaluation(built.request).then((answer) => {
      setState({ kind: 'answered', answer });
      if (answer.kind === 'outcome' && answer.body.items.length > 0) onResumed();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="md">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>续办这一件</DialogTitle>
            <DialogDescription className="mt-1">重新发起这一件的计价。不登任何参数，缺的没补上会照实再停一次。</DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="space-y-3 type-body leading-5 text-idpxyz-text">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-idpxyz-textMuted">{fields.source?.startsWith('BUY_') ? '发生项' : '运单'}</dt>
            <dd className="font-mono">
              {fields.subject}
              {fields.occurrenceVersion ? ` · ${fields.occurrenceVersion}` : ''}
            </dd>
            <dt className="text-idpxyz-textMuted">停在</dt>
            <dd>{stallSourceLabels[fields.source] ?? fields.source}</dd>
            <dt className="text-idpxyz-textMuted">缺什么</dt>
            <dd className="text-idpxyz-textBright">{stallCauseText(fields.cause)}</dd>
          </dl>
          <p className="text-idpxyz-textMuted">{resumeAdvice(fields.cause)}</p>
          <label className="block">
            <span className="text-idpxyz-textMuted">续办引用 *</span>
            <Input value={reference} className="font-mono type-value" onChange={(event) => setReference(event.target.value)} />
            <span className="type-caption text-idpxyz-textMuted">同一个引用再交是重放，不会重复续办；换一个引用才会再办一次。</span>
          </label>
          <ResumeAnswer state={state} />
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            关闭
          </Button>
          <Button type="button" className={primaryActionClass} onClick={submit} disabled={state.kind === 'submitting'}>
            {state.kind === 'submitting' ? '续办中…' : '续办'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ResumeAnswer({ state }: { state: ResumeState }) {
  switch (state.kind) {
    case 'idle':
    case 'submitting':
      return null;
    case 'incomplete':
      return <p className="text-idpxyz-danger">未提交：{state.reason}</p>;
  }
  const answer = state.answer;
  if (answer.kind === 'outcome') {
    const note = describeResumeAnswer(answer.body);
    return (
      <div className={note.tone === 'answered' ? 'text-idpxyz-textBright' : 'text-idpxyz-danger'}>
        <p>{note.headline}</p>
        {note.details.length > 0 ? (
          <ul className="mt-0.5 ml-4 list-disc">
            {note.details.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }
  if (answer.kind === 'noAnswer' && answer.status === 503) {
    return <p className="text-idpxyz-danger">这次没有办成：有一件依赖答不出，整笔已撤回。稍后用同一个续办引用再点一次续办。</p>;
  }
  return <p className="text-idpxyz-danger">没有续办：{feedbackFor(answer, '续办').text}</p>;
}
