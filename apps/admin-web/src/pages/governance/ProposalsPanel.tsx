import { useEffect, useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { feedbackFor } from '../../components/action-feedback';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneText } from '../../components/status-tone';
import { formatInstant } from '../catalogue-view';
import { operatorLabel } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { useMayMakeDecision } from '../use-operator-grants';
import { confirmProposal, listProposals, withdrawProposal, type ApiResult, type ProposalListBody, type ProposalRecord } from './registration-api';
import {
  operatorKeyOf,
  proposalActions,
  proposalAnswerView,
  proposalCommandLabels,
  proposalStateWords,
  proposalSummary,
  type AnswerView,
} from './registration-forms';
import { AnswerBanner } from './AnswerBanner';

// 两人规则的提议册：阶段评审、恢复与接管由一位操作者提议，另一位确认时才交登记册。提议人看到「撤回」，别人看到「确认」；
// 确认人照提议里那份内容原样落册，内容在「看提议内容」里，确认前看过。摆不摆按钮只是呈现，服务端照样判授予与两人规则。

function ProposalItem({
  proposal,
  me,
  mayConfirm,
  mayWithdraw,
  onChanged,
}: {
  proposal: ProposalRecord;
  me: string | null;
  mayConfirm: boolean;
  mayWithdraw: boolean;
  onChanged: () => void;
}) {
  const names = useOperatorNames();
  const [armed, setArmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [answer, setAnswer] = useState<AnswerView | null>(null);
  const actions = proposalActions(proposal, me);
  const state = proposalStateWords[proposal.state] ?? { label: proposal.state, tone: 'info' as const };
  const who = (identity?: string) => operatorLabel(identity ? operatorKeyOf(identity) : undefined, names) ?? '—';

  const act = async (verb: '确认' | '撤回') => {
    setPending(true);
    const result = verb === '确认' ? await confirmProposal(proposal.proposalId) : await withdrawProposal(proposal.proposalId);
    setPending(false);
    setArmed(false);
    setAnswer(proposalAnswerView(result, verb));
    onChanged();
  };

  return (
    <li className="space-y-2 rounded border border-idpxyz-border p-3">
      <p className="type-body leading-5">
        <span className="font-semibold text-idpxyz-textBright">{proposalCommandLabels[proposal.command] ?? proposal.command}</span>
        <span className={`ml-2 ${statusToneText[state.tone]}`}>{state.label}</span>
        <span className="ml-2 font-mono break-all text-idpxyz-text">{proposalSummary(proposal)}</span>
      </p>
      <p className="type-caption text-idpxyz-textMuted">
        {who(proposal.proposedBy)} 于 {formatInstant(proposal.proposedAt)} 提议
        {proposal.closedBy ? ` · ${who(proposal.closedBy)} 于 ${proposal.closedAt ? formatInstant(proposal.closedAt) : '—'} ${state.label}` : ''}
        {proposal.outcome ? ` · 登记册答 ${proposal.outcome}` : ''}
      </p>
      {proposal.outcomeDetail && proposal.state === 'REFUSED' ? (
        <p className="font-mono type-caption whitespace-pre-wrap break-words text-idpxyz-text">{proposal.outcomeDetail}</p>
      ) : null}
      <details>
        <summary className="cursor-pointer type-caption text-idpxyz-textMuted">看提议内容（确认时原样落册的就是这一份）</summary>
        <pre className="mt-1 max-h-72 overflow-auto rounded bg-idpxyz-editor p-2 font-mono type-caption text-idpxyz-text">
          {JSON.stringify(proposal.payload, null, 2)}
        </pre>
      </details>
      {actions.note ? <p className="type-caption text-idpxyz-textMuted">{actions.note}</p> : null}
      <div className="flex flex-wrap gap-2">
        {actions.mayConfirm && mayConfirm ? (
          armed ? (
            <>
              <Button type="button" size="sm" className={primaryActionClass} disabled={pending} onClick={() => void act('确认')}>
                {pending ? '确认中…' : '确认落册'}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setArmed(false)}>
                再看看
              </Button>
            </>
          ) : (
            <Button type="button" size="sm" variant="outline" onClick={() => setArmed(true)}>
              确认
            </Button>
          )
        ) : null}
        {actions.mayWithdraw && mayWithdraw ? (
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => void act('撤回')}>
            {pending ? '撤回中…' : '撤回'}
          </Button>
        ) : null}
      </div>
      {answer ? <AnswerBanner view={answer} /> : null}
    </li>
  );
}

export function ProposalsPanel({ reloadKey, me, onChanged }: { reloadKey: number; me: string | null; onChanged: () => void }) {
  const [answer, setAnswer] = useState<ApiResult<ProposalListBody> | null>(null);
  const [tick, setTick] = useState(0);
  const mayConfirm = useMayMakeDecision('GOVERNANCE_CONFIRMATION');
  const mayWithdraw = useMayMakeDecision('GOVERNANCE_PROPOSAL_WITHDRAWAL');
  useEffect(() => {
    let cancelled = false;
    void listProposals().then((result) => {
      if (!cancelled) setAnswer(result);
    });
    return () => {
      cancelled = true;
    };
  }, [reloadKey, tick]);

  if (answer === null) return <p className="type-body text-idpxyz-textMuted">正在读取提议…</p>;
  if (answer.kind !== 'outcome') return <AnswerBanner view={{ tone: 'warning', headline: `读不到提议：${feedbackFor(answer, '读取').text}`, lines: [] }} />;
  if (answer.body.proposals.length === 0) return <p className="type-body text-idpxyz-textMuted">还没有提议。阶段评审、恢复与接管在这里由一人提议、另一人确认。</p>;
  return (
    <ul className="space-y-3">
      {answer.body.proposals.map((proposal) => (
        <ProposalItem
          key={proposal.proposalId}
          proposal={proposal}
          me={me}
          mayConfirm={mayConfirm}
          mayWithdraw={mayWithdraw}
          onChanged={() => {
            setTick((value) => value + 1);
            onChanged();
          }}
        />
      ))}
    </ul>
  );
}
