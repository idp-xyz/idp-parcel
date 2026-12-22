import { useEffect, useState, type ReactNode } from 'react';
import { Button, ConfirmDialog, Input } from '@idpxyz/ui-primitives';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../components/primary-action';
import { RegistrationAnswerNote, type RegistrationPanelState } from '../../components/registration';
import { moduleInfoById } from '../../navigation';
import { currentDisplayTimeZone } from '../moment';
import { endPartyRelationship, partyRelationshipEndingOutcomeLabels, type PartyRelationshipEndingAction, type PartyRelationshipRecord } from './api';
import { problemNote } from './presentation';
import { Field } from './PublicationFormFields';
import { WallTimeField } from './party-registration-fields';
import {
  endingConfirmMessage,
  endingLocalProblems,
  endingPayloadOf,
  endingWords,
  endingsOf,
  initialEndingDraft,
  relationshipSentence,
  type RelationshipEndingDraft,
} from './party-relationship-end-form';
import { useOuter } from './party-workspace-context';

/**
 * 结束一段合作或一条代送授权：点开填依据与时间，再确认一次——结束了不能恢复。约定的结束时间已经过了的，缺省是登记到期。替代只
 * 开写口与受控批量口，界面另议。
 *
 * 答 `ENDED` 时回调页面重取关系册，重取保留旧答案（register-list.ts），这一行就地换成结束后的那一笔。能不能结束由服务端按册面
 * 答，答复原样摆在下方。
 */
export function PartyRelationshipEndActions({
  row,
  onEnded,
  startOpen = false,
  onCancel,
  children,
}: {
  row: PartyRelationshipRecord;
  /** 答 `ENDED` 时调用，页面借它重取关系册。 */
  onEnded: () => void;
  /** 外面已经点过「结束」：直接开着，取消时交还给外面。 */
  startOpen?: boolean;
  onCancel?: () => void;
  /** 与「结束」并排的别的动作；填着的时候一起让开。 */
  children?: ReactNode;
}) {
  const timeZone = currentDisplayTimeZone();
  const endings = endingsOf(row, new Date());
  const [open, setOpen] = useState<PartyRelationshipEndingAction | null>(startOpen ? (endings[0] ?? null) : null);
  const [draft, setDraft] = useState<RelationshipEndingDraft>(() => (open ? initialEndingDraft(row, open, new Date(), timeZone) : { basis: '', at: '' }));
  const [tried, setTried] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [state, setState] = useState<RegistrationPanelState>({ kind: 'idle' });
  const missing = open === null ? {} : endingLocalProblems(draft, timeZone);
  const problems = tried ? missing : {};
  const locked = state.kind === 'submitting';
  const words = open && endingWords(row, open);

  const start = (action: PartyRelationshipEndingAction) => {
    setOpen(action);
    // 换一种结束时依据留着，只换时间。
    setDraft((current) => ({ ...initialEndingDraft(row, action, new Date(), timeZone), basis: current.basis }));
    setTried(false);
    setState({ kind: 'idle' });
  };

  // 列表菜单里点的是「结束」：到了这里就开着，不用再点一次。
  const ask = useOuter()?.ask;
  useEffect(() => {
    if (ask?.end && endings.length) start(endings[0]);
  }, [ask]);

  const submit = async () => {
    if (open === null) return;
    setState({ kind: 'submitting' });
    const answer = await endPartyRelationship(open, endingPayloadOf(row, open, draft, timeZone));
    setConfirming(false);
    setState({ kind: 'answered', answer });
    if (answer.kind === 'outcome' && answer.body.outcome === 'ENDED') {
      setOpen(null);
      onEnded();
    }
  };

  return (
    <div className="flex flex-col gap-2">
      {open === null && (children || endings.length) ? (
        <div className="flex flex-wrap items-center gap-2">
          {children}
          {endings.map((action) => (
            <Button key={action} variant="outline" size="sm" className={`type-body ${action === 'revocation' ? 'text-idpxyz-danger' : ''}`} onClick={() => start(action)}>
              {endingWords(row, action).verb}…
            </Button>
          ))}
        </div>
      ) : null}

      {open !== null && words ? (
        <div className="flex flex-col gap-3 rounded border border-idpxyz-border p-3">
          <p className="type-body leading-5 text-idpxyz-breadcrumb">
            {open === 'revocation' ? '从结束时间起不能再按它办新业务，已经办的不受影响。时间不能晚于现在。' : '到期时间不能早于约定的结束时间，也不能晚于现在。'}
            {endings
              .filter((action) => action !== open)
              .map((action) => (
                <button key={action} type="button" className="ml-1 text-idpxyz-accent hover:underline" disabled={locked} onClick={() => start(action)}>
                  {action === 'revocation' ? '实际结束得更早？' : '是按约定到期的？'}
                </button>
              ))}
          </p>
          <Field label="来源单据 *" path="basis" problems={problems}>
            <Input
              autoFocus
              value={draft.basis}
              readOnly={locked}
              className="font-mono type-value"
              placeholder="终止函、邮件或审批单号"
              onChange={(event) => setDraft((current) => ({ ...current, basis: event.target.value }))}
            />
          </Field>
          <WallTimeField
            label={`${words.at} *`}
            path="at"
            problems={problems}
            value={draft.at}
            locked={locked}
            timeZone={timeZone}
            onChange={(at) => setDraft((current) => ({ ...current, at }))}
          />
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              className="type-body"
              disabled={locked}
              onClick={() => {
                setOpen(null);
                onCancel?.();
              }}
            >
              取消
            </Button>
            <Button
              variant="default"
              size="sm"
              className={`${primaryActionClass} type-body`}
              disabled={locked}
              onClick={() => {
                setTried(true);
                if (!Object.keys(missing).length) setConfirming(true);
              }}
            >
              {words.verb}
            </Button>
          </div>
        </div>
      ) : null}

      <RegistrationAnswerNote state={state} owner={moduleInfoById['business-parties'].owner} outcomeLabels={partyRelationshipEndingOutcomeLabels} problemNote={problemNote} />

      {open !== null && words ? (
        <ConfirmDialog
          renderFooter={confirmDialogFooter}
          open={confirming}
          tone={open === 'revocation' ? 'danger' : 'warning'}
          title={words.title}
          message={endingConfirmMessage(row, draft, timeZone)}
          extraContent={
            <ul className="flex flex-col gap-1 type-body text-idpxyz-text">
              <li>{relationshipSentence(row)}</li>
              <li>来源单据：{draft.basis}</li>
            </ul>
          }
          confirmLabel={words.verb}
          cancelLabel="取消"
          onConfirm={submit}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
    </div>
  );
}
