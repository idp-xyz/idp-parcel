import { useEffect, useState } from 'react';
import { CheckCircle2, Copy, Mail, MailPlus, UserRoundPlus } from 'lucide-react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { postMasterData } from '../catalogue-api';
import { formatInstant } from '../moment';
import { registrationGroup } from '../party/unsaved-guard';
import { useSheetForm } from '../party/WorkspaceFrame';
import { selectClass } from '../party/PublicationFormFields';
import type { OperatorListResponseBody } from './api';
import { PermissionForm } from './adjust-grants-form';
import { grantBasis, type GrantDraft } from './grant-checklist';
import { GrantReasonFields } from './grant-reason-fields';
import { activationPage, invitationHash, memberBasicsProblem, memberGrants, memberProblem } from './members';
import { maxOperatorNameLength } from './operator-names';
import { emptySelection, grantTemplates, readFace } from './permission-model';

interface Pending { id: string; name: string; expiresAt: string }
interface Answer {
  outcome: string;
  signup?: boolean;
  pending?: Pending[];
  token?: string;
  activation?: string;
  expiresAt?: string;
}

async function request(payload: unknown): Promise<Answer> {
  const result = await postMasterData<Answer>('/operator-member-invitations', payload);
  return result.kind === 'outcome' ? result.body : { outcome: 'UNKNOWN' };
}

const panel = 'rounded-md border border-idpxyz-border bg-idpxyz-bg p-5';
const heading = 'type-section font-semibold text-idpxyz-textBright';
const grid = 'grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-3';
const field = 'flex min-w-0 flex-col gap-1 text-idpxyz-textMuted';

function Receipt({ result, name, email, onBack }: { result: Answer; name: string; email: string; onBack: () => void }) {
  const [notice, show] = useState('');
  const link = result.token && window.location.origin + window.location.pathname + invitationHash(result.token, result.activation);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link!);
      show('已复制邀请链接');
    } catch {
      show('请选中上方链接手动复制。');
    }
  };
  const message = `${name}，请${result.activation ? '为 ' + email + ' 激活账号，再使用设置的用户名' : '用 ' + email} 登录后确认加入公司。邀请链接仅供本人使用。\n${link}`;
  return (
    <section className={`${panel} mx-auto mt-5 w-full max-w-2xl space-y-4 break-words type-body`}>
      <h2 className={`flex items-center gap-2 ${heading}`}><CheckCircle2 className="h-5 w-5" aria-hidden />
        {link ? '邀请链接已生成' : '成员已添加'}
      </h2>
      <p>{name} · {email}</p>
      {link ? <>
        <p>尚未发送。请将链接交给本人，接受邀请后权限才会生效。</p>
        <Input aria-label="邀请链接" readOnly value={link} onFocus={(e) => e.target.select()} />
        <p className="type-caption text-idpxyz-textMuted">链接仅本次显示，有效至 {formatInstant(result.expiresAt!)}。如需重发，可撤销后重新邀请。</p>
        <div className="flex flex-wrap gap-3">
          <Button className={primaryActionClass} onClick={copy}><Copy className="mr-2 h-4 w-4" aria-hidden />复制邀请链接</Button>
          <a className="inline-flex items-center" href={`mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent('邀请你加入公司')}&body=${encodeURIComponent(message)}`}>
            <Mail className="mr-2 h-4 w-4" aria-hidden />打开邮件草稿
          </a>
        </div>
        <p role="status">{notice}</p>
      </> : <p>已为该账号保存所选权限，可在成员详情中查看。</p>}
      <Button variant="outline" onClick={onBack}>完成</Button>
    </section>
  );
}

function Invitations({ list, reload }: { list: Pending[]; reload: () => void }) {
  const [confirming, confirm] = useState('');
  const [busy, wait] = useState(false);
  const [notice, show] = useState('');
  async function cancel(id: string) {
    wait(true);
    const res = await request({ action: 'CANCEL', id });
    wait(false);
    confirm('');
    show(res.outcome === 'CANCELLED' ? '邀请已撤销。' : res.outcome === 'CANCELLED_LOCALLY'
      ? '已阻止加入公司。请联系登录系统管理员核对开户邀请是否已撤销。' : memberProblem(res.outcome));
    reload();
  }
  return <>
    {notice && <p role="status">{notice}</p>}
    {!!list.length && <section className={panel}>
      <h2 className={heading}>待接受的邀请（{list.length}）</h2>
      {list.map((row) => <div key={row.id} className="mt-3 flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 break-all">{row.name}</span>
        <span className="text-idpxyz-textMuted">{formatInstant(row.expiresAt)} 到期</span>
        {confirming === row.id && <Button size="sm" variant="ghost" disabled={busy} onClick={() => confirm('')}>取消</Button>}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => confirming === row.id ? cancel(row.id) : confirm(row.id)}>
          {confirming === row.id ? '确认撤销' : '撤销邀请'}
        </Button>
      </div>)}
    </section>}
  </>;
}

const newcomer = { reason: '新员工入职', note: '' };

export function MemberForm({ vocabulary, onRecorded, onBack, onDirty }: {
  vocabulary: OperatorListResponseBody | null; onRecorded: () => void; onBack: () => void; onDirty: (dirty: boolean, running?: boolean) => void;
}) {
  const [directory, setDirectory] = useState<Answer>();
  const [revision, refresh] = useState(0);
  const [mode, choose] = useState<'INVITE' | 'EXISTING'>('INVITE');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('');
  const [reason, setReason] = useState(newcomer);
  const [step, setStep] = useState<'basics' | 'permissions'>('basics');
  const [busy, wait] = useState(false);
  const [error, warn] = useState('');
  const [result, finish] = useState<Answer>();
  // 权限那一步要先填好姓名和邮箱才到得了，看这几格就够。
  useSheetForm(registrationGroup('operator-member'), {
    unsaved: !result && !!(busy || name.trim() || email.trim() || role || reason.note.trim() || reason.reason !== newcomer.reason), running: false, onDirty,
  });
  useEffect(() => {
    let active = true;
    request({ action: 'LIST' }).then((res) => { if (active) setDirectory(res); });
    return () => { active = false; };
  }, [revision]);
  if (result) return <Receipt result={result} name={name.trim()} email={email.trim()} onBack={onBack} />;
  const direct = !!directory?.signup && mode === 'EXISTING';
  const activate = !!directory?.signup && mode === 'INVITE';
  const hint = direct ? '按邮箱核对本公司的登录账号，确认后保存成员和权限。'
    : activate ? '生成邀请链接，成员自行设置密码，登录并确认加入后获得权限。'
    : mode === 'INVITE' ? '本环境不支持自助开户。请先由登录系统管理员开通账号，再将邀请链接交给本人。'
    : '生成邀请链接，对方使用该邮箱登录并确认加入后获得权限。';
  const basis = grantBasis(reason);
  const problem = !vocabulary ? '暂时无法读取可授权限，请返回列表刷新。'
    : !directory ? '正在读取邀请信息…' : directory.outcome !== 'LISTED' ? '邀请信息读取失败，请重试。'
    : activate && !activationPage(import.meta.env.VITE_GATEKEEPER_PUBLIC_URL) ? '尚未配置账号激活地址，请联系管理员。'
    : memberBasicsProblem(name, email, basis);
  const roles = [
    { id: 'read', label: '只读查看', selection: { ...emptySelection(), faces: [readFace] } },
    ...grantTemplates(vocabulary?.decisionKinds ?? []),
  ];
  const submit = async (grants: GrantDraft[]) => {
    wait(true);
    warn('');
    const res = await request({ action: directory?.signup ? mode : 'LINK', name: name.trim(), email: email.trim(), basis, grants: memberGrants(grants) });
    wait(false);
    if (res.outcome === 'ADDED' || (res.outcome === 'PENDING' && res.token)) {
      if (res.outcome === 'ADDED') onRecorded();
      finish(res);
    } else {
      warn(memberProblem(res.outcome));
      refresh((n) => n + 1);
    }
  };
  const editing = step === 'permissions';
  return <>
    <div className={editing ? 'hidden' : 'mx-auto flex w-full max-w-3xl flex-col gap-4 p-5 type-body'}>
      <form className={`${panel} space-y-5`} onSubmit={(e) => { e.preventDefault(); if (!problem) setStep('permissions'); }}>
        <div className="space-y-3">
          <h2 className={heading}>成员资料</h2>
          <div className={grid}>
            {(['INVITE', 'EXISTING'] as const).map((value) => {
              const Icon = value === 'INVITE' ? MailPlus : UserRoundPlus;
              return <button type="button" key={value} aria-pressed={mode === value} onClick={() => choose(value)}
                className="flex items-center gap-2 rounded-md border border-idpxyz-border p-3 text-left hover:border-idpxyz-accent aria-pressed:border-idpxyz-accent aria-pressed:bg-[color:var(--ds-status-info-bg-subtle)]">
                <Icon className="h-4 w-4" aria-hidden />{value === 'INVITE' ? '邀请新成员' : '添加已有账号'}
                {mode === value && <CheckCircle2 className="ml-auto h-4 w-4" aria-hidden />}
              </button>;
            })}
          </div>
          <p className="leading-5 text-idpxyz-textMuted">{directory && hint}</p>
        </div>
        <div className={grid}>
          <label className={field}>姓名
            <Input autoComplete="off" required maxLength={maxOperatorNameLength} placeholder="成员姓名" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className={field}>登录邮箱
            <Input type="email" autoComplete="off" required maxLength={254} placeholder="成员用于登录的邮箱" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
        </div>
        <label className={field}>岗位模板
          <select className={`${selectClass} !h-7 !py-0`} value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="">自定义权限（下一步选择）</option>
            {roles.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </select>
          <span className="type-caption">模板仅预选权限，下一步可以逐项调整。</span>
        </label>
        <GrantReasonFields value={reason} onChange={setReason} disabled={false} />
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-idpxyz-border pt-4">
          <span role="status" className="mr-auto text-idpxyz-textMuted">{problem}</span>
          {directory && directory.outcome !== 'LISTED' && <Button type="button" variant="outline" onClick={() => refresh((n) => n + 1)}>重试</Button>}
          <Button type="submit" className={primaryActionClass} disabled={!!problem}>下一步，配置权限</Button>
        </div>
      </form>
      <Invitations list={directory?.pending ?? []} reload={() => refresh((n) => n + 1)} />
    </div>
    {vocabulary && <div className={editing ? 'mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col border-x border-idpxyz-border' : 'hidden'}>
      <PermissionForm key={role} operator={{ name: name.trim(), subject: '', issuer: vocabulary.issuer, grants: [], basis, recordedAt: '' }}
        vocabulary={vocabulary} onDirty={() => undefined} onClose={() => { setStep('basics'); warn(''); }}
        member={{ selection: roles.find((r) => r.id === role)?.selection ?? emptySelection(), reason, pending: !direct, hint,
          summary: <p className="break-all leading-5">{name.trim()} · {email.trim()} · {basis}</p>,
          busy, problem: error, submit }} />
    </div>}
  </>;
}
