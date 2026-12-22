import { useState, type ReactNode } from 'react';
import { ConfirmDialog } from '@idpxyz/ui-primitives';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { useOwnAddressChange } from '../../templates/use-own-address-change';

/**
 * 本标签名下的地址，外加一道问。这一页的表单填了一半、别的页又带着预填过来（`carries` 认得出）时，先停在原来那张表单上问换不换：
 * 直接照新地址走，填好的内容就无声地没了。不换便把地址写回原来的。
 */
export function useCarriedAddress(carries: (hash: string) => boolean, unsaved: () => boolean): { hash: string; setHash: (next: string) => void; dialog: ReactNode } {
  const [hash, setHash] = useState(() => window.location.hash);
  const [waiting, setWaiting] = useState<string | null>(null);
  const write = (next: string) => window.history.replaceState(window.history.state, '', next);
  useOwnAddressChange(() => {
    const next = window.location.hash;
    if (next === hash || !carries(next) || !unsaved()) return setHash(next);
    setWaiting(next);
    write(hash);
  });
  return {
    hash,
    setHash,
    dialog: (
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={waiting !== null}
        tone="warning"
        title="换掉已填的内容？"
        message="这一页有内容还没有保存。继续会换成刚带过来的那一家，原来填的不会保留。"
        confirmLabel="换掉"
        cancelLabel="保留原来的"
        onConfirm={() => {
          if (waiting === null) return;
          setWaiting(null);
          write(waiting);
          setHash(waiting);
        }}
        onCancel={() => setWaiting(null)}
      />
    ),
  };
}
