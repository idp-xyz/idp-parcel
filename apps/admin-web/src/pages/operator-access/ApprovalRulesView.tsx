import { useEffect, useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../catalogue-view';
import { selectClass } from '../party/PublicationFormFields';
import {
  approvalDutyRuleDraftProblem,
  approvalDutyRuleOutcomeNote,
  approvalDutyRulePayloadOf,
  approvalDutyRuleSentence,
  approverLevelWordsOf,
  emptyApprovalDutyRuleDraft,
  readApprovalDutyRuleForAdministration,
  registerApprovalDutyRule,
  separationChoices,
  separationWords,
  type ApprovalDutyRuleDraft,
  type ApprovalDutyRuleReadBody,
  type ApprovalDutyRuleRecord,
  type ApprovalDutyRuleRegistrationBody,
} from '../party/approval-duty-rule';
import { operatorSubjectOf } from './operator-names';
import { PricingDutyRuleCards } from './PricingDutyRuleCards';

/**
 * 「审批规则」视图：管人的同事在这里定录入的人与批准的人要不要分开。它放在「操作者与授予」而不是「审批与发布」，因为守口是
 * 操作者接入管理——规则约束的正是录入与批准的人，不让他们自己定。
 *
 * 一家公司一条，登了不能在页面上改（服务端撞键不覆盖）。所以表单不替人选任何一格，点登记之后还要再确认一次。
 * 版面按「一类审批一张卡」摆：商业发布稿、价卡发布与参考取值复核各一张。
 */
export function ApprovalRulesView({ nameOf }: { nameOf: (operator: string) => string | undefined }) {
  const [answer, setAnswer] = useState<ApiResult<ApprovalDutyRuleReadBody> | null>(null);
  const load = () => {
    setAnswer(null);
    void readApprovalDutyRuleForAdministration().then(setAnswer);
  };
  useEffect(load, []);

  return (
    <div className="flex-1 overflow-auto p-4">
      <div className="mx-auto flex max-w-3xl flex-col gap-3">
        <section className="flex flex-col gap-3 rounded border border-idpxyz-border bg-idpxyz-bg p-4" aria-label="商业发布稿的审批规则">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="type-value font-medium text-idpxyz-textBright">商业发布稿的审批</h2>
            {answer?.kind === 'outcome' ? (
              answer.body.registered ? (
                <StatusPill label="已登记" tone="good" />
              ) : (
                <StatusPill label="未登记" tone="warn" />
              )
            ) : null}
          </div>
          <p className="type-body text-idpxyz-textMuted">
            服务产品、客户合同、供应商协议和各册商业规则的新版本，录入后要有人批准才能发布。这里定批准要守的规则；没登记时，这些发布稿谁也批不了。
          </p>
          {answer === null ? (
            <p className="type-body text-idpxyz-textMuted">正在读取…</p>
          ) : answer.kind !== 'outcome' ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="type-body text-idpxyz-danger">{readProblemWords(answer)}</p>
              <Button variant="outline" size="sm" className="type-body" onClick={load}>
                重试
              </Button>
            </div>
          ) : answer.body.registered && answer.body.rule ? (
            <RuleFacts rule={answer.body.rule} nameOf={nameOf} />
          ) : (
            <RuleForm levels={answer.body.approverLevels} onSettled={load} nameOf={nameOf} />
          )}
        </section>
        <PricingDutyRuleCards />
      </div>
    </div>
  );
}

function readProblemWords(answer: ApiResult<ApprovalDutyRuleReadBody>): string {
  switch (answer.kind) {
    case 'notGranted':
      return '你的账号没有操作者接入管理授予，看不了也登不了审批规则。';
    case 'loginRequired':
      return '登录已失效，请重新登录。';
    case 'unconfigured':
      return '操作者渠道尚未配置。';
    default:
      return '这会儿没读到审批规则。';
  }
}

/** 册上那一条的几格事实。登记人登了姓名示姓名，没登示账号标识那一截；没有登记人的是实施方用命令登的。 */
function RuleFacts({ rule, nameOf }: { rule: ApprovalDutyRuleRecord; nameOf: (operator: string) => string | undefined }) {
  const registrant = rule.registeredBy ? (nameOf(rule.registeredBy) ?? operatorSubjectOf(rule.registeredBy)) : '实施方（开通时登记）';
  return (
    <>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 type-body">
        <dt className="text-idpxyz-textMuted">录入的人与批准的人</dt>
        <dd className="text-idpxyz-text">{separationWords(rule)}</dd>
        <dt className="text-idpxyz-textMuted">批准的人另须持有</dt>
        <dd className="text-idpxyz-text">{approverLevelWordsOf(rule.requiredApproverLevel)}</dd>
        <dt className="text-idpxyz-textMuted">登记人</dt>
        <dd className="text-idpxyz-text">{registrant}</dd>
        <dt className="text-idpxyz-textMuted">登记时间</dt>
        <dd className="text-idpxyz-text">{formatInstant(rule.registeredAt)}</dd>
      </dl>
      <p className="type-caption text-idpxyz-breadcrumb">一家公司只有一条，登记后不能在页面上更改。</p>
      <TechnicalDetails
        rows={[
          { label: '要求不同主体', value: String(rule.requiresDistinctSubjects) },
          { label: '要求的授予', value: rule.requiredApproverLevel ?? '（无）' },
          { label: '登记人', value: rule.registeredBy ?? '（无）' },
          { label: '接口', value: 'GET /commercial-approval-duty-rule-administration' },
        ]}
      />
    </>
  );
}

function RuleForm({
  levels,
  onSettled,
  nameOf,
}: {
  levels: string[];
  /** 册上有了东西（登上了，或撞上别人刚登的一条）之后叫它重读。 */
  onSettled: () => void;
  nameOf: (operator: string) => string | undefined;
}) {
  const [draft, setDraft] = useState<ApprovalDutyRuleDraft>(emptyApprovalDutyRuleDraft);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<ApprovalDutyRuleRegistrationBody> | null>(null);
  const problem = approvalDutyRuleDraftProblem(draft);
  const change = (next: Partial<ApprovalDutyRuleDraft>) => {
    setDraft((current) => ({ ...current, ...next }));
    // 改了内容，上一次确认的就不是眼前这份了。
    setConfirming(false);
    setAnswer(null);
  };
  const submit = () => {
    if (problem !== null || busy) return;
    setBusy(true);
    void registerApprovalDutyRule(approvalDutyRulePayloadOf(draft)).then((next) => {
      setBusy(false);
      setConfirming(false);
      setAnswer(next);
      // 登上了、重放，都读回册上那一条；冲突时册上是别人登的那一条，留在这里把话说完，由人点「看册上的规则」。
      if (next.kind === 'outcome' && approvalDutyRuleOutcomeNote(next.body.outcome).done) onSettled();
    });
  };
  const conflict = answer?.kind === 'outcome' && answer.body.outcome === 'CONTENT_CONFLICT' ? answer.body.rule : undefined;

  return (
    <div className="flex flex-col gap-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 type-body text-idpxyz-textMuted">录入的人与批准的人 *</legend>
        {separationChoices.map((choice) => (
          <label key={choice.value} className="flex items-start gap-2 type-body text-idpxyz-text">
            <input
              type="radio"
              name="approval-rule-separation"
              className="mt-0.5"
              checked={draft.separation === choice.value}
              disabled={busy}
              onChange={() => change({ separation: choice.value })}
            />
            <span>
              {choice.label}
              <span className="block type-caption text-idpxyz-textMuted">{choice.note}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <label className="flex max-w-sm flex-col gap-1 type-body">
        <span className="text-idpxyz-textMuted">批准的人另须持有</span>
        <select className={selectClass} value={draft.level} disabled={busy} onChange={(event) => change({ level: event.target.value })}>
          <option value="">不另外要求</option>
          {levels.map((level) => (
            <option key={level} value={level}>
              {approverLevelWordsOf(level)}授予
            </option>
          ))}
        </select>
        <span className="type-caption text-idpxyz-breadcrumb">批准这一步已要求「业务配置管理」权限，通常无需额外设置。</span>
      </label>

      {answer !== null ? <RegistrationAnswerLine answer={answer} /> : null}
      {conflict ? (
        <div className="flex flex-col gap-2 rounded border border-idpxyz-border bg-idpxyz-inputBg p-3">
          <RuleFacts rule={conflict} nameOf={nameOf} />
          <Button variant="outline" size="sm" className="self-start type-body" onClick={onSettled}>
            看册上的规则
          </Button>
        </div>
      ) : null}

      {confirming && problem === null ? (
        <div className="flex flex-col gap-2 rounded border border-idpxyz-border bg-idpxyz-inputBg p-3" role="alertdialog" aria-label="确认登记审批规则">
          <p className="type-body text-idpxyz-text">
            确认登记：{approvalDutyRuleSentence({ ...approvalDutyRulePayloadOf(draft), registeredAt: '' })}。
          </p>
          <p className="type-body text-idpxyz-textMuted">一家公司只有一条，登记后不能在页面上更改。</p>
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" size="sm" className="type-body" disabled={busy} onClick={() => setConfirming(false)}>
              再想想
            </Button>
            <Button variant="default" size="sm" className={`${primaryActionClass} type-body`} disabled={busy} onClick={submit}>
              {busy ? '登记中…' : '确认登记'}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-end gap-3">
          {problem ? <span className="type-caption text-idpxyz-textMuted">{problem}</span> : null}
          <Button
            variant="default"
            size="sm"
            className={`${primaryActionClass} type-body`}
            disabled={problem !== null || busy}
            onClick={() => setConfirming(true)}
          >
            登记审批规则
          </Button>
        </div>
      )}
    </div>
  );
}

function RegistrationAnswerLine({ answer }: { answer: ApiResult<ApprovalDutyRuleRegistrationBody> }) {
  switch (answer.kind) {
    case 'outcome': {
      const note = approvalDutyRuleOutcomeNote(answer.body.outcome);
      return (
        <p className={`type-body ${note.done ? 'text-idpxyz-text' : 'text-idpxyz-danger'}`} role="status">
          {note.text}
        </p>
      );
    }
    case 'callerProblem':
      return (
        <p className="type-body text-idpxyz-danger">
          请求的格式不对（{answer.code}）{answer.detail ? `：${answer.detail}` : ''}
        </p>
      );
    case 'notGranted':
      return <p className="type-body text-idpxyz-danger">你的账号没有操作者接入管理授予，登记不了审批规则。</p>;
    case 'loginRequired':
      return <p className="type-body text-idpxyz-danger">登录已失效，请重新登录。</p>;
    case 'unconfigured':
      return <p className="type-body text-idpxyz-danger">操作者渠道尚未配置。</p>;
    default:
      return <p className="type-body text-idpxyz-danger">答案未形成，没有登记。请稍后重试。</p>;
  }
}
