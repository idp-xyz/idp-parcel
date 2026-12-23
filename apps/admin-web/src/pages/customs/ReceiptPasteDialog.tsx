import { useState } from 'react';
import { X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { currentDisplayTimeZone } from '../moment';
import type { ReceiptRow } from './batch-plan';
import { parseReceipts, type ReceiptEntry } from './batch-receipts';

const example = '清关单号\t受理号\t递交时间\t受理时间\t放行时间\n清关单号甲\t海关给的受理号\t2026-12-23 14:00\t2026-12-23 14:05\t2026-12-23 15:20';

/** 把回执清单整份贴进来，填到各单的行上；认不出的行留在这里逐行说明，已经认出的照填。 */
export function ReceiptPasteDialog({
  rows,
  onFill,
  onClose,
}: {
  rows: readonly ReceiptRow[];
  onFill: (entries: ReadonlyMap<string, ReceiptEntry>) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [notes, setNotes] = useState<{ filled: number; problems: string[] } | null>(null);
  const fill = () => {
    const { entries, problems } = parseReceipts(text, rows, currentDisplayTimeZone());
    onFill(entries);
    if (problems.length === 0 && entries.size > 0) onClose();
    else setNotes({ filled: entries.size, problems: problems.length > 0 ? problems : ['没有认出一行回执'] });
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="lg">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>粘贴回执清单</DialogTitle>
            <DialogDescription className="mt-1">
              一行一张单，可以直接从表格里复制。带表头就照表头认列；不带表头按「单号、受理号、递交时间、受理时间、放行时间」的顺序。单号写清关单号、运单号、包裹号或报关批次都行，还没有的时间空着。
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="space-y-3 type-body leading-5 text-idpxyz-text">
          <textarea
            aria-label="回执清单"
            className="w-full rounded border border-idpxyz-border bg-idpxyz-editor px-2 py-1.5 font-mono type-body leading-5 text-idpxyz-text"
            rows={10}
            value={text}
            placeholder={example}
            onChange={(event) => setText(event.target.value)}
          />
          {notes ? (
            <div role="alert" className="space-y-1">
              <p>{notes.filled > 0 ? `认出的 ${notes.filled} 行已经填上，下面这些没有填：` : '没有填上：'}</p>
              <ul className="list-disc space-y-0.5 pl-5 text-idpxyz-danger">
                {notes.problems.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {notes && notes.filled > 0 ? '关闭' : '取消'}
          </Button>
          <Button type="button" className={primaryActionClass} onClick={fill} disabled={text.trim() === ''}>
            填到各单
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
