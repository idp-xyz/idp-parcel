import { useState, type ReactNode } from 'react';
import { ConfirmDialog } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { RegistrationAnswerNote, type RegistrationPanelState } from '../../components/registration';
import { registerCommercial, type CommercialRegistrationKind } from './api';
import { problemNote } from './presentation';

/**
 * 目录行上一个小动作的对话框：停用渠道产品、改授权的有效期、撤销授权。三样同一个壳——说清动的是什么、会碰到谁、填一两格、
 * 送一笔。落册就关掉并报一句；没落册的答复留在框里，改了可以再送。
 */
export function RegisterActionDialog({
  title,
  message,
  impact,
  confirmLabel,
  cancelLabel = '取消',
  tone = 'danger',
  kind,
  owner,
  outcomeLabels,
  prepare,
  landedNote,
  onClose,
  children,
}: {
  title: string;
  message: string;
  /** 会碰到谁，一条一句；没有就不摆。 */
  impact?: readonly string[];
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warning';
  kind: CommercialRegistrationKind;
  owner: string;
  outcomeLabels: Record<string, string>;
  /** 点确认时组载荷；填得不对就交回哪里不对，不送。 */
  prepare: () => { payload: unknown; problem: string | null };
  /** 落册后报的那一句。 */
  landedNote: string;
  onClose: () => void;
  children: (locked: boolean) => ReactNode;
}) {
  const { addToast } = useToast();
  const [problem, setProblem] = useState<string | null>(null);
  const [state, setState] = useState<RegistrationPanelState>({ kind: 'idle' });
  const locked = state.kind === 'submitting';
  const confirm = async () => {
    const prepared = prepare();
    setProblem(prepared.problem);
    if (prepared.problem !== null || prepared.payload === null) return;
    setState({ kind: 'submitting' });
    const answer = await registerCommercial(kind, prepared.payload);
    if (answer.kind === 'outcome' && (answer.body.outcome === 'REGISTERED' || answer.body.outcome === 'ALREADY_REGISTERED')) {
      addToast({ type: 'success', title: landedNote });
      onClose();
      return;
    }
    setState({ kind: 'answered', answer });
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
          {children(locked)}
          {problem ? (
            <p role="alert" className="type-body text-idpxyz-danger">
              {problem}
            </p>
          ) : null}
          <RegistrationAnswerNote state={state} owner={owner} outcomeLabels={outcomeLabels} problemNote={problemNote} />
        </div>
      }
      confirmLabel={confirmLabel}
      cancelLabel={cancelLabel}
      onConfirm={confirm}
      onCancel={onClose}
    />
  );
}
