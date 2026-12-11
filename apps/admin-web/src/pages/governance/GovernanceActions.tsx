import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button, DropdownMenu, MenuItem, MenuLabel } from '@idpxyz/ui-primitives';
import { useMayMakeDecision } from '../use-operator-grants';
import { registerSuspension, submitProposal, type ApiResult, type ProposalAnswerBody, type ProposalCommand, type RegistrationBody } from './registration-api';
import {
  instantNow,
  proposalAnswerView,
  proposalCommandLabels,
  formSections,
  formWithContext,
  proposalForms,
  type FormContext,
  registrationAnswerView,
  resumptionForm,
  stageReviewForm,
  suspensionForm,
  takeoverForm,
} from './registration-forms';
import { GoLiveSummary } from './GoLiveSummary';
import { RegistrationFormDialog } from './RegistrationFormDialog';

// 试点治理页的登记动作：暂停一人即成（事件来了要马上停）；阶段评审、恢复与接管交上去是一条提议，等另一位操作者确认才落册。
// 摆不摆按各自那一种运营决定的授予；服务端照样判。动作在页头：它们一个月用不上几回，不占正文。发起提议的菜单里每一项带一句
// 这件事做什么，菜单头上写明要另一人确认——点进表单之前就知道这一步不会直接登记。

type Open = 'suspend' | ProposalCommand | null;

const proposalNotes: Record<ProposalCommand, string> = {
  'stage-review': '对一个试点范围（连同当时的配置与规则）作出 Go 或 No-Go 的决定，登记后不可更改。',
  resume: '解除一条暂停，需提供放行证据、一致性核对与盘点。',
  takeover: '原来那条线停写之后，指定范围改由新的一条线写入。',
};

export function GovernanceActions({
  actingName,
  unresumedSuspensionIds,
  formContext,
  onChanged,
}: {
  actingName: string;
  /** 表单能从页上取到的候选：已有的范围、写入项、写入方。 */
  formContext: FormContext;
  unresumedSuspensionIds: readonly string[];
  onChanged: () => void;
}) {
  const maySuspend = useMayMakeDecision('GOVERNANCE_SUSPENSION');
  const mayPropose = useMayMakeDecision('GOVERNANCE_PROPOSAL');
  const [open, setOpen] = useState<Open>(null);
  if (!maySuspend && !mayPropose) return null;
  const close = () => setOpen(null);
  const describeProposal = (verb: string) => (result: ApiResult<ProposalAnswerBody>) => proposalAnswerView(result, verb);
  const proposalDefinition = (command: ProposalCommand) =>
    formWithContext(command === 'stage-review' ? stageReviewForm : command === 'resume' ? resumptionForm(unresumedSuspensionIds) : takeoverForm, formContext);

  return (
    <>
      {mayPropose ? (
        <DropdownMenu
          align="right"
          trigger={
            <Button type="button" variant="outline" size="sm">
              发起提议
              <ChevronDown className="ml-1 h-3.5 w-3.5" aria-hidden />
            </Button>
          }
        >
          <MenuLabel>由你提议，另一位操作者确认后登记</MenuLabel>
          {(Object.keys(proposalForms) as ProposalCommand[]).map((command) => (
            <MenuItem key={command} className="w-[300px] flex-col items-start gap-0.5 py-2" onSelect={() => setOpen(command)}>
              <span className="type-body font-bold text-idpxyz-textBright">{proposalCommandLabels[command]}</span>
              <span className="type-caption leading-4 text-idpxyz-textMuted">{proposalNotes[command]}</span>
            </MenuItem>
          ))}
        </DropdownMenu>
      ) : null}
      {maySuspend ? (
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen('suspend')}>
          登记暂停
        </Button>
      ) : null}
      {open === 'suspend' ? (
        <RegistrationFormDialog<RegistrationBody>
          title="登记暂停"
          description="暂停立即生效，一人即可完成。九项内容缺一不可；执行人已预填为你登记的姓名，登记时以该栏填写的内容为准。"
          definition={formWithContext(suspensionForm, formContext)}
          sections={formSections.suspend}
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
          description={`${proposalForms[open].describe} 提交时系统先预演：无法登记的不会生成提议，并逐条列出原因；可以登记的生成提议，等待另一位操作者确认。`}
          definition={proposalDefinition(open)}
          sections={formSections[open]}
          verb="提议"
          submit={(payload) => submitProposal(open, payload)}
          describe={describeProposal('提议')}
          aside={open === 'stage-review' ? <GoLiveSummary /> : undefined}
          onClose={close}
          onAnswered={onChanged}
        />
      ) : null}
    </>
  );
}
