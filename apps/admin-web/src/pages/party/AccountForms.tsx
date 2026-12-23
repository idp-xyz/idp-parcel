import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PencilLine, WalletCards } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { registerCommercial, type CustomerAccountRecord } from './api';
import { customerAccountPayloadOf } from './customer-account-form';
import type { CustomerCover, CustomerNode } from './customer-cover';
import { OpenAccountForm } from './OpenAccountForm';
import { inputClass, linkClass, Logo, outline, Sheet } from './party-workspace-parts';
import { registrationIssue } from './publication-run';
import { SearchableSelect } from './PublicationFormFields';
import { Footer, Hint, Slot } from './PublicationRun';
import { registrationGroup } from './unsaved-guard';
import { useSheetForm } from './WorkspaceFrame';

/** 开得了账户的客户：单位在册、没停用、到了生效时间。还没有账户的排前面。 */
const openable = (cover: CustomerCover): CustomerNode[] => cover.customers.filter((c) => c.unit && c.unit.status === 'EFFECTIVE').sort((a, b) => Number(b.step === 'account') - Number(a.step === 'account'));

/** 开客户账户：没说给谁开的先挑客户，可以一次挑几家。 */
export function OpenAccountSheet({
  cover,
  partyIds,
  refresh,
  onDirty,
  onClose,
  onSaved,
  onLeft,
}: {
  cover: CustomerCover;
  /** 空着：先挑客户。 */
  partyIds: readonly string[];
  refresh: () => void;
  onDirty: (dirty: boolean) => void;
  onClose: () => void;
  /** 开成了的那几个账户的编号。 */
  onSaved: (accounts: readonly string[]) => void;
  /** 有几家没开成时关掉：开成的那几个照样要看得见。 */
  onLeft: (accounts: readonly string[]) => void;
}) {
  const [choices] = useState(() => openable(cover));
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(choices.filter((c) => c.step === 'account').map((c) => c.id)));
  const [asked, setAsked] = useState(partyIds);
  const made = useRef<readonly string[]>([]);
  const units = asked.flatMap((id) => cover.book.byId.get(id) ?? []);
  const close = () => (made.current.length ? onLeft(made.current) : onClose());
  if (units.length)
    return (
      <Sheet icon={WalletCards} title="开客户账户" intro={units.length === 1 ? `${units[0].short} 下单、签合同、对账都用它` : `一次给 ${units.length} 家开好，来源单据和生效时间共用一份`} onClose={close}>
        <OpenAccountForm book={cover.book} {...{ units, refresh, onDirty }} onClose={close} onSaved={(_, accounts) => onSaved(accounts)} onMade={(_, accounts) => (made.current = accounts)} />
      </Sheet>
    );
  return (
    <Sheet icon={WalletCards} title="开客户账户" intro="先挑给哪几家开；已经有账户的也能再开一个" onClose={onClose}>
      {choices.length ? (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            setAsked(choices.filter((c) => picked.has(c.id)).map((c) => c.id));
          }}
        >
          <ul className="rounded-lg border border-idpxyz-border">
            {choices.map((c) => (
              <li key={c.id} className="sw-list-item !px-3">
                <label className="flex min-w-0 flex-1 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={picked.has(c.id)}
                    onChange={() =>
                      setPicked((before) => {
                        const after = new Set(before);
                        if (!after.delete(c.id)) after.add(c.id);
                        return after;
                      })
                    }
                  />
                  <Logo of={c.unit} />
                  <span className="min-w-0">
                    <span className="block truncate type-value text-idpxyz-textBright">{c.name}</span>
                    <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{c.step === 'account' ? '还没有账户' : '已有 ' + c.accounts.filter((a) => a.state !== 'stopped').map((a) => a.key).join('、')}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <Footer>
            <Button type="button" variant="outline" className={outline} onClick={onClose}>
              取消
            </Button>
            <Button type="submit" variant="default" className={primaryActionClass + ' type-body'} disabled={!picked.size}>
              {picked.size > 1 ? `接着给这 ${picked.size} 家填` : '接着填'}
            </Button>
          </Footer>
        </form>
      ) : (
        <p className="type-body text-idpxyz-text">
          还没有能开账户的客户。
          <a className={linkClass + ' ml-1'} href="#/business-parties">
            去往来单位登记
          </a>
        </p>
      )}
    </Sheet>
  );
}

/** 更正一个登记过的账户：编码不能换，历次记录都留着。 */
export function AccountFixForm({
  cover,
  account,
  onDirty,
  onClose,
  onDone,
  onRefresh,
}: {
  cover: CustomerCover;
  account: CustomerAccountRecord;
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  onDone: () => void;
  onRefresh: () => void;
}) {
  const zone = currentDisplayTimeZone();
  const [opened, setOpened] = useState(account);
  const from = (r: CustomerAccountRecord) => ({ customerPartyId: r.customerPartyId, basis: r.basis, effectiveFrom: wallTimeOf(new Date(r.effectiveFrom), zone) });
  const [draft, setDraft] = useState(() => from(account));
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [alarm, setAlarm] = useState('');
  const unsaved = JSON.stringify(draft) !== JSON.stringify(from(opened));
  const { form, live, point, finish } = useSheetForm(registrationGroup('customer-account'), { unsaved, running: busy, onDirty });
  const patch = (change: Partial<typeof draft>) => {
    setAlarm('');
    setDraft((now) => ({ ...now, ...change }));
  };
  const newer = account.revision > opened.revision;
  // 还没动过的，册上变了就跟着换。
  useEffect(() => {
    if (!newer || unsaved) return;
    setOpened(account);
    setDraft(from(account));
  }, [newer, unsaved]);
  const wrong = { party: tried && !draft.customerPartyId.trim() ? '选它归哪家客户' : undefined, basis: tried && !draft.basis.trim() ? '写明凭什么更正' : undefined, start: tried && !draft.effectiveFrom ? '写明从什么时候起可以下单' : undefined };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setTried(true);
    if (!draft.customerPartyId.trim() || !draft.basis.trim() || !draft.effectiveFrom) return point();
    setBusy(true);
    const answer = await registerCommercial('customer-account', customerAccountPayloadOf({ accountId: account.accountId, revision: String(opened.revision + 1), ...draft, basis: draft.basis.trim() }, zone));
    if (!live.current) return;
    setBusy(false);
    const issue = registrationIssue(answer, '保存', '没有保存：同事刚更正过这个账户，照最新的重新改');
    if (!issue) {
      finish();
      return onDone();
    }
    onRefresh();
    setAlarm(issue);
  };
  const parties = cover.book.units.filter((u) => !u.ours && u.status !== 'DEACTIVATED').map((u) => ({ value: u.id, label: `${u.short} · ${u.id}` }));
  return (
    <Sheet icon={PencilLine} title="更正账户" intro={`${account.accountId} · 编码不能换，历次记录都留着`} onClose={onClose}>
      <form ref={form} className="space-y-5" noValidate onSubmit={(e) => void submit(e)}>
        <fieldset disabled={busy} className="m-0 min-w-0 space-y-5 border-0 p-0">
          {newer && unsaved ? (
            <p role="status" className="type-body text-[color:var(--ds-status-warning-fg)]">
              同事刚更正过这个账户。
              <button
                type="button"
                className={linkClass + ' ml-1'}
                onClick={() => {
                  setOpened(account);
                  setDraft(from(account));
                  setAlarm('');
                }}
              >
                换成最新的内容
              </button>
            </p>
          ) : null}
          <div data-wrong={wrong.party ? '' : undefined}>
            <Slot label="归哪家客户" must issue={wrong.party} as="div">
              <SearchableSelect ariaLabel="归哪家客户" options={parties} value={draft.customerPartyId} disabled={busy} unknownNote="往来单位里没有这个编号" onChange={(customerPartyId) => patch({ customerPartyId })} />
              {draft.customerPartyId !== opened.customerPartyId ? <Hint>换了客户，这个账户名下的合同和接单依据都跟着算到新客户头上。</Hint> : null}
            </Slot>
          </div>
          <Slot label="来源单据" must issue={wrong.basis}>
            <input className={inputClass} value={draft.basis} data-wrong={wrong.basis ? '' : undefined} placeholder="开户申请、合同编号或审批单号" onChange={(e) => patch({ basis: e.target.value })} />
          </Slot>
          <Slot label="生效时间" must issue={wrong.start}>
            <input type="datetime-local" step={1} className={inputClass + ' font-mono'} value={draft.effectiveFrom} data-wrong={wrong.start ? '' : undefined} onChange={(e) => patch({ effectiveFrom: e.target.value })} />
            <Hint>从这一刻起这个账户可以下单。时区 {zone}</Hint>
          </Slot>
        </fieldset>
        <Footer>
          {alarm ? (
            <span role="alert" className="min-w-0 flex-1 type-body text-idpxyz-danger">
              {alarm}
            </span>
          ) : null}
          <Button type="button" variant="outline" className={outline} onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="default" className={primaryActionClass + ' type-body'} disabled={busy || !unsaved}>
            {busy ? '正在保存…' : '保存'}
          </Button>
        </Footer>
      </form>
    </Sheet>
  );
}
