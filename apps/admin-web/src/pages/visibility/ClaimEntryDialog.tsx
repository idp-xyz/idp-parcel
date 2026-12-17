import { useState } from 'react';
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
import { usePartyNames } from '../settlement/party-names';
import { Field, inputClass } from '../shipment-request/controls';
import { parcelIdsOfDisplay } from '../shipment-request/ref-no';
import { commandNoteOf, type OperatorNote } from '../shipment-request/words';
import { listClaimEntryOptions, recordClaimOnBehalf, type ClaimEntryOptionsResponseBody, type ClaimReference } from './claim-api';
import { claimDecisionText, claimEntryBlockedReason, claimMoved, emptyClaimEntryForm, type ClaimEntryForm } from './claim-handling';
import { useClaimWords } from './use-claim-words';

// 「登记索赔」：客户打电话、发邮件来索赔时，客服照原件替客户登进来，往下走与客户经接口提交的同一条审核。先认包裹：客户是谁、有哪几份
// 合同能索赔、谁能代提，都从包裹查出来，人不必去别的页抄编号。

type EntryOptions = ClaimEntryOptionsResponseBody & { parcel: string };

/** 屏上的包裹号多半去了 `DPCL-` 前缀，先试补回前缀的那一个，再试原样的；这一问只读，换一个再问是安全的。 */
async function optionsForDisplay(display: string) {
  const candidates = parcelIdsOfDisplay(display.trim()).reverse();
  let parcel = candidates[0];
  let answer = await listClaimEntryOptions(parcel);
  for (const candidate of candidates.slice(1)) {
    if (answer.kind !== 'outcome' || answer.body.outcome !== 'PARCEL_NOT_ATTRIBUTED') break;
    parcel = candidate;
    answer = await listClaimEntryOptions(candidate);
  }
  return { parcel, answer };
}

/** 只有一种可选时直接选上，不叫人去点一个没有选择的选单。 */
function only(values: readonly string[]): string {
  return values.length === 1 ? values[0] : '';
}

function ClaimEntryFields({ onClose, onRecorded }: { onClose: () => void; onRecorded: (claim: ClaimReference | null) => void }) {
  // 一次登记一个标识：没等到答复重交时答原来那一项，不会多登一项。窗口关掉再开是另一次登记。
  const [entryId] = useState(() => crypto.randomUUID());
  const names = usePartyNames();
  const words = useClaimWords();
  const { addToast } = useToast();
  const [display, setDisplay] = useState('');
  const [looking, setLooking] = useState(false);
  const [options, setOptions] = useState<EntryOptions | null>(null);
  const [form, setForm] = useState<ClaimEntryForm>(emptyClaimEntryForm);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<OperatorNote | null>(null);

  const change = (patch: Partial<ClaimEntryForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setBlocked(null);
  };
  const contracts = options?.contracts ?? [];
  const kinds = contracts.find((contract) => contract.contract === form.contract)?.coveredKinds ?? [];
  const applicants = options?.applicants ?? [];

  const lookUp = () => {
    if (display.trim() === '') {
      setBlocked('请填包裹号。');
      return;
    }
    setLooking(true);
    setBlocked(null);
    setNote(null);
    setOptions(null);
    void optionsForDisplay(display).then(({ parcel, answer }) => {
      setLooking(false);
      if (answer.kind !== 'outcome') {
        setNote(commandNoteOf('查包裹', answer, () => '', () => ''));
        return;
      }
      if (answer.body.outcome === 'PARCEL_NOT_ATTRIBUTED') {
        setBlocked('认不出这件包裹属于哪个客户，或者你看不到这个客户。核对包裹号，或确认运单已经受理。');
        return;
      }
      setOptions({ ...answer.body, parcel });
      const offered = answer.body.contracts ?? [];
      const contract = only(offered.map((scope) => scope.contract));
      setForm((current) => ({
        ...current,
        contract,
        kind: only(offered.find((scope) => scope.contract === contract)?.coveredKinds ?? []),
        applicant: only(answer.body.applicants ?? []),
      }));
    });
  };

  const submit = () => {
    if (!options) return;
    const reason = claimEntryBlockedReason(form, new Date());
    setBlocked(reason);
    if (reason) return;
    setPending(true);
    setNote(null);
    void recordClaimOnBehalf({
      entryId,
      parcel: options.parcel,
      contract: form.contract,
      kind: form.kind,
      applicant: form.applicant.trim(),
      submittedAt: form.submittedAt,
      original: form.original.trim(),
    }).then((answer) => {
      setPending(false);
      const said = commandNoteOf('登记索赔', answer, claimDecisionText, (body) => body.outcome);
      if (answer.kind === 'outcome' && claimMoved(answer.body.outcome)) {
        addToast({ type: 'success', title: said.text });
        onRecorded(answer.body.batch && answer.body.item ? { batch: answer.body.batch, item: answer.body.item } : null);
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
                // 换了包裹，先前查到的合同与名单就不是它的了。
                setOptions(null);
                setBlocked(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') lookUp();
              }}
            />
            <Button type="button" variant="outline" className="shrink-0" disabled={looking || pending} onClick={lookUp}>
              {looking ? '正在查…' : '查包裹'}
            </Button>
          </div>
        </Field>
        {options && contracts.length === 0 ? (
          <p>
            {names.account(options.customer) ?? options.customer}还没有登记哪份合同可以索赔什么，登进来也审不了。先到
            <a className="mx-0.5 text-[color:var(--ds-text-link-hover)] hover:underline" href="#/claim-prerequisites">
              索赔资格与授权
            </a>
            登记可索赔范围。
          </p>
        ) : null}
        {options && contracts.length > 0 ? (
          <>
            <p>
              客户：<span className="font-medium text-idpxyz-textBright">{names.account(options.customer) ?? options.customer}</span>
            </p>
            <Field label="客户合同" required>
              <select
                className={inputClass}
                value={form.contract}
                disabled={pending}
                onChange={(event) => {
                  const contract = event.target.value;
                  change({ contract, kind: only(contracts.find((scope) => scope.contract === contract)?.coveredKinds ?? []) });
                }}
              >
                <option value="">请选择</option>
                {contracts.map((scope) => (
                  <option key={scope.contract} value={scope.contract}>
                    {scope.contract}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="索赔类型" required hint="只列这份合同可以索赔的类型。">
              <select className={inputClass} value={form.kind} disabled={pending || form.contract === ''} onChange={(event) => change({ kind: event.target.value })}>
                <option value="">请选择</option>
                {kinds.map((kind) => (
                  <option key={kind} value={kind}>
                    {words.kind(kind)}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label="谁提的"
              required
              hint={
                options.applicantsRegistered
                  ? '只列这个客户的代提名单。换了人，先到「索赔资格与授权」更新名单。'
                  : '这个客户还没有登记代提名单，审核时要有人核实这个人有权代提。'
              }
            >
              {options.applicantsRegistered ? (
                <select className={inputClass} value={form.applicant} disabled={pending} onChange={(event) => change({ applicant: event.target.value })}>
                  <option value="">请选择</option>
                  {applicants.map((applicant) => (
                    <option key={applicant} value={applicant}>
                      {applicant}
                    </option>
                  ))}
                </select>
              ) : (
                <input className={inputClass} value={form.applicant} disabled={pending} onChange={(event) => change({ applicant: event.target.value })} />
              )}
            </Field>
            <Field label="客户什么时候提的" required hint="照邮件或来电记录上的时间填。索赔有没有超期按这个时间算，不按登记的时间算。">
              <InstantInput value={form.submittedAt} onChange={(submittedAt) => change({ submittedAt })} />
            </Field>
            <Field label="客户原件" required hint="能证明这个时间的那一份：邮件主题、工单号或存档编号。">
              <input className={inputClass} value={form.original} disabled={pending} onChange={(event) => change({ original: event.target.value })} />
            </Field>
          </>
        ) : null}
        {blocked ? (
          <p role="alert" className="type-caption leading-4 text-idpxyz-textBright">
            {blocked}
          </p>
        ) : null}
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
        <Button type="button" className={primaryActionClass} disabled={pending || contracts.length === 0} onClick={submit}>
          {pending ? '正在登记…' : '登记索赔'}
        </Button>
      </DialogFooter>
    </>
  );
}

export function ClaimEntryDialog({
  open,
  onOpenChange,
  onRecorded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRecorded: (claim: ClaimReference | null) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="max-h-[90vh] overflow-y-auto">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>登记索赔</DialogTitle>
            <DialogDescription className="mt-1">
              客户打电话或发邮件来索赔时，照原件替客户登记。登记后进入资格审核，与客户系统提交的索赔办法相同。
            </DialogDescription>
          </div>
        </DialogHeader>
        {open ? <ClaimEntryFields onClose={() => onOpenChange(false)} onRecorded={onRecorded} /> : null}
      </DialogContent>
    </Dialog>
  );
}
