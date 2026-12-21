import { useState } from 'react';
import { X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { feedbackFor } from '../../components/action-feedback';
import { primaryActionClass } from '../../components/primary-action';
import type { OperatorNames } from '../operator-access/operator-names';
import { closeAdmission } from './api';
import { admissionClosureNote, closureReasonProblem } from './admission-closure';
import type { RegisterRow } from './register-rows';

/**
 * 写明原因，把一份没过的放行检查移出卡关清单。给「再检查多少遍也过不了」的用：货已送达、退回或作废。按下即记，不能撤销，
 * 所以正文先说清它不放行、下次过检查照常判。
 */
export function AdmissionClosureDialog({
  row,
  names,
  onClose,
  onDone,
}: {
  row: RegisterRow;
  names: OperatorNames;
  onClose: () => void;
  onDone: () => void;
}) {
  const { addToast } = useToast();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    const wrong = closureReasonProblem(reason);
    if (wrong !== null) return setProblem(wrong);
    setBusy(true);
    setProblem(null);
    const result = await closeAdmission(row.values.id, reason.trim());
    setBusy(false);
    if (result.kind !== 'outcome') return setProblem(feedbackFor(result, '了结').text);
    const note = admissionClosureNote(row.values.object, result.body, names);
    if (!note.done) return setProblem(note.title);
    addToast({ type: note.tone, title: note.title });
    onDone();
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="md">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>这件不用再处理了</DialogTitle>
            <DialogDescription className="mt-1">
              <span className="font-mono">{row.values.object}</span>，{row.values.intent}，结论「{row.values.answer}」。货已经送到、退回或作废，再检查也过不了的，在这里了结。
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="space-y-3 type-body leading-5 text-idpxyz-text">
          <p>了结只把它移出卡关清单，在「放行记录」里留下谁、什么时候、为什么。它不放行，也不解除限制；这件货下次再过检查，照常判。记下之后不能撤销。</p>
          <label className="flex flex-col gap-1">
            <span>为什么不用再处理 *</span>
            <Input
              value={reason}
              disabled={busy}
              placeholder="例如：货已送达，当时没建清关单，已和报关同事核对"
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          {problem ? (
            <p role="alert" className="text-idpxyz-danger">
              {problem}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button type="button" className={primaryActionClass} onClick={() => void save()} disabled={busy}>
            {busy ? '记录中…' : '了结'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
