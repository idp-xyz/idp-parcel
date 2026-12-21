import { useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { InstantInput } from '../../components/guided-form/InstantInput';
import { primaryActionClass } from '../../components/primary-action';
import type { ApiResult } from '../catalogue-api';
import { recordQuotationReply, type QuotationReplyResponseBody, type QuotationSendBody } from './quotation-api';
import { quotationReplyGap, quotationReplyOutcomeLabels, quotationReplyPayload } from './quotation-reply';
import { QuotationWriteNote } from './QuotationWriteNote';

const fieldLabel = 'mb-1 block type-body text-idpxyz-textMuted';

/**
 * 记下客户的答复。一条报价只能有一个答复，记了不能改，所以结论不预选、按钮上写明记的是哪一种。
 */
export function QuotationReplyForm({ send, onAnswered }: { send: QuotationSendBody; onAnswered: () => void }) {
  const [decision, setDecision] = useState<'ACCEPTED' | 'REJECTED' | ''>('');
  const [repliedAt, setRepliedAt] = useState('');
  const [evidenceIndex, setEvidenceIndex] = useState('');
  const [rejectionReason, setRejectionReason] = useState('');
  const [sending, setSending] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<QuotationReplyResponseBody> | null>(null);
  const gap = quotationReplyGap({ decision, repliedAt, evidenceIndex });

  const submit = () => {
    if (decision === '' || gap !== null) return;
    setSending(true);
    void recordQuotationReply(
      quotationReplyPayload({
        quotationId: send.quotationId,
        decision,
        repliedAt,
        evidenceIndex,
        rejectionReason,
        contentDigest: send.contentDigest,
      }),
    ).then((result) => {
      setSending(false);
      setAnswer(result);
      if (result.kind === 'outcome') onAnswered();
    });
  };

  return (
    <form
      className="flex max-w-3xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <fieldset className="flex flex-wrap items-center gap-4 type-body">
        <legend className={fieldLabel}>客户怎么答复 *</legend>
        {(['ACCEPTED', 'REJECTED'] as const).map((value) => (
          <label key={value} className="inline-flex items-center gap-1.5 text-idpxyz-text">
            <input type="radio" name="quotation-reply" checked={decision === value} onChange={() => setDecision(value)} />
            {value === 'ACCEPTED' ? '接受' : '拒绝'}
          </label>
        ))}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className={fieldLabel}>客户什么时候答复的 *</span>
          <InstantInput value={repliedAt} onChange={setRepliedAt} />
        </label>
        <label className="block">
          <span className={fieldLabel}>凭据编号 *</span>
          <Input
            value={evidenceIndex}
            placeholder="客户邮件或聊天记录的存档编号"
            onChange={(event) => setEvidenceIndex(event.target.value)}
          />
        </label>
      </div>
      {decision === 'REJECTED' ? (
        <label className="block">
          <span className={fieldLabel}>拒绝原因</span>
          <Input
            value={rejectionReason}
            placeholder="例如「偏远附加费偏高」，重新报价时用得上"
            onChange={(event) => setRejectionReason(event.target.value)}
          />
        </label>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" className={primaryActionClass} disabled={gap !== null || sending}>
          {sending ? '正在记…' : decision === 'REJECTED' ? '记下客户拒绝' : decision === 'ACCEPTED' ? '记下客户接受' : '记下答复'}
        </Button>
        <span className="type-body text-idpxyz-textMuted">{gap ?? '记下后不能改。'}</span>
      </div>
      {answer?.kind === 'outcome' ? (
        <p role="status" className="type-body text-idpxyz-text">
          {quotationReplyOutcomeLabels[answer.body.outcome] ?? answer.body.conclusion ?? answer.body.outcome}
        </p>
      ) : answer ? (
        <QuotationWriteNote answer={answer} what="记下答复" />
      ) : null}
    </form>
  );
}
