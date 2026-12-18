import { useEffect, useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import type { ApiResult } from '../catalogue-api';
import { selectClass } from '../party/PublicationFormFields';
import { approverLevelWordsOf } from '../party/approval-duty-rule';
import {
  pricingDutyRuleCopy,
  pricingDutyRuleKinds,
  pricingDutyRuleOutcomeNote,
  pricingDutyRuleSentence,
  readPricingDutyRules,
  registerPricingDutyRule,
  type PricingDutyRuleKind,
  type PricingDutyRuleReading,
  type PricingDutyRulesBody,
} from '../pricing/duty-rules';

/**
 * 「审批规则」视图里计价的两张卡：价卡发布的审批、参考取值的复核。两条一次读回，各登各的；一家公司各一条，登了不能在页面上
 * 改，所以表单不替人选任何一格，点登记之后还要再确认一次——同商业发布稿那张卡。
 */
export function PricingDutyRuleCards() {
  const [answer, setAnswer] = useState<ApiResult<PricingDutyRulesBody> | null>(null);
  const load = () => {
    setAnswer(null);
    void readPricingDutyRules().then(setAnswer);
  };
  useEffect(load, []);

  return (
    <>
      {pricingDutyRuleKinds.map((kind) => (
        <section
          key={kind}
          className="flex flex-col gap-3 rounded border border-idpxyz-border bg-idpxyz-bg p-4"
          aria-label={`${pricingDutyRuleCopy[kind].title}规则`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="type-value font-medium text-idpxyz-textBright">{pricingDutyRuleCopy[kind].title}</h2>
            {answer?.kind === 'outcome' ? (
              answer.body[kind].registered ? <StatusPill label="已登记" tone="good" /> : <StatusPill label="未登记" tone="warn" />
            ) : null}
          </div>
          <p className="type-body text-idpxyz-textMuted">{pricingDutyRuleCopy[kind].description}</p>
          {answer === null ? (
            <p className="type-body text-idpxyz-textMuted">正在读取…</p>
          ) : answer.kind !== 'outcome' ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="type-body text-idpxyz-danger">{readProblemWords(answer)}</p>
              <Button variant="outline" size="sm" className="type-body" onClick={load}>
                重试
              </Button>
            </div>
          ) : answer.body[kind].registered ? (
            <RuleFacts kind={kind} rule={answer.body[kind]} />
          ) : (
            <RuleForm kind={kind} grants={answer.body.grants} onSettled={load} />
          )}
        </section>
      ))}
    </>
  );
}

function readProblemWords(answer: ApiResult<PricingDutyRulesBody>): string {
  switch (answer.kind) {
    case 'notGranted':
      return '你的账号没有操作者接入管理授予，看不了也登不了这条规则。';
    case 'loginRequired':
      return '登录已失效，请重新登录。';
    case 'unconfigured':
      return '操作者渠道尚未配置。';
    default:
      return '这会儿没读到这条规则。';
  }
}

function RuleFacts({ kind, rule }: { kind: PricingDutyRuleKind; rule: PricingDutyRuleReading }) {
  const copy = pricingDutyRuleCopy[kind];
  return (
    <>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 type-body">
        <dt className="text-idpxyz-textMuted">
          {copy.maker}与{copy.checker}
        </dt>
        <dd className="text-idpxyz-text">{rule.requiresDistinctSubjects ? '必须是不同的人' : '可以是同一个人'}</dd>
        <dt className="text-idpxyz-textMuted">{copy.checker}另须持有</dt>
        <dd className="text-idpxyz-text">{approverLevelWordsOf(rule.requiredGrant)}</dd>
      </dl>
      <p className="type-caption text-idpxyz-breadcrumb">一家公司只有一条，登记后不能在页面上更改。</p>
      <TechnicalDetails
        rows={[
          { label: '要求不同主体', value: String(rule.requiresDistinctSubjects) },
          { label: '要求的授予', value: rule.requiredGrant ?? '（无）' },
          { label: '接口', value: 'GET /pricing-duty-rules-administration' },
        ]}
      />
    </>
  );
}

function RuleForm({ kind, grants, onSettled }: { kind: PricingDutyRuleKind; grants: string[]; onSettled: () => void }) {
  const copy = pricingDutyRuleCopy[kind];
  const [separation, setSeparation] = useState<'' | 'DISTINCT' | 'SAME_ALLOWED'>('');
  const [grant, setGrant] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<{ outcome: string }> | null>(null);
  const payload = { requiresDistinctSubjects: separation === 'DISTINCT', ...(grant === '' ? {} : { requiredGrant: grant }) };
  const change = (next: () => void) => {
    next();
    // 改了内容，上一次确认的就不是眼前这份了。
    setConfirming(false);
    setAnswer(null);
  };
  const submit = () => {
    if (separation === '' || busy) return;
    setBusy(true);
    void registerPricingDutyRule(kind, payload).then((next) => {
      setBusy(false);
      setConfirming(false);
      setAnswer(next);
      if (next.kind === 'outcome' && pricingDutyRuleOutcomeNote(next.body.outcome).done) onSettled();
    });
  };
  const choices = [
    { value: 'DISTINCT' as const, label: '必须是不同的人', note: copy.distinctNote },
    { value: 'SAME_ALLOWED' as const, label: '可以是同一个人', note: copy.sameNote },
  ];

  return (
    <div className="flex flex-col gap-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 type-body text-idpxyz-textMuted">
          {copy.maker}与{copy.checker} *
        </legend>
        {choices.map((choice) => (
          <label key={choice.value} className="flex items-start gap-2 type-body text-idpxyz-text">
            <input
              type="radio"
              name={`pricing-duty-rule-${kind}`}
              className="mt-0.5"
              checked={separation === choice.value}
              disabled={busy}
              onChange={() => change(() => setSeparation(choice.value))}
            />
            <span>
              {choice.label}
              <span className="block type-caption text-idpxyz-textMuted">{choice.note}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <label className="flex max-w-sm flex-col gap-1 type-body">
        <span className="text-idpxyz-textMuted">{copy.checker}另须持有</span>
        <select className={selectClass} value={grant} disabled={busy} onChange={(event) => change(() => setGrant(event.target.value))}>
          <option value="">不另外要求</option>
          {grants.map((name) => (
            <option key={name} value={name}>
              {approverLevelWordsOf(name)}授予
            </option>
          ))}
        </select>
        <span className="type-caption text-idpxyz-breadcrumb">这一步已要求「业务配置管理」权限，通常无需额外设置。</span>
      </label>

      {answer !== null ? <AnswerLine answer={answer} /> : null}

      {confirming && separation !== '' ? (
        <div
          className="flex flex-col gap-2 rounded border border-idpxyz-border bg-idpxyz-inputBg p-3"
          role="alertdialog"
          aria-label={`确认登记${copy.title}规则`}
        >
          <p className="type-body text-idpxyz-text">确认登记：{pricingDutyRuleSentence(kind, payload, approverLevelWordsOf)}。</p>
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
          {separation === '' ? (
            <span className="type-caption text-idpxyz-textMuted">
              先选{copy.maker}与{copy.checker}要不要是不同的人。
            </span>
          ) : null}
          <Button
            variant="default"
            size="sm"
            className={`${primaryActionClass} type-body`}
            disabled={separation === '' || busy}
            onClick={() => setConfirming(true)}
          >
            登记{copy.title}规则
          </Button>
        </div>
      )}
    </div>
  );
}

function AnswerLine({ answer }: { answer: ApiResult<{ outcome: string }> }) {
  switch (answer.kind) {
    case 'outcome': {
      const note = pricingDutyRuleOutcomeNote(answer.body.outcome);
      return (
        <p className={`type-body ${note.done ? 'text-idpxyz-text' : 'text-idpxyz-danger'}`} role="status">
          {note.text}
        </p>
      );
    }
    case 'callerProblem':
      return <p className="type-body text-idpxyz-danger">请求的格式不对（{answer.code}）。</p>;
    case 'notGranted':
      return <p className="type-body text-idpxyz-danger">你的账号没有操作者接入管理授予，登记不了这条规则。</p>;
    case 'loginRequired':
      return <p className="type-body text-idpxyz-danger">登录已失效，请重新登录。</p>;
    case 'unconfigured':
      return <p className="type-body text-idpxyz-danger">操作者渠道尚未配置。</p>;
    default:
      return <p className="type-body text-idpxyz-danger">答案未形成，没有登记。请稍后重试。</p>;
  }
}
