import { useEffect, useState } from 'react';
import { listCustomerAccounts, type CustomerAccountRecord } from '../party/api';
import { mayActForCustomer } from '../operator-grants';
import { useHeldGrants } from '../use-operator-grants';
import { Field, inputClass, Section } from './controls';
import { originalHint, type OnBehalfEnvelope } from './on-behalf';

// 代录建单的那两格（dox/decisions.md「运单代录」）：替哪个客户录、凭的是客户哪一份指令。新建运单与新建平台货件共用。
//
// 客户从客户账户册里选，不让人手敲账户编码：敲错一个字，这票运单就挂到一个不存在的账户名下。册读不到时退回手填——
// 读不到不等于册上没有，不能因此把建单整个堵住。

type Accounts = { kind: 'loading' } | { kind: 'listed'; accounts: CustomerAccountRecord[] } | { kind: 'unreadable' };

// 客户账户读口分页，一页一页走到末页；已停用的账户不摆出来，替它录单必被拒。
async function loadAccounts(): Promise<Accounts> {
  const accounts: CustomerAccountRecord[] = [];
  let after: string | null = null;
  do {
    const answer = await listCustomerAccounts({}, after);
    if (answer.kind !== 'outcome') return { kind: 'unreadable' };
    accounts.push(...answer.body.accounts.filter((account) => account.status !== 'DEACTIVATED'));
    after = answer.body.page.next;
  } while (after !== null);
  return { kind: 'listed', accounts };
}

export function OnBehalfEnvelopeSection({
  envelope,
  errors,
  onChange,
}: {
  envelope: OnBehalfEnvelope;
  errors: Record<string, string>;
  onChange: (next: OnBehalfEnvelope) => void;
}) {
  const [accounts, setAccounts] = useState<Accounts>({ kind: 'loading' });
  useEffect(() => {
    let cancelled = false;
    void loadAccounts().then((loaded) => {
      if (!cancelled) setAccounts(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const setCustomer = (customerAccountId: string) => onChange({ ...envelope, customerAccountId });
  // 只列本人看得见的客户：看不见的选了也只会答不可见（服务端照旧判）。一个都看不见时下拉换成一句去哪补。
  const held = useHeldGrants();
  const listed = accounts.kind === 'listed' ? accounts.accounts.filter((account) => mayActForCustomer(held, account.accountId)) : [];
  const noneVisible = accounts.kind === 'listed' && accounts.accounts.length > 0 && listed.length === 0;

  return (
    <Section title="替谁录、凭什么">
      <div className="grid grid-cols-2 gap-3">
        <Field
          label="客户"
          required
          error={errors.onBehalfCustomer}
          hint={
            accounts.kind === 'unreadable'
              ? '客户账户册这次没读到，先填客户账户编码。'
              : noneVisible
                ? '你的数据可见范围里没有客户，录不了单。请管理员在「操作者与授予」里给你授客户的可见范围。'
                : '这票运单记在哪个客户名下；只列你看得见的客户。'
          }
        >
          {accounts.kind === 'unreadable' ? (
            <input className={`${inputClass} font-mono`} value={envelope.customerAccountId} onChange={(event) => setCustomer(event.target.value)} />
          ) : (
            <select
              className={inputClass}
              value={envelope.customerAccountId}
              disabled={accounts.kind === 'loading'}
              onChange={(event) => setCustomer(event.target.value)}
            >
              <option value="">{accounts.kind === 'loading' ? '正在读客户账户…' : '请选择'}</option>
              {accounts.kind === 'listed'
                ? listed.map((account) => (
                    <option key={account.accountId} value={account.accountId}>
                      {account.customerPartyNameKnown && account.customerPartyName
                        ? `${account.customerPartyName}（${account.accountId}）`
                        : account.accountId}
                    </option>
                  ))
                : null}
            </select>
          )}
        </Field>
        <Field label="客户指令原件" required error={errors.onBehalfOriginal} hint={originalHint}>
          <input className={inputClass} value={envelope.original} onChange={(event) => onChange({ ...envelope, original: event.target.value })} />
        </Field>
      </div>
    </Section>
  );
}
