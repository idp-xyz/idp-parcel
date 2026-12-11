import { useId, useState } from 'react';
import { X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input } from '@idpxyz/ui-primitives';
import { feedbackFor } from '../../components/action-feedback';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneText } from '../../components/status-tone';
import { coordinateText, type BlockedWrite } from './admission-coverage-view';
import { openAdmission, type OpeningItemAnswer, type OpeningStep } from './registration-api';
import { instantNow, openingPayloadOf, openingStepView } from './registration-forms';
import { AnswerBanner } from './AnswerBanner';

// 「开通」与「补区间」：所选写入在本公司落到一个对象范围（准入对照），本产品在那个范围上的生产权威区间同时登上。两本册各自一笔，
// 答复逐项说对照与区间各走到哪一步；停在半路的照实摆出来，原样再点一次从没到的那一步接着做，已在位的不会再登一行。

function StepCell({ step }: { step: OpeningStep }) {
  const view = openingStepView(step);
  return (
    <div className="min-w-0 space-y-0.5">
      <p className={`type-body font-semibold ${statusToneText[view.tone]}`}>{view.label}</p>
      {step.message ? <p className="type-caption text-idpxyz-textMuted break-words">{step.message}</p> : null}
      {step.conflicts.map((conflict) => (
        <p key={conflict} className="font-mono type-caption break-words text-idpxyz-text">
          撞 {conflict}
        </p>
      ))}
    </div>
  );
}

export function AdmissionOpeningDialog({
  writes,
  fixedScope,
  suggestedScope,
  scopes,
  onClose,
  onAnswered,
}: {
  writes: readonly BlockedWrite[];
  /** 补区间时对照已在册，对象范围取那一行的，不能改。 */
  fixedScope?: string;
  /** 开通时预填的对象范围：同族对照此刻只用着一个范围时给出，否则空串。 */
  suggestedScope: string;
  scopes: readonly string[];
  onClose: () => void;
  onAnswered: () => void;
}) {
  const listId = useId();
  const [objectScope, setObjectScope] = useState(fixedScope ?? suggestedScope);
  const [startsAt, setStartsAt] = useState(() => instantNow());
  const [basis, setBasis] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [items, setItems] = useState<OpeningItemAnswer[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const labels = new Map(writes.map((write) => [`${write.capability}:${write.code}`, write.label]));

  const submit = async () => {
    const built = openingPayloadOf({ objectScope, startsAt, basis }, writes);
    if ('problem' in built) {
      setProblem(built.problem);
      return;
    }
    setProblem(null);
    setPending(true);
    const answer = await openAdmission(built.payload);
    setPending(false);
    if (answer.kind === 'outcome') {
      setItems(answer.body.items);
      setFailure(null);
      onAnswered();
    } else {
      setFailure(feedbackFor(answer, '开通').text);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="lg" className="max-h-[90vh] overflow-y-auto">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>{fixedScope ? '补生产权威区间' : '开通准入'}</DialogTitle>
            <DialogDescription className="mt-1">
              {fixedScope
                ? `这 ${writes.length} 项的准入对照已指到对象范围 ${fixedScope}，这里在那个范围上登本产品的生产权威区间。`
                : `把这 ${writes.length} 项写入在本公司落到一个对象范围，并在那个范围上登本产品的生产权威区间。两样都在才放行。`}
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="space-y-3 type-body leading-5 text-idpxyz-text">
          <label className="block space-y-1">
            <span className="text-idpxyz-textMuted">对象范围 *</span>
            <Input
              value={objectScope}
              readOnly={fixedScope !== undefined}
              list={listId}
              className="font-mono type-value"
              onChange={(event) => setObjectScope(event.target.value)}
            />
            <datalist id={listId}>
              {scopes.map((scope) => (
                <option key={scope} value={scope} />
              ))}
            </datalist>
            <span className="type-caption text-idpxyz-textMuted">
              {fixedScope !== undefined
                ? '取自准入对照那一行，这里不能改。'
                : suggestedScope !== ''
                  ? '治理登记册里的范围引用。预填的是本公司这一类写入现在用着的范围，可以改：下拉里选本公司对照用着的另一个，或填一个新的。'
                  : '治理登记册里的范围引用。下拉是本公司对照已经用着的，也可以填一个新的。'}
            </span>
          </label>
          <label className="block space-y-1">
            <span className="text-idpxyz-textMuted">生效起点 *</span>
            <Input value={startsAt} className="font-mono type-value" onChange={(event) => setStartsAt(event.target.value)} />
            <span className="type-caption text-idpxyz-textMuted">预填的是现在；写全秒与时区。</span>
          </label>
          <label className="block space-y-1">
            <span className="text-idpxyz-textMuted">依据 *</span>
            <Input value={basis} className="font-mono type-value" onChange={(event) => setBasis(event.target.value)} />
            <span className="type-caption text-idpxyz-textMuted">凭哪份批准开通：批准单号、会议纪要引用。记在对照上。</span>
          </label>
          {problem ? <p className={`type-body ${statusToneText.danger}`}>{problem}</p> : null}
          {failure ? <AnswerBanner view={{ tone: 'danger', headline: failure, lines: [] }} /> : null}
          <table className="w-full border-collapse type-body">
            <thead>
              <tr className="text-left text-idpxyz-textMuted">
                <th className="py-1 pr-3 font-normal">写入</th>
                <th className="py-1 pr-3 font-normal">准入对照</th>
                <th className="py-1 font-normal">生产权威区间</th>
              </tr>
            </thead>
            <tbody>
              {(items ?? writes.map((write) => ({ capability: write.capability, factKind: write.code }) as Partial<OpeningItemAnswer>)).map((item) => (
                <tr key={`${item.capability}:${item.factKind}`} className="border-t border-idpxyz-border align-top">
                  <td className="py-1.5 pr-3">
                    <p>{labels.get(`${item.capability}:${item.factKind}`) ?? item.factKind}</p>
                    <p className="font-mono type-caption text-idpxyz-textMuted break-all">
                      {coordinateText({ capability: item.capability ?? '', code: item.factKind ?? '' })}
                    </p>
                  </td>
                  <td className="py-1.5 pr-3">{item.mapping ? <StepCell step={item.mapping} /> : <span className="text-idpxyz-textMuted">—</span>}</td>
                  <td className="py-1.5">{item.interval ? <StepCell step={item.interval} /> : <span className="text-idpxyz-textMuted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            关闭
          </Button>
          <Button type="button" className={primaryActionClass} onClick={() => void submit()} disabled={pending}>
            {pending ? '开通中…' : items ? '再开通一次' : fixedScope ? '补区间' : '开通'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
