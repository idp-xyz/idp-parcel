import { useState } from 'react';
import { X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneText } from '../../components/status-tone';
import { currentDisplayTimeZone, wallTimeOf, wallTimeToRfc3339 } from '../moment';
import { AnswerBanner } from './AnswerBanner';
import { coordinateText, type CoverageRow } from './admission-coverage-view';
import { useMayMakeDecision } from '../use-operator-grants';
import { nameScope, submitProposal } from './registration-api';
import { proposalAnswerView, rescopePayloadOf, type AnswerView } from './registration-forms';
import { BasisSuggestion, Field, ScopeSelect } from './scope-fields';
import { ScopeRef, useScopeNames } from './ScopeNames';
import { scopeNamingOf } from './scope-names';

// 「改归范围」：把已经归入某个对象范围的写入，在切换时刻改归另一个范围。原来的归属在那一刻结束，新的归属与新范围上的生产权威
// 区间自同一刻起登，整份一笔。它把放行着的写入挪到另一个范围版本上，等于把生产重新交出去，所以走两人规则：这里只立提议。
//
// 切换时刻预填至少一小时之后的那个整点，不预填此刻：改归不追溯，确认要赶在切换时刻之前，留给另一位操作者的时间得够他看一眼。

function nextHour(now: Date): Date {
  const next = new Date(now.getTime() + 60 * 60 * 1000);
  next.setMinutes(0, 0, 0);
  return new Date(next.getTime() + 60 * 60 * 1000);
}

export function AdmissionRescopeDialog({
  writes,
  scopes,
  basisSuggestion,
  onClose,
  onAnswered,
}: {
  /** 要改归的各项，都带着此刻归在哪个范围。 */
  writes: readonly CoverageRow[];
  scopes: readonly string[];
  basisSuggestion?: string;
  onClose: () => void;
  onAnswered: () => void;
}) {
  const timeZone = currentDisplayTimeZone();
  const [toScope, setToScope] = useState('');
  const [switchAt, setSwitchAt] = useState(() => wallTimeOf(nextHour(new Date()), timeZone));
  const [basis, setBasis] = useState('');
  // 起名要放行写入的授予；只持提议授予的人新建的范围先没有名称，日后由能放行的人在右栏补。
  const mayName = useMayMakeDecision('GOVERNANCE_ADMISSION_OPENING');
  const [newScopeName, setNewScopeName] = useState('');
  const scopeNames = useScopeNames();
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [answer, setAnswer] = useState<AnswerView | null>(null);
  const [proposed, setProposed] = useState(false);

  const current = [...new Set(writes.map((write) => write.objectScope ?? ''))].filter((scope) => scope !== '');
  // 现在归着的那个范围不在候选里：选它等于没改。所选各项分属几个范围时都留着——归到其中一个是把它们并到一处。
  const candidates = scopes.filter((scope) => current.length !== 1 || scope !== current[0]);

  const submit = async () => {
    const built = rescopePayloadOf({ toScope, switchAt: wallTimeToRfc3339(switchAt, timeZone) ?? '', basis }, writes, new Date());
    if ('problem' in built) {
      setProblem(built.problem);
      return;
    }
    // 已在候选里、或已经起过名的不算新建：对它再起一次名会盖掉原来的名称与说明。
    const creatingScope = !scopes.includes(toScope.trim()) && !scopeNames.has(toScope.trim());
    const naming = creatingScope && mayName ? scopeNamingOf({ scope: toScope.trim(), name: newScopeName, note: '' }) : null;
    if (naming !== null && 'problem' in naming) {
      setProblem(newScopeName.trim() === '' ? '请给新建的范围起个名称，日后在页上按名称辨认它。' : naming.problem);
      return;
    }
    setProblem(null);
    setPending(true);
    if (naming !== null) {
      const named = await nameScope(naming.payload);
      if (named.kind !== 'outcome') {
        setPending(false);
        setAnswer(proposalAnswerView(named, '保存范围名称'));
        return;
      }
    }
    const result = await submitProposal('admission-rescope', built.payload);
    setPending(false);
    setAnswer(proposalAnswerView(result, '提议'));
    if (result.kind === 'outcome') {
      setProposed(result.body.outcome === 'PROPOSED' || result.body.outcome === 'ALREADY_PROPOSED');
      onAnswered();
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="lg" className="flex max-h-[90vh] flex-col overflow-hidden">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>改归 {writes.length} 项写入的对象范围</DialogTitle>
            <DialogDescription className="mt-1">
              把这些写入改归到另一个试点范围版本：原来的归属在切换时刻结束，新的归属自同一时刻生效，中间不留空档。由你提议，另一位操作者确认后登记。
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="min-h-0 flex-1 space-y-4 overflow-y-auto type-body leading-5 text-idpxyz-text">
          <div className="space-y-2 rounded-md border border-idpxyz-border bg-idpxyz-editor px-3 py-2.5">
            {current.map((scope) => (
              <div key={scope}>
                <p className="type-caption text-idpxyz-textMuted">
                  现在归在{' '}
                  <span className="text-idpxyz-text">
                    <ScopeRef value={scope} />
                  </span>
                </p>
                <ul className="mt-1.5 flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
                  {writes
                    .filter((write) => write.objectScope === scope)
                    .map((write) => (
                      <li key={write.key} title={coordinateText(write)} className="rounded border border-idpxyz-border bg-idpxyz-sidebar px-2 py-0.5 type-body text-idpxyz-text">
                        {write.label}
                      </li>
                    ))}
                </ul>
              </div>
            ))}
          </div>
          <Field label="新的对象范围" hint="改归到哪个试点范围。从已有的范围里选择，或新建一个；阶段评审已经定过编号的，新建时把编号改成评审记录上的那一个。">
            <ScopeSelect scopes={candidates} value={toScope} onChange={setToScope} newName={newScopeName} onNewName={mayName ? setNewScopeName : undefined} />
          </Field>
          <div className="sm:w-1/2 sm:pr-2">
            <Field label="切换时刻" hint="从这一刻起改归新范围。改归不追溯：另一位操作者要在这一刻之前确认，过了就得重新提议。">
              <Input type="datetime-local" step={1} value={switchAt} className="type-value" onChange={(event) => setSwitchAt(event.target.value)} />
            </Field>
          </div>
          <Field
            label="改归依据"
            hint="写明谁批准、凭什么改归，一句话即可；有批准单号或会议纪要编号就写编号。它随这次改归留在登记记录里，供日后核查。"
            action={<BasisSuggestion suggestion={basisSuggestion} onPick={setBasis} />}
          >
            <Input value={basis} placeholder="例如：12 月 10 日阶段评审通过范围 v2" className="type-value" onChange={(event) => setBasis(event.target.value)} />
          </Field>
          {problem ? <p className={`type-body ${statusToneText.danger}`}>{problem}</p> : null}
          {answer ? <AnswerBanner view={answer} /> : null}
        </DialogBody>
        <DialogFooter>
          {proposed ? (
            <Button type="button" className={primaryActionClass} onClick={onClose}>
              完成
            </Button>
          ) : (
            <>
              <Button type="button" variant="ghost" onClick={onClose}>
                关闭
              </Button>
              <Button type="button" className={primaryActionClass} onClick={() => void submit()} disabled={pending}>
                {pending ? '提交中…' : '提交提议'}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
