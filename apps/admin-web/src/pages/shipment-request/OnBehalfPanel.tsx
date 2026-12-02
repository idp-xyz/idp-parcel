import { useState } from 'react';
import { X } from 'lucide-react';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { cancelParcel, withdrawShipmentRequest, type ApiResult, type CancellationResponseBody, type WithdrawalResponseBody } from './api';
import { CancellationOutcomeCard } from './CancelParcelPage';
import { Field, inputClass } from './controls';
import {
  cancellationDraftOf,
  emptyInstruction,
  instructionProblems,
  originalHint,
  withdrawalDraftOf,
  type DetailOnBehalfAction,
  type OnBehalfInstruction,
} from './on-behalf';
import { parcelNoOf } from './ref-no';
import { ParcelNo } from './refs';
import { ResultPanel } from './ResultPanel';
import { shipmentRefText, type ShipmentRef } from './shipment-ref';
import { WithdrawalOutcomeCard } from './WithdrawShipmentRequestPage';

// 运单详情上的代录动作（dox/decisions.md「运单代录」）：人已经站在这张运单上，不再让他去另一页把号抄一遍。
// 填原因与原件、确认、看结果都在这一条里；发出去的草案与撤回页、取消页同一份（on-behalf.ts）。
//
// 这一条挂在详情页那一层而不是正文里：办完要重读运单，正文随之重挂，结果卡若跟着正文走会在人看到之前被卸掉。
// 所以打开时就把要办的对象记成 target，重读期间照旧摆着。

/** 打开动作那一刻记下的对象：办的是哪一张运单的哪一个动作，取消时有哪几件可选。 */
export interface OnBehalfTarget {
  action: DetailOnBehalfAction;
  ref: ShipmentRef;
  parcels: string[];
}

type Sent =
  | { action: 'withdraw'; result: ApiResult<WithdrawalResponseBody> }
  | { action: 'cancel'; entries: Array<{ parcelId: string; result: ApiResult<CancellationResponseBody> }> };

const words: Record<DetailOnBehalfAction, { title: string; verb: string; lead: string; confirm: string; hold: string }> = {
  withdraw: {
    title: '替客户撤回这票运单',
    verb: '撤回',
    lead: '客户在受理之前要停掉这票运单时用。整票撤回，录过的内容不会删。',
    confirm: '确认撤回',
    hold: '先不撤回',
  },
  cancel: {
    title: '替客户取消包裹',
    verb: '取消',
    lead: '客户要停掉已受理的运单时用，按包裹逐件判。货已经收寄的包裹取消不了，会转到「货物处置」。',
    confirm: '确认取消',
    hold: '先不取消',
  },
};

function confirmText(target: OnBehalfTarget, instruction: OnBehalfInstruction, chosen: string[]): string {
  const tail = `原因：${instruction.reason.trim()}。所凭原件：${instruction.original.trim()}。代录人记为你本人。`;
  if (target.action === 'withdraw') {
    return `将替客户撤回${shipmentRefText(target.ref)}这一票：它不再等受理；录过的内容与记录都保留，撤回本身也记在案。${tail}`;
  }
  return (
    // 包裹号照屏上勾选那一栏的写法（去前缀）：确认时看到的号要与刚才勾的那一个对得上。
    `将替客户逐件申请取消${shipmentRefText(target.ref)}里的 ${chosen.length} 件包裹：${chosen.map(parcelNoOf).join('、')}。` +
    `每件单独判，可能只取消一部分；已经收寄的包裹取消不了，会转到货物处置。${tail}`
  );
}

export function OnBehalfPanel({ target, onClose, onDone }: { target: OnBehalfTarget; onClose: () => void; onDone: () => void }) {
  const [instruction, setInstruction] = useState<OnBehalfInstruction>(emptyInstruction);
  // 只有一件时替人勾上；几件时不替他选——取消哪几件是客户指令里的内容，不是默认值。
  const [chosen, setChosen] = useState<string[]>(target.parcels.length === 1 ? target.parcels : []);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);
  const word = words[target.action];

  const setField = (field: keyof OnBehalfInstruction) => (value: string) => {
    setInstruction((current) => ({ ...current, [field]: value }));
    setProblems({});
  };

  function ask() {
    const found: Record<string, string> = { ...instructionProblems(instruction, word.verb) };
    if (target.action === 'cancel' && chosen.length === 0) found.parcels = '至少勾一件包裹。';
    setProblems(found);
    if (Object.keys(found).length === 0) setConfirming(true);
  }

  async function send() {
    setConfirming(false);
    setPending(true);
    try {
      if (target.action === 'withdraw') {
        setSent({ action: 'withdraw', result: await withdrawShipmentRequest(withdrawalDraftOf(target.ref.shipmentRequestId, instruction)) });
      } else {
        const requestedAt = new Date();
        const entries: Array<{ parcelId: string; result: ApiResult<CancellationResponseBody> }> = [];
        // 顺序逐件受理：每件独立请求独立作答，后件失败不动前件。
        for (const parcelId of chosen) {
          entries.push({ parcelId, result: await cancelParcel(cancellationDraftOf(target.ref.shipmentRequestId, parcelId, instruction, requestedAt)) });
          setSent({ action: 'cancel', entries: [...entries] });
        }
      }
    } finally {
      setPending(false);
      onDone();
    }
  }

  return (
    <section aria-label={word.title} className="shrink-0 border-b border-idpxyz-border bg-idpxyz-sidebar px-4 py-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="type-value font-bold text-idpxyz-textBright">{word.title}</h2>
          <p className="mt-0.5 type-caption text-idpxyz-textMuted">{word.lead}</p>
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} disabled={pending} aria-label="收起" title="收起">
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>

      {sent === null ? (
        <div className="mt-3 space-y-3">
          {target.action === 'cancel' ? (
            <fieldset>
              <legend className="type-caption text-idpxyz-textMuted">取消哪几件</legend>
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                {target.parcels.map((parcelId) => (
                  <label key={parcelId} className="flex items-center gap-1.5 type-body text-idpxyz-text">
                    <input
                      type="checkbox"
                      checked={chosen.includes(parcelId)}
                      onChange={(event) => {
                        setChosen((current) => (event.target.checked ? [...current, parcelId] : current.filter((id) => id !== parcelId)));
                        setProblems({});
                      }}
                    />
                    <ParcelNo parcelId={parcelId} />
                  </label>
                ))}
              </div>
              {problems.parcels ? <p className="mt-1 type-caption text-idpxyz-textBright">{problems.parcels}</p> : null}
            </fieldset>
          ) : null}
          <div className="grid grid-cols-2 gap-3">
            <Field label={`${word.verb}原因`} required error={problems.reason} hint="一句话说明，记在案。">
              <input className={inputClass} value={instruction.reason} onChange={(event) => setField('reason')(event.target.value)} />
            </Field>
            <Field label="客户指令原件" required error={problems.original} hint={originalHint}>
              <input className={inputClass} value={instruction.original} onChange={(event) => setField('original')(event.target.value)} />
            </Field>
          </div>
          <Button variant="secondary" disabled={pending} onClick={ask}>
            {pending ? '正在提交…' : target.action === 'withdraw' ? '撤回这票运单' : '取消勾选的包裹'}
          </Button>
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          {sent.action === 'withdraw' ? (
            <ResultPanel result={sent.result} pending={false} renderOutcome={(body, status) => <WithdrawalOutcomeCard body={body} status={status} />} />
          ) : (
            sent.entries.map(({ parcelId, result }) => (
              <div key={parcelId} className="space-y-1">
                <div className="type-body text-idpxyz-textMuted">
                  包裹 <ParcelNo parcelId={parcelId} className="text-idpxyz-text" />
                </div>
                <ResultPanel result={result} pending={false} renderOutcome={(body, status) => <CancellationOutcomeCard body={body} status={status} />} />
              </div>
            ))
          )}
          {pending ? <p className="type-caption text-idpxyz-textMuted">正在逐件提交…</p> : null}
        </div>
      )}

      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={confirming}
        tone="danger"
        title={word.title}
        message={confirmText(target, instruction, chosen)}
        confirmLabel={word.confirm}
        cancelLabel={word.hold}
        onConfirm={() => void send()}
        onCancel={() => setConfirming(false)}
      />
    </section>
  );
}
