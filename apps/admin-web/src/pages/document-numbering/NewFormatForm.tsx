import { useEffect, useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneBanner } from '../../components/status-tone';
import { contextTokenGuideOf, checkTokenGuide, templateTokenGuide, contextTokenWord } from '../../vocabulary/document-numbering';
import { wallTimeOf, formatInstant } from '../moment';
import { FormatBuilder } from './FormatBuilder';
import { ChangeDialog, PlanFields, usePlan, ZonePicker, field as fieldClass, link, type Changed } from './ChangeFields';
import {
  previewDocumentNumber,
  registerRuleVersion,
  type CheckAlgorithm,
  type ApiResult,
  type PreviewBody,
  type PreviewPayload,
  type DocumentNumberingReadBody,
} from './api';
import {
  checkAlgorithmOf,
  contextNoteOf,
  previewViewOf,
  overlapSourceWords,
  ruleRegistrationAnswerOf,
  startSequenceFrom,
  startSequenceProblem,
  templateProblem,
  type RuleRow,
  type RuleDraft,
} from './rows';
import { templateUsesCheck, formatPartsOf } from './format-builder';
import {
  nextBoundary,
  exactWallTime,
  pendingVersions,
  sequenceWarning,
  templateChoices,
  widthOf,
  previewEligible,
  zoneAt,
} from './planning';
import { TemplateParts } from './TemplateParts';

// 旧结果不能在新请求等待期间继续显示或用于确认。重读规则册、切换生效时刻、退出模拟都重新核对。
function usePreview(payload: PreviewPayload | undefined, stamp: string) {
  const [retry, setRetry] = useState(0);
  const key = JSON.stringify([payload, stamp, retry]);
  const [answer, setAnswer] = useState<{ key: string; result: ApiResult<PreviewBody> }>();
  useEffect(() => {
    if (!payload) {
      setAnswer(undefined);
      return;
    }
    let cancelled = false;
    setAnswer(undefined);
    const timer = window.setTimeout(async () => {
      const result = await previewDocumentNumber(payload);
      if (!cancelled) setAnswer({ key, result });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key]);
  return { key, result: answer?.key === key ? answer.result : undefined, retry: () => setRetry((n) => n + 1) };
}

export function NewFormatForm({
  row,
  body,
  initial,
  close,
  changed,
  secret,
  zoneSetup,
  reload,
}: {
  row: RuleRow;
  body: DocumentNumberingReadBody;
  initial: RuleDraft;
  close: () => void;
  changed: Changed;
  secret: () => void;
  zoneSetup: () => void;
  reload: () => void;
}) {
  const [template, changeTemplate] = useState(initial.template);
  const [startInput, setStart] = useState(String(initial.startSequence));
  const [algorithm, setAlgorithm] = useState<CheckAlgorithm>(initial.checkAlgorithm);
  const [busy, setBusy] = useState(false);
  const [problem, report] = useState('');
  const [blocked, block] = useState('');
  const [sim, setSim] = useState(false);
  const [simZone, setSimZone] = useState('');
  const [sampleTime, setSampleTime] = useState('');
  const [sampleSeq, setSampleSeq] = useState('');
  const [confirmation, confirm] = useState('');
  const [baseline, rebase] = useState(body.revision);
  const plan = usePlan(body, !row.record.versions.length);
  const checkAlgorithm = templateUsesCheck(template) ? algorithm : 'NONE';
  const start = startSequenceFrom(startInput);
  const number = sim && sampleSeq ? startSequenceFrom(sampleSeq) : start;
  const zone = sim ? simZone : zoneAt(body, plan.instant);
  const sampleAt = sim && sampleTime && zone ? exactWallTime(sampleTime, zone) : plan.instant;
  const timingProblem = sim ? (!zone ? '请选择模拟时区。' : sampleTime && !sampleAt ? '请输入有效的模拟时间。' : '') : plan.error;
  const payload =
    number && template.trim() && !timingProblem
      ? {
          documentType: row.code,
          template,
          startSequence: number,
          checkAlgorithm,
          at: sampleAt || undefined,
          timeZone: sim ? zone : undefined,
        }
      : undefined;
  const { key, result, retry } = usePreview(payload, body.at);
  const data = result?.kind === 'outcome' ? result.body : undefined;
  const view = result && previewViewOf(result, number ?? 1);
  const draft = { template, startSequence: start ?? 0, checkAlgorithm };
  const planned = plan.instant
    ? pendingVersions(row.record.versions, body.at)
        .filter((v) => Date.parse(v.effectiveFrom) <= Date.parse(plan.instant!))
        .pop()
    : undefined;
  const invalid = templateProblem(
    draft,
    planned
      ? { template: planned.template, startSequence: planned.startSequence ?? 1, checkAlgorithm: checkAlgorithmOf(planned.checkAlgorithm) }
      : row,
  );
  const sequenceProblem = startSequenceProblem(sim && sampleSeq ? sampleSeq : startInput);
  const overlapConfirmed = confirmation === key;
  const stale = baseline !== body.revision;
  const canSave =
    plan.valid &&
    !stale &&
    !busy &&
    !invalid &&
    !sim &&
    !sequenceProblem &&
    !timingProblem &&
    !blocked &&
    previewEligible(data, overlapConfirmed);
  const upcoming = pendingVersions(row.record.versions, body.at);
  const dirty =
    template !== row.template || plan.dirty || startInput !== String(row.startSequence) || checkAlgorithm !== row.checkAlgorithm;
  const digits = widthOf(template);
  const context = formatPartsOf(template).flatMap((part) => (part.kind === 'context' ? [part.token] : []));
  const contextNote =
    view?.kind === 'sample'
      ? contextNoteOf(
          row.contextTokens
            .filter((t) => context.some((v) => v === t.token))
            .map((t) => ({ word: contextTokenWord(row.code, t.token), sample: t.sample })),
          view.contextRoom,
        )
      : '';
  useEffect(() => {
    confirm('');
    report('');
  }, [key]);
  const apply = (value: RuleDraft) => {
    changeTemplate(value.template);
    setAlgorithm(value.checkAlgorithm);
    setStart(String(value.startSequence));
  };
  const enterSim = (value: boolean) => {
    setSim(value);
    setSampleTime('');
    setSampleSeq('');
    if (value) setSimZone(zoneAt(body, plan.instant) ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  };
  const submit = async () => {
    if (!canSave || data?.outcome !== 'PREVIEW_RENDERED' || !start) return;
    setBusy(true);
    const answer = await registerRuleVersion({
      documentType: row.code,
      template,
      startSequence: start,
      checkAlgorithm,
      effectiveFrom: plan.instant,
      change: { ...plan.change, review: data.review, confirmOverlap: overlapConfirmed },
    });
    setBusy(false);
    const feedback = ruleRegistrationAnswerOf(answer, row.type);
    if (feedback.landed) {
      changed(plan.instant ? '已安排' + row.type.name + '编号规则变更' : row.type.name + '编号规则已提交');
      return;
    }
    if (answer.kind !== 'outcome') block(body.at);
    report(feedback.words);
  };
  const refresh = () => {
    reload();
    report('');
    confirm('');
  };
  const footerHelp = stale
    ? '规则册已变化，请核对当前规则。'
    : problem ||
      (blocked === body.at
        ? '请刷新核对提交结果。'
        : sim
          ? '模拟不会保存。退出模拟后请重新核对。'
          : invalid ||
            (!plan.valid
              ? '请填写生效方式和变更原因。'
              : view?.kind === 'sample' && view.overlaps.length && !overlapConfirmed
                ? '请先确认编号重叠风险。'
                : ''));
  return (
    <ChangeDialog
      wide
      title={'修改编号规则 · ' + row.type.name}
      busy={busy}
      close={close}
      dirty={dirty}
      footer={
        <>
          <div className="mr-auto max-w-[60%] text-idpxyz-breadcrumb" role="status">
            {footerHelp}
            {stale ? (
              <button
                className={link}
                onClick={() => {
                  rebase(body.revision);
                  block('');
                  retry();
                }}
              >
                按最新规则重新预览
              </button>
            ) : (
              blocked && (
                <button
                  className={link}
                  onClick={
                    blocked === body.at
                      ? refresh
                      : () => {
                          block('');
                          retry();
                        }
                  }
                >
                  {blocked === body.at ? '刷新核对' : '重新核对'}
                </button>
              )
            )}
          </div>
          <Button size="sm" className={primaryActionClass} disabled={!canSave} onClick={submit}>
            {busy ? '提交中…' : plan.instant ? '确认定时生效' : '确认修改'}
          </Button>
        </>
      }
    >
      <div className="grid shrink-0 grid-cols-2 gap-4 border-b border-idpxyz-border bg-idpxyz-editor px-5 py-3">
        <div className="min-w-0 space-y-1">
          <p className="text-idpxyz-breadcrumb">当前规则 · {row.reset.short}</p>
          <TemplateParts template={row.template} documentType={row.code} />
          <p className="break-all font-mono font-semibold">{row.sample || '未配置编号时区'}</p>
        </div>
        <div className="min-w-0 space-y-1" aria-live="polite">
          <p className="text-idpxyz-breadcrumb">{sim ? '模拟示例 · 不可提交' : '新规则示例 · 不占号'}</p>
          {!template.trim()
            ? '请设置编号格式'
            : sequenceProblem ||
              timingProblem ||
              (!view ? (
                '正在预览…'
              ) : view.kind === 'sample' ? (
                <>
                  <p className="break-all font-mono type-title font-semibold text-idpxyz-textBright">{view.sample}</p>
                  <p>
                    {view.reset.short} ·{' '}
                    {data?.outcome === 'PREVIEW_RENDERED' && (
                      <>
                        {data.timeZone} · {wallTimeOf(new Date(data.at), data.timeZone).slice(0, 10)}
                      </>
                    )}
                  </p>
                </>
              ) : view.kind === 'noZone' ? (
                '编号时区未配置，尚未检查重叠风险。'
              ) : view.kind === 'failed' ? (
                <span>
                  预览失败，无法提交。{' '}
                  <button className={link} onClick={retry}>
                    重试预览
                  </button>
                </span>
              ) : (
                view.words
              ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-auto p-5">
        <div className="flex flex-wrap justify-between gap-2">
          <span className="text-idpxyz-breadcrumb">按起始流水示例，实际编号可能续号或跳号。已开立单据不变。</span>
          <button className={link} onClick={() => enterSim(!sim)}>
            {sim ? '退出模拟' : '模拟时区和周期'}
          </button>
        </div>
        {planned && (
          <div className="rounded border border-idpxyz-border p-2">
            此时已有排期　
            <TemplateParts template={planned.template} documentType={row.code} />　{formatInstant(planned.effectiveFrom)} 生效
          </div>
        )}
        {row.record.dateTimeZone.source === 'ISSUER_BUSINESS_TIME_ZONE' && <p>{row.dateZone.sentence} 预览按所示时区模拟。</p>}
        {sim && (
          <div className="space-y-2 rounded border border-idpxyz-border p-3">
            <ZonePicker label="模拟时区" zone={simZone} select={setSimZone} />
            <div className="flex flex-wrap items-end gap-2">
              <label>
                当地时间
                <input
                  type="datetime-local"
                  aria-label="模拟当地时间"
                  className={fieldClass}
                  value={sampleTime}
                  onChange={(e) => setSampleTime(e.target.value)}
                />
              </label>
              {(['day', 'month', 'year'] as const).map((kind, i) => (
                <button
                  className={link}
                  key={kind}
                  disabled={!zone}
                  onClick={() => zone && setSampleTime(nextBoundary(plan.instant ?? body.at, zone, kind))}
                >
                  {['次日', '下月', '次年'][i]}零点
                </button>
              ))}
            </div>
            <label className="block">
              模拟流水
              <input
                aria-label="模拟流水"
                className={fieldClass}
                placeholder={startInput}
                value={sampleSeq}
                onChange={(e) => setSampleSeq(e.target.value)}
              />
            </label>
            {digits && digits < 12 && (
              <button className={link} onClick={() => setSampleSeq(String(10 ** digits))}>
                测试超过 {digits} 位
              </button>
            )}
          </div>
        )}
        {view?.kind === 'noZone' && (
          <button className={link} onClick={zoneSetup}>
            设置编号时区
          </button>
        )}
        {view?.kind === 'rejected' && view.reason === 'SCRAMBLE_SECRET_NOT_CONFIGURED' && (
          <button className={link} onClick={secret}>
            高级设置 · 加扰密钥
          </button>
        )}
        {contextNote && <p>{contextNote}</p>}
        {view?.kind === 'sample' && view.overlaps.length > 0 && (
          <section className={'space-y-1.5 rounded border p-3 ' + statusToneBanner.warning}>
            <strong>可能与已有编号重叠</strong>
            {view.overlaps.map((item) => (
              <p key={item.template} className="break-words">
                {overlapSourceWords(item)}　<TemplateParts template={item.template} documentType={row.code} />　
                {item.example && '示例 ' + item.example}
              </p>
            ))}
            <p>示例仅展示格式。实际遇到已用编号会跳号，连续冲突可能导致开单失败。</p>
            {!sim && (
              <label className="block">
                <input type="checkbox" checked={overlapConfirmed} onChange={(e) => confirm(e.target.checked ? key : '')} />{' '}
                我已核对重叠风险，仍要使用该规则
              </label>
            )}
          </section>
        )}
        <section className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <strong>常用模板</strong>
            {templateChoices(
              row.defaultTemplate,
              row.contextTokens.map((t) => t.token),
            ).map((choice) => (
              <Button key={choice.value} variant="outline" size="sm" onClick={() => changeTemplate(choice.value)}>
                {'token' in choice ? contextTokenWord(row.code, choice.token) + '分段' : choice.label}
              </Button>
            ))}
            <button className={link} onClick={() => apply(row)}>
              还原当前规则
            </button>
            <button className={link} onClick={() => apply({ template: row.defaultTemplate, startSequence: 1, checkAlgorithm: 'NONE' })}>
              恢复产品默认
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <strong>编号组成</strong>
            <TemplateParts template={template} documentType={row.code} />
          </div>
          <FormatBuilder
            template={template}
            onChange={changeTemplate}
            documentType={row.code}
            contextTokens={row.contextTokens}
            checkAlgorithm={checkAlgorithm}
            onCheckAlgorithmChange={setAlgorithm}
          />
          <details className="type-body">
            <summary className="cursor-pointer select-none text-idpxyz-link">直接写格式</summary>
            <div className="mt-1.5 space-y-1.5 leading-5 text-idpxyz-text">
              <input
                className={`${fieldClass} font-mono`}
                value={template}
                spellCheck={false}
                autoComplete="off"
                aria-label="格式的写法"
                onChange={(event) => changeTemplate(event.target.value)}
                aria-invalid={!template.trim()}
              />
              <p>与上面逐段搭的是同一份格式，改哪边都行。花括号以外的字原样出现在号里；花括号里写下面这些部件：</p>
              <table className="w-full text-left">
                <thead className="text-idpxyz-breadcrumb">
                  <tr>
                    <th className="py-0.5 pr-2 font-normal">写法</th>
                    <th className="py-0.5 pr-2 font-normal">是什么</th>
                    <th className="py-0.5 pr-2 font-normal">例如</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    ...templateTokenGuide,
                    ...row.contextTokens.map((entry) => contextTokenGuideOf(row.code, entry.token, entry.sample)),
                    checkTokenGuide,
                  ].map((entry) => (
                    <tr key={entry.token} className="align-top">
                      <td className="py-0.5 pr-2 font-mono">{entry.token}</td>
                      <td className="py-0.5 pr-2">
                        {entry.label}
                        {entry.note ? <span className="block text-idpxyz-breadcrumb">{entry.note}</span> : null}
                      </td>
                      <td className="py-0.5 pr-2 font-mono">{entry.example}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </section>
        <div className="grid gap-5 border-t border-idpxyz-border pt-4 md:grid-cols-2">
          <div className="space-y-2">
            <label className="block space-y-1">
              <strong>起始流水号</strong>
              <input
                aria-label="起始流水号"
                className={fieldClass}
                inputMode="numeric"
                value={startInput}
                onChange={(e) => setStart(e.target.value)}
              />
            </label>
            <p>每个周期按此起点计数。本期已使用的流水不会回退。</p>
            {digits && <p>{digits} 位为最少位数，普通流水超出后会增加长度。</p>}
            {number && <p className="text-idpxyz-danger">{sequenceWarning(template, number)}</p>}
            {upcoming.map((v) => (
              <p key={v.effectiveFrom} className="break-all">
                已排期　{formatInstant(v.effectiveFrom)} · {v.template}
              </p>
            ))}
          </div>
          <PlanFields plan={plan} body={body} />
        </div>
      </div>
    </ChangeDialog>
  );
}
