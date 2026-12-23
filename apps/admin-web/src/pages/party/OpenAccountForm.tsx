import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Check, CircleAlert, LoaderCircle } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import type { RegistrationResponseBody } from '../../components/registration';
import type { ApiResult } from '../catalogue-api';
import { assignMasterCode, readMasterRules } from '../document-numbering/master-api';
import { masterIssue, type MasterRule } from '../document-numbering/master-codes';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { listCustomerAccounts, registerCommercial } from './api';
import { customerAccountPayloadOf, emptyCustomerAccountDraft } from './customer-account-form';
import { openAccountsOf, unitOf, type Book, type Unit } from './party-network';
import { inputClass, Logo, outline } from './party-workspace-parts';
import { registrationGroup, useUnsavedGuard } from './unsaved-guard';

type Result = { state: 'waiting' | 'sending' } | { state: 'done'; code: string } | { state: 'failed'; why: string };
const why = (answer: ApiResult<RegistrationResponseBody>, own: boolean): string => {
  if (answer.kind === 'outcome') return (answer.body as { cause?: string }).cause ?? (answer.body.outcome === 'CONTENT_CONFLICT' ? (own ? '这个编码已经用过，换一个' : '编号已经用过，请再试一次') : answer.body.outcome);
  return { transport: '没连上，请再试一次', noAnswer: '没有答复，请再试一次', loginRequired: '登录过期了，请重新登录', notGranted: '你没有登记权限' }[answer.kind as 'transport'] ?? '没有登成';
};
/** 这个编号登在哪家名下。没读到、没人用是 undefined。 */
const holderOf = async (accountId: string) => {
  const answer = await listCustomerAccounts({ q: accountId, pageSize: 200 });
  return answer.kind === 'outcome' ? answer.body.accounts.find((a) => a.accountId === accountId)?.customerPartyId : undefined;
};
/**
 * 给一家或几家开客户账户：接口一次只收一家，这里逐家送。有一家没成不影响别家，写明原因，改了再送没成的那几家。已经有账户的
 * 那家也能再开一个。更正已有的账户在「客户与合同」里办（AccountFixForm）。
 */
export function OpenAccountForm({
  book,
  units: asked,
  refresh,
  onDirty,
  onClose,
  onSaved,
  onMade,
}: {
  book: Book;
  units: readonly Unit[];
  /** 有几家没开成时重读账户册：没等到答复、其实已经开成的那几家要认得出来。 */
  refresh: () => void;
  onDirty: (dirty: boolean) => void;
  onClose: () => void;
  /** 报出开成了的那几家单位，和各自的账户编号。 */
  onSaved: (done: readonly string[], accounts: readonly string[]) => void;
  /** 几家里开成了一部分：报出已经开成的那几家，关掉时外面还要认得它们。 */
  onMade?: (done: readonly string[], accounts: readonly string[]) => void;
}) {
  // 单位在打开时定下来：开成一家列表就重读，名单不能跟着变短。
  const [units] = useState(asked);
  // 打开时就有的账户。之后册上多出来的，才是这一次开成的。
  const [before] = useState(() => new Set(units.flatMap((u) => openAccountsOf(book, u.id).map((a) => a.accountId))));
  const madeFor = (id: string) => openAccountsOf(book, id).find((a) => !before.has(a.accountId))?.accountId;
  const zone = currentDisplayTimeZone();
  const [opened] = useState(() => wallTimeOf(new Date(), zone));
  const [basis, setBasis] = useState('');
  /** 只给一家开时可以用自己的编码；几家一起开都自动编号。 */
  const [code, setCode] = useState('');
  const [start, setStart] = useState(opened);
  const [tried, setTried] = useState(false);
  // 一家一个取号键：没连上再试时拿回同一个编号，不会给同一家开出两个账户。编号被别家用掉了才换键（见 send）。
  const [keys] = useState(() => new Map(units.map((u) => [u.id, crypto.randomUUID()])));
  const [rule, setRule] = useState<MasterRule | null | undefined>(undefined);
  const [results, setResults] = useState<Record<string, Result>>({});
  const live = useRef(true);
  const readRule = () =>
    readMasterRules().then((answer) => {
      if (live.current) setRule((answer.kind === 'outcome' && answer.body.rules.find((r) => r.kind === 'CUSTOMER_ACCOUNT')) || null);
    });
  useEffect(() => {
    live.current = true;
    void readRule();
    return () => {
      live.current = false;
    };
  }, []);
  const sending = Object.values(results).some((r) => r.state === 'sending' || r.state === 'waiting');
  const done = units.filter((u) => results[u.id]?.state === 'done').map((u) => u.id);
  const left = units.filter((u) => results[u.id]?.state !== 'done');
  const single = units.length === 1;
  const own = single ? code.trim() : '';
  // 自己填的编码已经有人用了。没等到答复、其实已经开成的那一个就是它自己的，不算撞上。
  const clash = own ? book.records.accounts?.find((a) => a.accountId === own && (before.has(own) || a.customerPartyId !== units[0].id || a.status === 'DEACTIVATED')) : undefined;
  const unsaved = !!(basis.trim() || own || start !== opened) && !done.length;
  useUnsavedGuard(registrationGroup('customer-account'), unsaved || sending);
  const report = useRef(onDirty);
  report.current = onDirty;
  useEffect(() => report.current(unsaved || sending), [unsaved, sending]);
  useEffect(() => () => report.current(false), []);
  /** 预告各家会拿到的编号；真正的号在送出时取，中途别人取走一个就往后顺。 */
  const coming = useMemo(() => {
    if (!rule) return [];
    const first = Number(rule.next.slice(rule.prefix.length + 1));
    return units.map((_, i) => rule.prefix + '-' + String(first + i).padStart(rule.width, '0'));
  }, [rule, units]);
  const send = async () => {
    setTried(true);
    if (!basis.trim() || !start || !rule || sending || clash) return;
    const put = (id: string, result: Result) => setResults((before) => ({ ...before, [id]: result }));
    for (const u of left) put(u.id, { state: 'waiting' });
    const made = [...done];
    const accounts = done.flatMap((id) => {
      const r = results[id];
      return r?.state === 'done' ? r.code : [];
    });
    for (const u of left) {
      put(u.id, { state: 'sending' });
      // 上一次没等到答复、其实已经开成的，或同事刚替它开好的：册上读得到就不再开第二个。
      const held = madeFor(u.id);
      if (held) {
        made.push(u.id);
        accounts.push(held);
        put(u.id, { state: 'done', code: held });
        continue;
      }
      const taken = own ? null : await assignMasterCode(rule, keys.get(u.id)!);
      const accountId = own || (taken?.kind === 'outcome' ? taken.body.code : undefined);
      if (!accountId) {
        // 表单开着的时候编码规则改过：读回新规则，再试就按它取号。
        const stale = taken?.kind === 'outcome' && taken.body.outcome === 'STALE_RULE';
        if (stale) await readRule();
        put(u.id, { state: 'failed', why: stale ? '编码规则刚改过，请再试一次' : (taken?.kind === 'outcome' && masterIssue(taken.body)) || '没取到账户编号，请再试一次' });
        continue;
      }
      const answer = await registerCommercial('customer-account', customerAccountPayloadOf({ ...emptyCustomerAccountDraft(), accountId, customerPartyId: u.id, revision: '1', basis: basis.trim(), effectiveFrom: start }, zone));
      const outcome = answer.kind === 'outcome' ? answer.body.outcome : '';
      // 编号上登着别的内容，先看是谁的：上一次没等到答复、其实已经开成的，改了来源单据再送撞上的就是它自己。
      const holder = outcome === 'CONTENT_CONFLICT' ? await holderOf(accountId) : undefined;
      if (['REGISTERED', 'ALREADY_REGISTERED'].includes(outcome) || (holder === u.id && !before.has(accountId))) {
        made.push(u.id);
        accounts.push(accountId);
        put(u.id, { state: 'done', code: accountId });
        continue;
      }
      // 被别家用掉了：同一个取号键再取还是这个编号，换一个键，下一次拿到的才是新的。
      if (holder) keys.set(u.id, crypto.randomUUID());
      put(u.id, { state: 'failed', why: why(answer, !!own) });
    }
    if (made.length === units.length) return onSaved(made, accounts);
    onMade?.(made, accounts);
    refresh();
  };
  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className="rounded-lg border border-idpxyz-border">
        {units.map((u, i) => {
          const result = results[u.id];
          const held = madeFor(u.id);
          return (
            <div key={u.id} className="sw-list-item !px-3" data-result={result?.state}>
              <Logo of={u} />
              <span className="min-w-0 flex-1">
                <span className="block truncate type-value text-idpxyz-textBright">{u.name}</span>
                <span className={'block type-caption ' + (result?.state === 'failed' ? 'text-idpxyz-danger' : 'truncate text-idpxyz-breadcrumb')}>{result?.state === 'failed' ? '没开成：' + result.why : u.id}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5 type-body text-idpxyz-text">
                {result?.state === 'done' ? (
                  <>
                    <Check aria-hidden className="h-3.5 w-3.5 text-[color:var(--ds-status-success-fg)]" />
                    <span className="font-mono">{result.code}</span>
                  </>
                ) : result?.state === 'sending' ? (
                  <LoaderCircle aria-label="正在开" className="h-3.5 w-3.5 animate-spin text-idpxyz-breadcrumb" />
                ) : result?.state === 'failed' ? (
                  <CircleAlert aria-hidden className="h-3.5 w-3.5 text-idpxyz-danger" />
                ) : (
                  <span className="font-mono text-idpxyz-breadcrumb" title={held ? '' : '保存时自动编号'}>
                    {held ?? (own || coming[i] || '')}
                  </span>
                )}
              </span>
            </div>
          );
        })}
      </div>
      {rule === null ? (
        <p role="alert" className="type-body text-idpxyz-danger">
          没读到客户账户的编码规则，暂时开不了。关掉再打开试试。
        </p>
      ) : null}
      <label className="block">
        <span className="mb-1 block type-body text-idpxyz-text">
          来源单据<span className="ml-0.5 text-idpxyz-danger">*</span>
        </span>
        <input autoFocus aria-label="来源单据" className={inputClass} placeholder="开户申请、合同编号或审批单号" value={basis} readOnly={sending} onChange={(e) => setBasis(e.target.value)} />
        {tried && !basis.trim() ? <span className="mt-1 block type-body text-idpxyz-danger">写明凭什么开户</span> : null}
      </label>
      {single && rule?.allowManual ? (
        <label className="block">
          <span className="mb-1 block type-body text-idpxyz-text">账户编码</span>
          <input aria-label="账户编码" className={inputClass + ' font-mono'} placeholder={`留空自动编号，${coming[0]}`} value={code} readOnly={sending} onChange={(e) => setCode(e.target.value)} />
          <span className={'mt-1 block type-body ' + (clash ? 'text-idpxyz-danger' : 'text-idpxyz-breadcrumb')}>{clash ? `这个编码已经登记在 ${unitOf(book, clash.customerPartyId)?.short ?? clash.customerPartyId} 名下，换一个` : '沿用客户原来的账号时才填，登记后不能改'}</span>
        </label>
      ) : null}
      <label className="block">
        <span className="mb-1 block type-body text-idpxyz-text">
          生效时间<span className="ml-0.5 text-idpxyz-danger">*</span>
        </span>
        <input type="datetime-local" step={1} aria-label="生效时间" className={inputClass + ' font-mono'} value={start} readOnly={sending} onChange={(e) => setStart(e.target.value)} />
        {tried && !start ? <span className="mt-1 block type-body text-idpxyz-danger">写明从什么时候起可以下单</span> : null}
        <span className="mt-1 block type-body text-idpxyz-breadcrumb">从这一刻起{single ? '这个' : '这些'}账户可以下单。时区 {zone}</span>
      </label>
      <div className="sticky bottom-0 z-[1] flex items-center justify-end gap-2 border-t border-idpxyz-border bg-idpxyz-bg py-3">
        {done.length && left.length && !sending ? (
          <span role="status" className="min-w-0 flex-1 type-body text-idpxyz-text">
            开好 {done.length} 家，还有 {left.length} 家没成
          </span>
        ) : null}
        <Button type="button" variant="outline" className={outline} disabled={sending} onClick={onClose}>
          {done.length ? '先这样' : '取消'}
        </Button>
        <Button type="submit" variant="default" className={primaryActionClass + ' type-body'} disabled={sending || !rule}>
          {sending ? '正在开…' : done.length ? `再试这 ${left.length} 家` : single ? '开账户' : `开 ${units.length} 个账户`}
        </Button>
      </div>
    </form>
  );
}
