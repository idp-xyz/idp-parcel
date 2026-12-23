import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ConfirmDialog } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { registerCommercial, type CommercialRegistrationKind } from './api';
import { registrationIssue } from './publication-run';

/**
 * 册上一条的一个小动作：停用渠道、改授权的有效期、撤销授权。三样同一个壳——说清动的是什么、会碰到谁、填一两格、送一笔。登上了就
 * 关掉并报一句；没登上的留在框里说为什么，改了可以再送。
 */
export function RegisterActionDialog({
  title,
  message,
  impact,
  confirmLabel,
  cancelLabel = '取消',
  tone = 'danger',
  kind,
  conflict,
  onConflict,
  stamp,
  prepare,
  landedNote,
  onClose,
  children,
}: {
  title: string;
  message: string;
  /** 会碰到谁，一条一句；没有就不摆。 */
  impact?: readonly string[];
  /** 也是这件事的叫法，没登上时照它说。 */
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warning';
  kind: CommercialRegistrationKind;
  /** 同事刚改过同一条时说的话。 */
  conflict: string;
  onConflict?: () => void;
  /** 填的几格合成一串。没等到答复又没改过，再点一次送的还是原来那一笔，服务端认得出是同一次。 */
  stamp: string;
  /** 点确认时组载荷；填得不对就交回哪里不对，不送。 */
  prepare: () => { payload: unknown; problem: string | null };
  /** 登上以后报的那一句。 */
  landedNote: string;
  onClose: () => void;
  children: (locked: boolean) => ReactNode;
}) {
  const { addToast } = useToast();
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const unsure = useRef<{ stamp: string; payload: unknown } | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const confirm = async () => {
    const { payload, problem } = unsure.current?.stamp === stamp ? { payload: unsure.current.payload, problem: null } : prepare();
    setIssue(problem ?? '');
    if (problem || payload === null) return;
    setBusy(true);
    const answer = await registerCommercial(kind, payload);
    const wrong = registrationIssue(answer, confirmLabel, conflict);
    if (!wrong) addToast({ type: 'success', title: landedNote });
    if (!live.current) return;
    setBusy(false);
    if (!wrong) return onClose();
    unsure.current = answer.kind === 'outcome' ? null : { stamp, payload };
    if (wrong === conflict) onConflict?.();
    setIssue(wrong);
  };
  return (
    <ConfirmDialog
      renderFooter={confirmDialogFooter}
      open
      tone={tone}
      title={title}
      message={message}
      extraContent={
        <div className="flex flex-col gap-3">
          {impact && impact.length > 0 ? (
            <ul className="flex flex-col gap-1 rounded border border-idpxyz-border bg-idpxyz-inputBg px-3 py-2 type-body leading-5 text-idpxyz-text">
              {impact.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
          {children(busy)}
          {issue ? (
            <p role="alert" className="type-body text-idpxyz-danger">
              {issue}
            </p>
          ) : null}
        </div>
      }
      confirmLabel={confirmLabel}
      cancelLabel={cancelLabel}
      onConfirm={confirm}
      onCancel={onClose}
    />
  );
}
