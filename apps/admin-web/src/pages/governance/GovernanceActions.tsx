import { useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { useMayMakeDecision } from '../use-operator-grants';
import { registerSuspension, submitProposal, type ApiResult, type ProposalAnswerBody, type ProposalCommand, type RegistrationBody } from './registration-api';
import {
  instantNow,
  proposalAnswerView,
  proposalForms,
  registrationAnswerView,
  resumptionForm,
  stageReviewForm,
  suspensionForm,
  takeoverForm,
} from './registration-forms';
import { GoLiveSummary } from './GoLiveSummary';
import { RegistrationFormDialog } from './RegistrationFormDialog';

// 试点治理页的登记动作：暂停一人即成（事件来了要马上停）；阶段评审、恢复与接管交上去是一条提议，等另一位操作者确认才落册。
// 摆不摆按钮按各自那一种运营决定的授予；服务端照样判。

type Open = 'suspend' | ProposalCommand | null;

export function GovernanceActions({
  actingName,
  unresumedSuspensionIds,
  onChanged,
}: {
  actingName: string;
  unresumedSuspensionIds: readonly string[];
  onChanged: () => void;
}) {
  const maySuspend = useMayMakeDecision('GOVERNANCE_SUSPENSION');
  const mayPropose = useMayMakeDecision('GOVERNANCE_PROPOSAL');
  const [open, setOpen] = useState<Open>(null);
  if (!maySuspend && !mayPropose) {
    return <p className="type-body text-idpxyz-textMuted">你的账号没有治理登记的授予；要登暂停或提议评审，请管账号的人逐项授予。</p>;
  }
  const close = () => setOpen(null);
  const describeProposal = (verb: string) => (result: ApiResult<ProposalAnswerBody>) => proposalAnswerView(result, verb);
  const proposalDefinition = (command: ProposalCommand) =>
    command === 'stage-review' ? stageReviewForm : command === 'resume' ? resumptionForm(unresumedSuspensionIds) : takeoverForm;

  return (
    <div className="flex flex-wrap gap-2">
      {maySuspend ? (
        <Button type="button" size="sm" variant="outline" onClick={() => setOpen('suspend')}>
          暂停
        </Button>
      ) : null}
      {mayPropose
        ? (Object.keys(proposalForms) as ProposalCommand[]).map((command) => (
            <Button key={command} type="button" size="sm" variant="outline" onClick={() => setOpen(command)}>
              {proposalForms[command].title}
            </Button>
          ))
        : null}
      {open === 'suspend' ? (
        <RegistrationFormDialog<RegistrationBody>
          title="暂停"
          description="暂停立即生效，一人即成。九件缺一不成；执行人预填的是你登记的名字，册上记的是这一格写的。"
          definition={suspensionForm}
          prefill={{ executedBy: actingName, occurredAt: instantNow(), effectiveAt: instantNow() }}
          verb="登记暂停"
          submit={registerSuspension}
          describe={(result) => (result.kind === 'outcome' ? registrationAnswerView(result.body.registration) : proposalAnswerView(result, '登记暂停'))}
          onClose={close}
          onAnswered={onChanged}
        />
      ) : null}
      {open !== null && open !== 'suspend' ? (
        <RegistrationFormDialog<ProposalAnswerBody>
          title={proposalForms[open].title}
          description={`${proposalForms[open].describe} 交上去先预演：此刻落不了册的不立提议、逐条摆出；落得了的等另一位操作者确认。`}
          definition={proposalDefinition(open)}
          verb="提议"
          submit={(payload) => submitProposal(open, payload)}
          describe={describeProposal('提议')}
          aside={open === 'stage-review' ? <GoLiveSummary /> : undefined}
          onClose={close}
          onAnswered={onChanged}
        />
      ) : null}
    </div>
  );
}
