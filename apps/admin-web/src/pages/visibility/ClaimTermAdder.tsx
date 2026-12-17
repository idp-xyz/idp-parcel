import { useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { commandNoteOf } from '../shipment-request/words';
import { registerClaimTerm, type ClaimTermKind, type ClaimTermRecord } from './claim-api';
import { claimTermKindWords, claimTermNameProblem, claimTermSaveText } from './claim-terms';

/**
 * 就地登记本公司自己的一种索赔类型或材料：只写名字，代码由系统给。目录签、客户服务规则的表单共用；登上之后候选随取数层作废换新，
 * `onAdded` 把那一项交回去选上——填到一半叫人先去别的页登一个再回来，前面填的多半就丢了。
 */
export function ClaimTermAdder({
  kind,
  terms,
  shipped,
  disabled,
  onAdded,
}: {
  kind: ClaimTermKind;
  terms: readonly ClaimTermRecord[];
  /** 随产品就有的那几种的名字，登重名时要拦。 */
  shipped: readonly string[];
  disabled?: boolean;
  onAdded?: (term: ClaimTermRecord) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const noun = claimTermKindWords[kind];

  const submit = () => {
    const problem = claimTermNameProblem(name, shipped, terms.filter((term) => term.kind === kind));
    if (problem) {
      setMessage(problem);
      return;
    }
    setPending(true);
    setMessage(null);
    void registerClaimTerm(kind, name.trim()).then((answer) => {
      setPending(false);
      setMessage(commandNoteOf(`登记${noun}`, answer, (body) => claimTermSaveText(body).text, (body) => body.outcome).text);
      if (answer.kind !== 'outcome' || !claimTermSaveText(answer.body).saved || !answer.body.term) return;
      setName('');
      setOpen(false);
      onAdded?.(answer.body.term);
    });
  };

  return (
    <div className="space-y-1">
      {open ? (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`登记新的${noun}`}>
          <Input
            aria-label={`新的${noun}叫什么`}
            className="type-value min-w-[12rem] flex-1"
            value={name}
            disabled={pending}
            placeholder={kind === 'CLAIM_KIND' ? '例如 受潮' : '例如 开箱视频'}
            onChange={(event) => {
              setName(event.target.value);
              setMessage(null);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              // 这一格多半嵌在别的表单里，回车只登这一项，不提交外面那张。
              event.preventDefault();
              submit();
            }}
          />
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={submit}>
            {pending ? '正在登记…' : '加上'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={() => {
              setOpen(false);
              setName('');
              setMessage(null);
            }}
          >
            取消
          </Button>
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => setOpen(true)}>
          加一种本公司的{noun}
        </Button>
      )}
      {message ? (
        <p role="status" className="type-caption leading-4 text-idpxyz-text">
          {message}
        </p>
      ) : null}
    </div>
  );
}
