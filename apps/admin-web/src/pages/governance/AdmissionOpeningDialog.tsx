import { useState } from 'react';
import { Lock, X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input } from '@idpxyz/ui-primitives';
import { feedbackFor } from '../../components/action-feedback';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { statusToneText, type StatusTone } from '../../components/status-tone';
import { currentDisplayTimeZone, wallTimeOf, wallTimeToRfc3339 } from '../moment';
import { coordinateText, type BlockedWrite } from './admission-coverage-view';
import { nameScope, openAdmission, type OpeningItemAnswer, type OpeningStep } from './registration-api';
import { openingPayloadOf, openingStepView } from './registration-forms';
import { BasisSuggestion, Field, ScopeSelect } from './scope-fields';
import { ScopeRef, useScopeNames } from './ScopeNames';
import { scopeNamingOf } from './scope-names';
import { AnswerBanner } from './AnswerBanner';

// 「放行」（登记口叫开通）：所选写入在本公司归入一个对象范围（准入对照），本产品在那个范围上的生产权威区间同时登上。两本册各自一笔，
// 答复逐项说对照与区间各走到哪一步；停在半路的照实摆出来，原样再点一次从没到的那一步接着做，已登记的不会再登一行。
// 提交前只列要办的各项的名字；逐项两步的结果表等答复回来才出——提交前那张表两列全是「—」，只是占地方。

const pillTone: Record<StatusTone, 'good' | 'info' | 'warn' | 'bad'> = { success: 'good', info: 'info', warning: 'warn', danger: 'bad' };

function StepCell({ step }: { step: OpeningStep }) {
  const view = openingStepView(step);
  return (
    <div className="min-w-0 space-y-1">
      <StatusPill label={view.label} tone={pillTone[view.tone]} />
      {step.message ? <p className="break-words type-caption text-idpxyz-textMuted">{step.message}</p> : null}
      {step.conflicts.map((conflict) => (
        <p key={conflict} className="break-words font-mono type-caption text-idpxyz-text">
          冲突：{conflict}
        </p>
      ))}
    </div>
  );
}

export function AdmissionOpeningDialog({
  writes,
  fixedScope,
  newlyScoped = 0,
  suggestedScope,
  scopes,
  basisSuggestion,
  onClose,
  onAnswered,
}: {
  writes: readonly BlockedWrite[];
  /** 所选里有对照已在册的，对象范围取那一行的，不能改。 */
  fixedScope?: string;
  /** 范围已定时，所选里还没归范围、这次会一并归进去的有几项。 */
  newlyScoped?: number;
  /** 都没归范围时预填的对象范围：同族对照此刻只用着一个范围时给出，否则空串。 */
  suggestedScope: string;
  scopes: readonly string[];
  /** 放行依据可以一键引用的一句：最近一次阶段决定是 Go 时给出，没有就不摆那枚钮。 */
  basisSuggestion?: string;
  onClose: () => void;
  onAnswered: () => void;
}) {
  const timeZone = currentDisplayTimeZone();
  const [objectScope, setObjectScope] = useState(fixedScope ?? suggestedScope);
  // 起点按页面显示用的时区填墙钟时间，提交时换成带时区的写法——让人手写「2026-12-10T08:00:00Z」是把报文格式推给了人。
  const [startsAt, setStartsAt] = useState(() => wallTimeOf(new Date(), timeZone));
  const [basis, setBasis] = useState('');
  // 新建范围时顺手起的名字。能开这张对话框的人持放行写入的授予，起名要的正是这一项。
  const [newScopeName, setNewScopeName] = useState('');
  const scopeNames = useScopeNames();
  // 已在候选里、或已经起过名的不算新建：对它再起一次名会盖掉原来的名称与说明。
  const creatingScope = fixedScope === undefined && objectScope.trim() !== '' && !scopes.includes(objectScope.trim()) && !scopeNames.has(objectScope.trim());
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [items, setItems] = useState<OpeningItemAnswer[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const labels = new Map(writes.map((write) => [`${write.capability}:${write.code}`, write.label]));
  const verb = '放行';

  const done = (step: { state: string }) => step.state === 'LANDED' || step.state === 'ALREADY_IN_PLACE';
  const allDone = items !== null && items.every((item) => done(item.mapping) && done(item.interval));

  const submit = async () => {
    const built = openingPayloadOf({ objectScope, startsAt: wallTimeToRfc3339(startsAt, timeZone) ?? '', basis }, writes);
    if ('problem' in built) {
      setProblem(built.problem);
      return;
    }
    const naming = creatingScope ? scopeNamingOf({ scope: built.payload.objectScope, name: newScopeName, note: '' }) : null;
    if (naming !== null && 'problem' in naming) {
      setProblem(newScopeName.trim() === '' ? '请给新建的范围起个名称，日后在页上按名称辨认它。' : naming.problem);
      return;
    }
    setProblem(null);
    setPending(true);
    if (naming !== null) {
      // 先起名再放行：名称没登上就不往下走，免得册上多出一个只有编号、没人认得的范围。
      const named = await nameScope(naming.payload);
      if (named.kind !== 'outcome') {
        setPending(false);
        setFailure(feedbackFor(named, '保存范围名称').text);
        return;
      }
    }
    const answer = await openAdmission(built.payload);
    setPending(false);
    if (answer.kind === 'outcome') {
      setItems(answer.body.items);
      setFailure(null);
      onAnswered();
    } else {
      setFailure(feedbackFor(answer, verb).text);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="lg" className="flex max-h-[90vh] flex-col overflow-hidden">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>放行 {writes.length} 项写入</DialogTitle>
            <DialogDescription className="mt-1">
              {fixedScope
                ? '放行后，系统开始接受本公司提交的这些写入。对象范围已经定下，这里只需定生效起点，一人即可完成。'
                : '放行后，系统开始接受本公司提交的这些写入。选定对象范围与生效起点，一人即可完成。'}
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="min-h-0 flex-1 space-y-4 overflow-y-auto type-body leading-5 text-idpxyz-text">
          {items === null ? (
            <div className="rounded-md border border-idpxyz-border bg-idpxyz-editor px-3 py-2.5">
              <p className="type-caption text-idpxyz-textMuted">本次办理的写入</p>
              <ul className="mt-1.5 flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
                {writes.map((write) => (
                  <li key={write.key} title={coordinateText(write)} className="rounded border border-idpxyz-border bg-idpxyz-sidebar px-2 py-0.5 type-body text-idpxyz-text">
                    {write.label}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {fixedScope !== undefined ? (
            // 范围已定的不摆成输入框：一格长得能改却改不了，人会去试。
            <div>
              <p className="type-body text-idpxyz-textBright">对象范围</p>
              <p className="mt-1 flex items-center gap-2 rounded-md border border-idpxyz-border bg-idpxyz-editor px-3 py-2">
                <Lock className="h-3.5 w-3.5 shrink-0 text-idpxyz-textMuted" aria-hidden />
                <span className="type-value text-idpxyz-text">
                  <ScopeRef value={fixedScope} />
                </span>
              </p>
              <p className="mt-1 type-caption leading-5 text-idpxyz-textMuted">
                {newlyScoped > 0
                  ? `所选里有 ${writes.length - newlyScoped} 项已经归入这个范围，放行沿用它，这里不能改。另外 ${newlyScoped} 项还没归范围，这次会一并归进来；不想这样，请关闭后只勾那几项单独放行。`
                  : '所选写入已经归入这个范围，放行沿用它，这里不能改。要改归别的范围，请关闭后在清单上勾选这些写入，点「改归范围」。'}
              </p>
            </div>
          ) : (
            <Field
              label="对象范围"
              hint={
                scopes.length === 0
                  ? '写入归入哪个试点范围。本公司还没有范围，这里新建第一个：起个名称即可；阶段评审已经定过编号的，把编号改成评审记录上的那一个。'
                  : creatingScope
                    ? '新建一个范围：起个名称即可。阶段评审已经定过编号的，把编号改成评审记录上的那一个。'
                    : suggestedScope !== ''
                      ? '这些写入归入哪个试点范围。已选中本公司同类写入正在使用的范围，一般无需修改。'
                      : '这些写入归入哪个试点范围。请从本公司已有的范围里选择，或新建一个。'
              }
            >
              <ScopeSelect scopes={scopes} value={objectScope} onChange={setObjectScope} newName={newScopeName} onNewName={setNewScopeName} />
            </Field>
          )}
          <div className="sm:w-1/2 sm:pr-2">
            <Field label="生效起点" hint="从这一刻起放行，已预填为现在。">
              <Input type="datetime-local" step={1} value={startsAt} className="type-value" onChange={(event) => setStartsAt(event.target.value)} />
            </Field>
          </div>
          <Field
            label="放行依据"
            hint="写明谁批准、凭什么放行，一句话即可；有批准单号或会议纪要编号就写编号。它随这次放行留在登记记录里，供日后核查。"
            action={<BasisSuggestion suggestion={basisSuggestion} onPick={setBasis} />}
          >
            <Input value={basis} placeholder="例如：12 月 10 日上线评审会决定放行" className="type-value" onChange={(event) => setBasis(event.target.value)} />
          </Field>
          {problem ? <p className={`type-body ${statusToneText.danger}`}>{problem}</p> : null}
          {failure ? <AnswerBanner view={{ tone: 'danger', headline: failure, lines: [] }} /> : null}
          {items !== null ? (
            <div>
              <p className="mb-1.5 type-body font-bold text-idpxyz-textBright">办理结果</p>
              <table className="w-full border-collapse type-body">
                <thead>
                  <tr className="text-left type-caption text-idpxyz-textMuted">
                    <th className="py-1.5 pr-3 font-normal">写入</th>
                    <th className="w-[30%] whitespace-nowrap py-1.5 pr-3 font-normal">归入范围（准入对照）</th>
                    <th className="w-[30%] whitespace-nowrap py-1.5 font-normal">生效期间（生产权威区间）</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={`${item.capability}:${item.factKind}`} className="border-t border-idpxyz-border align-top">
                      <td className="py-2 pr-3" title={coordinateText({ capability: item.capability, code: item.factKind })}>
                        {labels.get(`${item.capability}:${item.factKind}`) ?? item.factKind}
                      </td>
                      <td className="py-2 pr-3">
                        <StepCell step={item.mapping} />
                      </td>
                      <td className="py-2">
                        <StepCell step={item.interval} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </DialogBody>
        <DialogFooter>
          {/* 各项都登记上了就只剩「完成」：再摆一枚「再放行一次」是请人把办成的事重办一遍。有没成的才留重试。 */}
          {allDone ? (
            <Button type="button" className={primaryActionClass} onClick={onClose}>
              完成
            </Button>
          ) : (
            <>
              <Button type="button" variant="ghost" onClick={onClose}>
                关闭
              </Button>
              <Button type="button" className={primaryActionClass} onClick={() => void submit()} disabled={pending}>
                {pending ? `${verb}中…` : items ? '重试' : verb}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
