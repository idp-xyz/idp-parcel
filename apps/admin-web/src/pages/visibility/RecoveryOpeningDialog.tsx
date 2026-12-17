import { useEffect, useRef, useState } from 'react';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { InstantInput } from '../../components/guided-form/InstantInput';
import { primaryActionClass } from '../../components/primary-action';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { objectNouns } from '../../vocabulary/objects';
import { formatInstant } from '../moment';
import { listBusinessParties, listGroupLegalEntities } from '../party/api';
import { legalEntityPickerOptions, supplierPickerOptions } from '../party/party-registration-fields';
import { SearchableSelect, useLoaded } from '../party/PublicationFormFields';
import { usePartyNames } from '../settlement/party-names';
import { Field, inputClass } from '../shipment-request/controls';
import { parcelIdsOfDisplay } from '../shipment-request/ref-no';
import { commandNoteOf, type OperatorNote } from '../shipment-request/words';
import type { ClaimReference } from './claim-api';
import { claimKindOptions } from './claim-terms';
import { Blocked, card } from './ClaimDetailParts';
import { listRecoveryOptions, openRecovery, type EnteredRecoveryDeadline, type RecoveryCandidateRecord, type RecoveryOptionsResponseBody } from './recovery-api';
import {
  agreedNote,
  assertionStep,
  dueText,
  emptyOpeningForm,
  noticeStep,
  openingBlockedReason,
  otherParty,
  recoveryAlreadyOpen,
  recoveryDecisionText,
  recoveryReceiptOptions,
  recoveryRecorded,
  type RecoveryOpeningForm,
} from './recovery-handling';
import { useClaimTerms } from './use-claim-terms';

// 「立项追偿」：先认包裹，系统照成本记录列出经手过它的各家供应商、各凭哪一版协议、照协议最晚哪天要提，人挑向谁追。不在名单里的（保险、
// 报关行以外的责任方、协议不管这件事的）另填是谁、凭什么、钱归哪个主体。
//
// 不问客户有没有索赔、责任定没定：供应商的期限从它经手那天就在走，等客户索赔办完往往就过了。

/** 从一项客户索赔或一件异常案件过来的，带着那边已经知道的几样。 */
export interface RecoverySeed {
  parcel: string;
  kind?: string;
  claim?: ClaimReference;
  caseId?: string;
}

type Options = RecoveryOptionsResponseBody & { parcel: string };

const parcelUnknown = 'PARCEL_NOT_FOUND';

/** 屏上的包裹号多半去了前缀，先试补回前缀的那一个，再试原样的；这一问只读，换一个再问是安全的。 */
async function optionsForDisplay(display: string, kind: string) {
  const candidates = parcelIdsOfDisplay(display.trim()).reverse();
  let parcel = candidates[0];
  let answer = await listRecoveryOptions(parcel, kind);
  for (const candidate of candidates.slice(1)) {
    if (answer.kind !== 'outcome' || answer.body.outcome !== parcelUnknown) break;
    parcel = candidate;
    answer = await listRecoveryOptions(candidate, kind);
  }
  return { parcel, answer };
}

/** 同一家可能凭两版协议经手过，两样合在一起才指得明是哪一行。 */
const candidateKey = (candidate: RecoveryCandidateRecord) => JSON.stringify([candidate.supplier, candidate.agreement]);

function serviceText(candidate: RecoveryCandidateRecord): string {
  const latest = candidate.services.map((service) => service.at).sort((left, right) => Date.parse(right) - Date.parse(left))[0];
  return `为这件包裹办过 ${candidate.services.length} 次${latest ? `，最近一次 ${formatInstant(latest, { precision: 'day' })}` : ''}`;
}

function OpeningFields({ seed, onClose, onOpened }: { seed?: RecoverySeed; onClose: () => void; onOpened: (matter: string, parcel: string) => void }) {
  const names = usePartyNames();
  const { terms } = useClaimTerms();
  const parties = useLoaded(listBusinessParties);
  const entities = useLoaded(listGroupLegalEntities);
  const { addToast } = useToast();
  const [display, setDisplay] = useState(seed?.parcel ?? '');
  const [looking, setLooking] = useState(false);
  const [options, setOptions] = useState<Options | null>(null);
  const [form, setForm] = useState<RecoveryOpeningForm>(() => ({ ...emptyOpeningForm, kind: seed?.kind ?? '' }));
  const [blocked, setBlocked] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<OperatorNote | null>(null);
  const asked = useRef(0);

  const change = (patch: Partial<RecoveryOpeningForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setBlocked(null);
  };
  const lookUp = (parcelDisplay: string, kind: string) => {
    if (parcelDisplay.trim() === '') {
      setBlocked('请填包裹号。');
      return;
    }
    const turn = ++asked.current;
    setLooking(true);
    setBlocked(null);
    setNote(null);
    void optionsForDisplay(parcelDisplay, kind).then(({ parcel, answer }) => {
      if (turn !== asked.current) return;
      setLooking(false);
      if (answer.kind !== 'outcome') {
        setOptions(null);
        setNote(commandNoteOf('查包裹', answer, () => '', () => ''));
        return;
      }
      if (answer.body.outcome === parcelUnknown) {
        setOptions(null);
        setBlocked('认不出这件包裹。核对包裹号，或确认运单已经受理。');
        return;
      }
      setOptions({ ...answer.body, parcel });
    });
  };
  const lookUpOnce = useRef(lookUp);
  useEffect(() => {
    if (seed) lookUpOnce.current(seed.parcel, seed.kind ?? '');
    return () => {
      asked.current += 1;
    };
    // 窗口每次打开都是新的一份，带进来的包裹只在打开时查一次。
  }, [seed]);

  const candidates = options?.candidates ?? [];
  const pursued = (counterparty: string) =>
    (options?.matters ?? []).find((matter) => matter.counterparty === counterparty && matter.kind === form.kind && matter.closure === undefined);
  const chosen = candidates.find((candidate) => candidateKey(candidate) === form.candidate);
  const other = form.candidate === otherParty;
  const entersDeadlines = other || chosen?.agreed.state === 'NOT_STATED';
  const standing = other ? (form.counterparty === '' ? undefined : pursued(form.counterparty)) : chosen ? pursued(chosen.supplier) : undefined;
  const now = new Date();

  const pickKind = (kind: string) => {
    change({ kind, candidate: '' });
    // 期限是照损失类型算的，换一种就重新问。
    if (options && kind !== '') lookUp(options.parcel, kind);
  };
  const submit = () => {
    if (!options) return;
    const reason = openingBlockedReason(form, entersDeadlines);
    setBlocked(reason);
    if (reason) return;
    const deadline = (kind: string, at: string): EnteredRecoveryDeadline[] =>
      entersDeadlines && at !== '' ? [{ kind, at, metBy: form.metBy, basis: form.deadlineBasis.trim() }] : [];
    setPending(true);
    setNote(null);
    void openRecovery({
      parcel: options.parcel,
      kind: form.kind,
      counterparty: chosen ? chosen.supplier : form.counterparty,
      agreement: chosen?.agreement ?? '',
      legalEntity: chosen ? '' : form.legalEntity,
      grounds: chosen ? '' : form.grounds.trim(),
      deadlines: [...deadline(noticeStep, form.noticeBy), ...deadline(assertionStep, form.claimBy)],
      claimBatch: seed?.claim?.batch ?? '',
      claimItem: seed?.claim?.item ?? '',
      case: seed?.caseId ?? '',
    }).then((answer) => {
      setPending(false);
      const said = commandNoteOf('立项追偿', answer, (body) => recoveryDecisionText(body, '已立项，接着核定该要多少、向对方提出索赔。'), (body) => body.outcome);
      const matter = answer.kind === 'outcome' ? answer.body.matter : undefined;
      if (answer.kind === 'outcome' && matter && (answer.body.outcome === recoveryRecorded || answer.body.outcome === recoveryAlreadyOpen)) {
        addToast({ type: answer.body.outcome === recoveryRecorded ? 'success' : 'info', title: said.text });
        onOpened(matter.matterId, matter.parcel);
        onClose();
        return;
      }
      setNote(said);
    });
  };

  return (
    <>
      <DialogBody className="space-y-3 type-body leading-5 text-idpxyz-text">
        <Field label={objectNouns.parcelNumber} required>
          <div className="flex gap-2">
            <input
              className={inputClass}
              value={display}
              disabled={pending}
              placeholder="运单详情或面单上的包裹号"
              onChange={(event) => {
                setDisplay(event.target.value);
                // 换了包裹，先前查到的各家就不是它的了。
                setOptions(null);
                change({ candidate: '' });
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') lookUp(display, form.kind);
              }}
            />
            <Button type="button" variant="outline" className="shrink-0" disabled={looking || pending} onClick={() => lookUp(display, form.kind)}>
              {looking ? '正在查…' : '查包裹'}
            </Button>
          </div>
        </Field>
        {options ? (
          <Field label="哪种损失" required hint="协议按损失类型写赔多少、最晚哪天要提。同一件包裹有两种损失的，分开立项。">
            <select className={inputClass} value={form.kind} disabled={pending || looking} onChange={(event) => pickKind(event.target.value)}>
              <option value="">请选择</option>
              {claimKindOptions(terms, form.kind === '' ? [] : [form.kind]).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        {options && form.kind !== '' ? (
          <fieldset className="space-y-2" disabled={pending || looking}>
            <legend className="mb-1 type-body text-idpxyz-textMuted">向谁追</legend>
            {candidates.map((candidate) => {
              const key = candidateKey(candidate);
              const noted = agreedNote(candidate.agreed, true);
              return (
                <label key={key} className={`${card} flex items-start gap-2`}>
                  <input type="radio" name="recovery-candidate" className="mt-1" checked={form.candidate === key} onChange={() => change({ candidate: key })} />
                  <span className="min-w-0">
                    <span className="block font-medium text-idpxyz-textBright">{names.party(candidate.supplier) ?? candidate.supplier}</span>
                    <span className="block break-words">
                      {serviceText(candidate)}，协议 <span className="font-mono">{candidate.agreement}</span>
                    </span>
                    {looking ? null : pursued(candidate.supplier) ? (
                      <span className="block text-idpxyz-textBright">已经在向这一家追这种损失。</span>
                    ) : (
                      <>
                        {(candidate.agreed.deadlines ?? []).map((deadline) => (
                          <span key={deadline.kind} className="block">
                            照协议 {dueText(deadline, now)}。
                          </span>
                        ))}
                        {noted ? <span className="block text-idpxyz-breadcrumb">{noted}</span> : null}
                      </>
                    )}
                  </span>
                </label>
              );
            })}
            {candidates.length === 0 && !looking ? <p>没有查到哪家供应商为这件包裹收过费用。承运或报关的成本登记之后会列在这里；现在就要追的，在下面写明是谁、凭什么。</p> : null}
            <label className={`${card} flex items-start gap-2`}>
              <input type="radio" name="recovery-candidate" className="mt-1" checked={other} onChange={() => change({ candidate: otherParty })} />
              <span className="min-w-0">
                <span className="block font-medium text-idpxyz-textBright">{candidates.length === 0 ? '写明是谁' : '别的责任方'}</span>
                <span className="block">不照系统里的供应商协议追的，例如保险公司、事故的肇事方。</span>
              </span>
            </label>
          </fieldset>
        ) : null}
        {options && other ? (
          <>
            <Field label="是哪一家" required hint="名单里没有的，先到「往来单位」登记。">
              <SearchableSelect
                ariaLabel="是哪一家"
                options={parties?.kind === 'outcome' ? supplierPickerOptions(parties.body) : []}
                value={form.counterparty}
                disabled={pending}
                onChange={(counterparty) => change({ counterparty })}
              />
            </Field>
            <Field label="凭什么向它追" required hint="保单号、事故认定书编号、对方签过字的交接单。">
              <input className={inputClass} value={form.grounds} disabled={pending} onChange={(event) => change({ grounds: event.target.value })} />
            </Field>
            <Field label="追回来的钱归哪个公司主体" required>
              <SearchableSelect
                ariaLabel="追回来的钱归哪个公司主体"
                options={entities?.kind === 'outcome' ? legalEntityPickerOptions(entities.body) : []}
                value={form.legalEntity}
                disabled={pending}
                onChange={(legalEntity) => change({ legalEntity })}
              />
            </Field>
          </>
        ) : null}
        {standing ? <p className="text-idpxyz-textBright">已经在向这一家追这种损失，不用再立一项。</p> : null}
        {options && entersDeadlines && !standing ? (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Field label="最晚什么时候通知对方" hint="没有约定的不填。">
                <InstantInput future value={form.noticeBy} onChange={(noticeBy) => change({ noticeBy })} />
              </Field>
              <Field label="最晚什么时候提出索赔" hint="没有约定的不填，以后也能补。">
                <InstantInput future value={form.claimBy} onChange={(claimBy) => change({ claimBy })} />
              </Field>
            </div>
            {form.noticeBy !== '' || form.claimBy !== '' ? (
              <div className="grid grid-cols-2 gap-2">
                <Field label="做到哪一步算赶上" required>
                  <select className={inputClass} value={form.metBy} disabled={pending} onChange={(event) => change({ metBy: event.target.value })}>
                    {recoveryReceiptOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="期限凭什么定的" required>
                  <input className={inputClass} value={form.deadlineBasis} disabled={pending} placeholder="保单条款、对方来函" onChange={(event) => change({ deadlineBasis: event.target.value })} />
                </Field>
              </div>
            ) : null}
          </>
        ) : null}
        <Blocked text={blocked} />
        {note ? (
          <div role="status" className={note.tone === 'outcome' ? 'text-idpxyz-text' : 'text-idpxyz-textMuted'}>
            {note.text}
            <TechnicalDetails rows={note.technical} />
          </div>
        ) : null}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          取消
        </Button>
        {standing ? (
          <Button
            type="button"
            className={primaryActionClass}
            onClick={() => {
              onOpened(standing.matterId, standing.parcel);
              onClose();
            }}
          >
            看那一项
          </Button>
        ) : (
          <Button type="button" className={primaryActionClass} disabled={pending || looking || !options} onClick={submit}>
            {pending ? '正在立项…' : '立项追偿'}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

export function RecoveryOpeningDialog({ open, seed, onOpenChange, onOpened }: {
  open: boolean;
  seed?: RecoverySeed;
  onOpenChange: (open: boolean) => void;
  /** 立上了，或者早就在追：两种都交回那一项。 */
  onOpened: (matter: string, parcel: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="max-h-[90vh] overflow-y-auto">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>立项追偿</DialogTitle>
            <DialogDescription className="mt-1">
              包裹丢了、坏了、误了，责任在供应商或别人一方时，立一项向它追。不用等客户索赔办完：供应商的期限多半从它经手那天就开始算。
            </DialogDescription>
          </div>
        </DialogHeader>
        {open ? <OpeningFields seed={seed} onClose={() => onOpenChange(false)} onOpened={onOpened} /> : null}
      </DialogContent>
    </Dialog>
  );
}
