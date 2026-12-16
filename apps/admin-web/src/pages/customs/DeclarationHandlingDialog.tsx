import { useState } from 'react';
import { X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { feedbackFor } from '../../components/action-feedback';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneText } from '../../components/status-tone';
import { selectClass } from '../party/PublicationFormFields';
import { stateDeclarationHandling, type CustomsCaseBody, type DeclarationUnitBody } from './api';
import {
  chosenAgreementNote,
  handlingChoiceOf,
  handlingLanded,
  handlingOptions,
  handlingPayloadOf,
  handlingRefusalText,
  lastHandlingChoice,
  unstatedUnitsAlike,
  type BrokerAgreementChoice,
} from './declaration-handling';

/**
 * 写明一个报关批次由谁报关。放行前、放行后写都行；已经写过的可以改，要说为什么改——先前照旧的那一家算过的报关费随之撤下。
 * 没写过的，带出同一条线（辖区、方向、监管程序相同）最近写的那一家，人看过再保存。
 */
export function DeclarationHandlingDialog({
  record,
  unit,
  cases,
  agreements,
  onClose,
  onSaved,
}: {
  record: CustomsCaseBody;
  unit: DeclarationUnitBody;
  /** 手上这一页的清关单：带出上次写的，数还没写的另外几批。 */
  cases: readonly CustomsCaseBody[];
  /** null 是读不到供应商协议册。 */
  agreements: readonly BrokerAgreementChoice[] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { addToast } = useToast();
  const current = handlingChoiceOf(unit.handling);
  const suggested = current === '' ? lastHandlingChoice(cases, record, unit) : '';
  const alike = current === '' ? unstatedUnitsAlike(cases, record, unit) : [];
  const [choice, setChoice] = useState(current || suggested);
  const [reason, setReason] = useState('');
  const [together, setTogether] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const changing = current !== '' && choice !== current;
  const options = handlingOptions(agreements ?? []);
  // 写过的那份协议不在读回的册里（读不到册、协议只剩壳）时也要选得中它，否则打开一看像没写过。
  const listed = choice === '' || options.some((option) => option.value === choice);

  const agreementNote = chosenAgreementNote(choice, agreements);

  const save = async () => {
    const payload = handlingPayloadOf(unit.unit, choice, changing ? reason : '');
    if (payload === null) return setProblem('先选由谁报关。');
    if (changing && reason.trim() === '') return setProblem('写一句为什么改。');
    setBusy(true);
    setProblem(null);
    const units = together ? [unit.unit, ...alike] : [unit.unit];
    let written = 0;
    for (const unitId of units) {
      const answer = await stateDeclarationHandling({ ...payload, unitId });
      const refusal =
        answer.kind !== 'outcome' ? feedbackFor(answer, '保存').text : handlingLanded(answer.body) ? null : handlingRefusalText(answer.body);
      if (refusal !== null) {
        setBusy(false);
        setProblem(units.length > 1 ? `写好了 ${written} 批，停在 ${unitId}：${refusal}` : refusal);
        if (written > 0) onSaved();
        return;
      }
      written += 1;
    }
    addToast({ type: 'success', title: units.length > 1 ? `已写明 ${units.length} 批由谁报关` : '已写明由谁报关' });
    onSaved();
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="md">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>这一批由谁报关</DialogTitle>
            <DialogDescription className="mt-1">
              <span className="font-mono">{unit.unit}</span>，{unit.members.length} 件。海关全部放行之后，系统照选的这份协议算出报关费，再拿去核对报关行的账单。
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="space-y-3 type-body leading-5 text-idpxyz-text">
          <label className="flex flex-col gap-1">
            <span>由谁报关 *</span>
            <select className={selectClass} value={choice} disabled={busy} onChange={(event) => setChoice(event.target.value)}>
              <option value="">请选择</option>
              {listed ? null : <option value={choice}>{choice.slice(choice.indexOf('/') + 1)}</option>}
              {options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            {suggested !== '' && choice === suggested ? (
              <span className="text-idpxyz-breadcrumb">照同一辖区、方向和监管程序上一次写的带出来的，请核对。</span>
            ) : null}
            {agreementNote ? (
              <span className={agreementNote.tone === 'warning' ? statusToneText.warning : 'text-idpxyz-breadcrumb'}>{agreementNote.text}</span>
            ) : null}
            {agreements === null ? (
              <span className={statusToneText.warning}>读不到供应商协议，只能选本公司自己报。需要有查看商业资料的授予。</span>
            ) : null}
          </label>
          {changing ? (
            <label className="flex flex-col gap-1">
              <span>为什么改 *</span>
              <Input value={reason} disabled={busy} placeholder="例如：原报关行临时报不了，换了一家" onChange={(event) => setReason(event.target.value)} />
              <span className="text-idpxyz-breadcrumb">已经照原来那一家算出的报关费会撤下，按新选的重算。</span>
            </label>
          ) : null}
          {alike.length > 0 ? (
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={together} disabled={busy} onChange={(event) => setTogether(event.target.checked)} />
              <span>
                这一页还有 {alike.length} 批没写、辖区方向和监管程序都相同，也这样写
                <span className="block break-all font-mono type-caption text-idpxyz-breadcrumb">{alike.join('、')}</span>
              </span>
            </label>
          ) : null}
          {problem ? (
            <p role="alert" className="text-idpxyz-danger">
              {problem}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button type="button" className={primaryActionClass} onClick={() => void save()} disabled={busy || (current !== '' && !changing)}>
            {busy ? '保存中…' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
