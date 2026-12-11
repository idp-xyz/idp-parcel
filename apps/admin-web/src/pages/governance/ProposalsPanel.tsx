import { useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { feedbackFor } from '../../components/action-feedback';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import type { StatusTone } from '../../components/status-tone';
import { operatorLabel } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { useMayMakeDecision } from '../use-operator-grants';
import { confirmProposal, withdrawProposal, type ApiResult, type ProposalListBody, type ProposalRecord } from './registration-api';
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
import { useScopeNames } from './ScopeNames';
import { ProposalContent } from './ProposalContent';
import { Instant } from './record-parts';

// 两人规则的提议册：阶段评审、恢复、接管与改归范围由一位操作者提议，另一位确认时才交登记册。提议人看到「撤回」，别人看到「确认」；
// 确认人照提议里那份内容原样登记，内容在「查看提议内容」里，确认前看过。待确认的排在上面，已结束的收在下面一格里——
// 人来这里是办事的，不是翻旧账。摆不摆按钮只是呈现，服务端照样判授予与两人规则。

const pillTone: Record<StatusTone, 'good' | 'info' | 'warn' | 'bad'> = { success: 'good', info: 'info', warning: 'warn', danger: 'bad' };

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
  const scopeNames = useScopeNames();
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
    <li className="py-3 first:pt-0 last:pb-0">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2">
            <span className="type-body font-bold text-idpxyz-textBright">{proposalCommandLabels[proposal.command] ?? proposal.command}</span>
            <StatusPill label={state.label} tone={pillTone[state.tone]} />
          </p>
          <p className="mt-1 break-all type-body text-idpxyz-text">{proposalSummary(proposal, (scope) => scopeNames.get(scope)?.name ?? scope)}</p>
          <p className="mt-0.5 type-caption text-idpxyz-textMuted">
            {who(proposal.proposedBy)} 提议于 <Instant value={proposal.proposedAt} />
            {proposal.closedBy ? (
              <>
                {' '}
                · {who(proposal.closedBy)} {state.label}
                {proposal.closedAt ? (
                  <>
                    于 <Instant value={proposal.closedAt} />
                  </>
                ) : null}
              </>
            ) : null}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2">
          {actions.mayConfirm && mayConfirm ? (
            armed ? (
              <>
                <Button type="button" size="sm" className={primaryActionClass} disabled={pending} onClick={() => void act('确认')}>
                  {pending ? '确认中…' : '确认登记'}
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setArmed(false)}>
                  取消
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
      </div>
      {actions.note ? <p className="mt-1.5 type-caption text-idpxyz-textMuted">{actions.note}</p> : null}
      {proposal.outcomeDetail && proposal.state === 'REFUSED' ? (
        <p className="mt-1.5 whitespace-pre-wrap break-words font-mono type-caption text-idpxyz-text">{proposal.outcomeDetail}</p>
      ) : null}
      {/* 等人确认的默认展开：确认人该先看到这一份会登记什么，不该靠他想起来去点开。 */}
      <details className="mt-2" open={proposal.state === 'PENDING' ? true : undefined}>
        <summary className="cursor-pointer select-none type-caption text-idpxyz-textMuted hover:text-idpxyz-text">
          提议内容{proposal.state === 'PENDING' ? '（确认时按此原样登记）' : proposal.outcome ? `（登记结果 ${proposal.outcome}）` : ''}
        </summary>
        <div className="mt-2 border-l-2 border-idpxyz-border pl-3">
          <ProposalContent proposal={proposal} />
        </div>
      </details>
      {answer ? (
        <div className="mt-2">
          <AnswerBanner view={answer} />
        </div>
      ) : null}
    </li>
  );
}

export function ProposalsPanel({ answer, me, onChanged }: { answer: ApiResult<ProposalListBody> | null; me: string | null; onChanged: () => void }) {
  const mayConfirm = useMayMakeDecision('GOVERNANCE_CONFIRMATION');
  const mayWithdraw = useMayMakeDecision('GOVERNANCE_PROPOSAL_WITHDRAWAL');
  // 重读在途时照旧摆上一次答到的：清成「读取中」会把刚点完确认的那一条连同它的答复一起卸掉。
  const [shown, setShown] = useState(answer);
  if (answer !== null && answer !== shown) setShown(answer);

  if (shown === null) return <p className="type-body text-idpxyz-textMuted">正在读取提议…</p>;
  if (shown.kind !== 'outcome') return <AnswerBanner view={{ tone: 'warning', headline: `未能读取提议：${feedbackFor(shown, '读取').text}`, lines: [] }} />;
  const open = shown.body.proposals.filter((proposal) => proposal.state === 'PENDING');
  const closed = shown.body.proposals.filter((proposal) => proposal.state !== 'PENDING');
  const item = (proposal: ProposalRecord) => (
    <ProposalItem key={proposal.proposalId} proposal={proposal} me={me} mayConfirm={mayConfirm} mayWithdraw={mayWithdraw} onChanged={onChanged} />
  );
  return (
    <div>
      {open.length === 0 ? (
        <div>
          <p className="type-body text-idpxyz-text">没有待确认的提议。</p>
          <p className="mt-1 type-caption leading-5 text-idpxyz-textMuted">阶段评审、恢复、接管与改归范围由一人发起提议，另一位操作者在这里确认后才登记。</p>
        </div>
      ) : (
        <ul className="divide-y divide-idpxyz-border">{open.map(item)}</ul>
      )}
      {closed.length > 0 ? (
        <details className="mt-3 border-t border-idpxyz-border pt-3">
          <summary className="cursor-pointer select-none type-caption text-idpxyz-textMuted hover:text-idpxyz-text">已结束的提议 {closed.length} 条</summary>
          <ul className="mt-3 divide-y divide-idpxyz-border">{closed.map(item)}</ul>
        </details>
      ) : null}
    </div>
  );
}
