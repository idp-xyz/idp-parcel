import { useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import type { ApiResult } from '../catalogue-api';
import { voidQuotation, type QuotationVoidResponseBody } from './quotation-api';
import { quotationVoidOutcomeLabels } from './quotation-void';
import { QuotationWriteNote } from './QuotationWriteNote';

/**
 * 作废一条客户还没答复的报价。平时收着：多数报价用不上它，摊开会让人以为这是答复之外的又一步。
 * 不能恢复，也不会替人告诉客户，这两句放在按钮边上，按之前看得到。
 * `replyRecordable` 是上面此刻能不能记答复：不能记的状态下叫人「先在上面记下」，是指了一条走不通的路。
 */
export function QuotationVoidForm({ quotationId, replyRecordable, onVoided }: { quotationId: string; replyRecordable: boolean; onVoided: () => void }) {
  const [reason, setReason] = useState('');
  const [sending, setSending] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<QuotationVoidResponseBody> | null>(null);

  const submit = () => {
    if (reason.trim() === '') return;
    setSending(true);
    void voidQuotation({ quotationId, reason }).then((result) => {
      setSending(false);
      setAnswer(result);
      if (result.kind === 'outcome') onVoided();
    });
  };

  return (
    <details className="type-body">
      <summary className="cursor-pointer text-idpxyz-accent">发错了、重复发出，或要改价重报：作废这一条</summary>
      <form
        className="mt-3 flex max-w-3xl flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <p className="text-idpxyz-textMuted">
          作废后不能再记客户答复。{replyRecordable ? '客户其实已经答复了的，先在上面记下，不要作废。' : ''}报价单已经交给客户的，请自己通知客户这一份不再有效。
        </p>
        <label className="block">
          <span className="mb-1 block text-idpxyz-textMuted">作废原因 *</span>
          <Input value={reason} placeholder="例如「有效期填错，已重新发出」" onChange={(event) => setReason(event.target.value)} />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="outline" disabled={reason.trim() === '' || sending}>
            {sending ? '作废中…' : '作废这条报价'}
          </Button>
          <span className="text-idpxyz-danger">作废后不能恢复。</span>
        </div>
        {answer?.kind === 'outcome' ? (
          <p role="status" className="text-idpxyz-text">
            {quotationVoidOutcomeLabels[answer.body.outcome] ?? answer.body.conclusion ?? answer.body.outcome}
          </p>
        ) : answer ? (
          <QuotationWriteNote answer={answer} what="作废" />
        ) : null}
      </form>
    </details>
  );
}
