import { useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { OperatorRefusalNote } from '../../components/states';
import { supplementMark, type ApiResult, type MarkSupplementResponseBody } from './mark-supplement-api';
import { describeMarkSupplementAnswer, markSupplementDraftProblem, markSupplementProblemNote } from './mark-supplement';
import { recheckProblemNote } from './identity-recheck';

/** 一次补录的答复，连同那次填的号：答复挂在页面上，列表重读、那一行换了样子之后照样看得见。 */
export interface SupplementAnswer {
  judgmentVersion: string;
  mark: string;
  answer: ApiResult<MarkSupplementResponseBody>;
}

/**
 * 待识别货物右栏的「补录号码」：号填错了、录成了运单号，或货上另有号码时，照货物把号补上，写明凭什么补。补录不确认身份，提交后
 * 服务端立即按补录的号再认一次；原样扫到的号照留。入口按「手工登记收寄」授予收起，在页面里判（ADR-0315）。
 */
export function MarkSupplementForm({
  judgmentVersion,
  onAnswered,
}: {
  judgmentVersion: string;
  onAnswered: (answer: SupplementAnswer) => void;
}) {
  const [open, setOpen] = useState(false);
  const [mark, setMark] = useState('');
  const [basis, setBasis] = useState('');
  const [submitting, setSubmitting] = useState(false);
  if (!open) {
    return (
      <Button variant="outline" onClick={() => setOpen(true)}>
        补录号码
      </Button>
    );
  }
  const problem = markSupplementDraftProblem(mark, basis);
  const submit = () => {
    setSubmitting(true);
    void supplementMark({ judgmentVersion, mark, basis }).then((answer) => {
      setSubmitting(false);
      onAnswered({ judgmentVersion, mark, answer });
      if (answer.kind === 'outcome' && describeMarkSupplementAnswer(answer.body, mark).landed) setOpen(false);
    });
  };
  return (
    <div className="space-y-2 rounded border border-idpxyz-border p-3">
      <p className="type-body leading-4 text-idpxyz-textMuted">
        照货物再看一遍、或与交货人核对之后，写下货上的号。补录不改原样扫到的号，提交后系统按补录的号再认一次。
      </p>
      <label className="block">
        <span className="type-body leading-4 text-idpxyz-textMuted">货上的号 *</span>
        <Input
          value={mark}
          className="font-mono type-value"
          placeholder="客户件号、跟踪号（渠道面单上的号）或平台箱标号；不要填运单号"
          onChange={(event) => setMark(event.target.value)}
        />
      </label>
      <label className="block">
        <span className="type-body leading-4 text-idpxyz-textMuted">所凭依据 *</span>
        <Input
          value={basis}
          className="font-mono type-value"
          placeholder="照着补的单据、货物照片或与交货人核对记录的编号"
          onChange={(event) => setBasis(event.target.value)}
        />
      </label>
      {problem ? <p className="type-body leading-4 text-idpxyz-breadcrumb">{problem}</p> : null}
      <div className="flex items-center gap-3">
        <Button variant="default" className={primaryActionClass} disabled={problem !== null || submitting} onClick={submit}>
          {submitting ? '提交中…' : '提交补录'}
        </Button>
        <Button variant="outline" onClick={() => setOpen(false)}>
          收起
        </Button>
      </div>
    </div>
  );
}

/** 补录答复：形成了的业务答案按 describeMarkSupplementAnswer 读，其余各格照重核答复的写法。 */
export function MarkSupplementAnswerNote({ mark, answer }: { mark: string; answer: ApiResult<MarkSupplementResponseBody> }) {
  const frame = 'type-body leading-4';
  switch (answer.kind) {
    case 'outcome': {
      const note = describeMarkSupplementAnswer(answer.body, mark);
      const tone = note.tone === 'answered' ? 'text-idpxyz-textMuted' : 'text-idpxyz-danger';
      return (
        <div className={`${frame} ${tone}`}>
          <p>补录号码：{note.headline}</p>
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
    case 'unconfigured':
      return (
        <p className={`${frame} text-idpxyz-textMuted`}>
          补录号码：操作入口还没有配置好，这次什么都没有改；重试也不会改变结果，请联系系统管理员完成配置。
        </p>
      );
    case 'loginRequired':
    case 'notGranted':
      return <OperatorRefusalNote kind={answer.kind} what="补录号码" className={`${frame} text-idpxyz-textMuted`} />;
    case 'callerProblem':
      return <p className={`${frame} text-idpxyz-danger`}>补录号码没有完成：{markSupplementProblemNote(answer.code, recheckProblemNote)}</p>;
    case 'noAnswer':
      return <p className={`${frame} text-idpxyz-danger`}>补录号码，结果还不确定：{markSupplementProblemNote(answer.code, recheckProblemNote)}</p>;
    case 'transport':
      return <p className={`${frame} text-idpxyz-danger`}>连不上服务，这次没有补录；请检查网络后重试（{answer.message}）</p>;
  }
}
