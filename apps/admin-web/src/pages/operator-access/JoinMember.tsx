import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { AuthGate } from '../../auth/AuthGate';
import { beginLogin, currentLocation, displayName, ensureSession } from '../../auth/oidc';
import { primaryActionClass } from '../../components/primary-action';
import { formatInstant } from '../moment';
import { postMasterData } from '../catalogue-api';
import { activationPage, invitationHash, memberProblem, parseInvitation } from './members';

function Page({ children }: { children: ReactNode }) {
  return <main className="flex min-h-screen items-center justify-center bg-idpxyz-sidebar p-4">
    <section className="w-full max-w-md space-y-4 rounded-lg border border-idpxyz-border bg-idpxyz-bg p-6 type-body text-idpxyz-text">
      <h1 className="type-title font-semibold text-idpxyz-textBright">加入公司</h1>
      {children}
    </section>
  </main>;
}

function restart(hash: string) {
  window.history.replaceState(null, '', window.location.pathname + hash);
  window.location.reload();
}

function Confirm({ token }: { token: string }) {
  const [user, setUser] = useState('');
  const [answer, setAnswer] = useState<{ outcome: string; name?: string; company?: string; expiresAt?: string }>({ outcome: 'BUSY' });
  const status = answer.outcome;
  useEffect(() => {
    let active = true;
    void ensureSession().then(async (session) => {
      if (!active) return;
      if (!session) { setAnswer({ outcome: 'UNKNOWN' }); return; }
      setUser(displayName(session));
      const response = await postMasterData<typeof answer>('/operator-member-acceptances', { token, preview: true });
      if (active) setAnswer(response.kind === 'outcome' ? response.body : { outcome: 'UNKNOWN' });
    }).catch(() => { if (active) setAnswer({ outcome: 'UNKNOWN' }); });
    return () => { active = false; };
  }, [token]);
  async function accept() {
    setAnswer({ outcome: 'BUSY' });
    const response = await postMasterData<typeof answer>('/operator-member-acceptances', { token });
    setAnswer(response.kind === 'outcome' ? response.body : { outcome: 'UNKNOWN' });
  }
  if (status === 'ADDED' || status === 'ALREADY_REGISTERED') return <Page>
    <p role="status">{status === 'ADDED' ? '已加入公司，管理员配置的权限已保存。' : memberProblem(status)}</p>
    <Button className={primaryActionClass} onClick={() => restart('')}>进入工作台</Button>
  </Page>;
  return <Page>
    <p className="break-all">当前登录账号　{user}</p>
    {status === 'READY' ? <>
      <p className="break-all">你将以「{answer.name}」的身份加入「{answer.company}」。请核对公司和姓名，确认后将获得管理员配置的权限。</p>
      <p className="text-idpxyz-textMuted">邀请有效至 {formatInstant(answer.expiresAt!)}</p>
    </> : status === 'BUSY' ? <p role="status">正在核对邀请…</p>
      : <p role="alert" className="text-idpxyz-danger">
        {status === 'UNKNOWN' ? '暂时无法确认加入结果，请稍后重试或联系管理员。' : memberProblem(status)}
      </p>}
    <div className="flex flex-wrap gap-3">
      {status === 'READY' && <Button className={primaryActionClass} onClick={accept}>确认加入</Button>}
      <Button variant="outline" disabled={status === 'BUSY'} onClick={() => void beginLogin(currentLocation())}>切换账号</Button>
    </div>
  </Page>;
}

// 回调时登录门先恢复原地址，随后才能读取邀请。激活凭据不经过登录回调。
function SignedIn({ children }: { children: ReactNode }) {
  const invite = parseInvitation(window.location.hash);
  return invite ? <Confirm token={invite.token} /> : <>{children}</>;
}

export function MemberEntry({ children }: { children: ReactNode }) {
  useEffect(() => {
    const revisit = (event: HashChangeEvent) => {
      // 存视图时页面自己派的这个事件不带新旧地址，两格是空串，不能当网址去解。
      const join = (href: string) => /^[^#]*#\/join\//.test(href);
      if (join(event.oldURL) || join(event.newURL)) window.location.reload();
    };
    window.addEventListener('hashchange', revisit, true);
    return () => window.removeEventListener('hashchange', revisit, true);
  }, []);
  const invite = parseInvitation(window.location.hash);
  if (!invite && window.location.hash.startsWith('#/join/')) return <Page>邀请链接不完整，请联系管理员重新获取。</Page>;
  if (invite?.activation) {
    const page = activationPage(import.meta.env.VITE_GATEKEEPER_PUBLIC_URL);
    return <Page>
      <p>先在统一登录系统激活账号并设置密码，再回到本页登录，确认加入公司。</p>
      {page ? <a href={page + '?token=' + invite.activation} target="_blank" rel="noopener noreferrer"
        className="block text-idpxyz-accent underline">激活账号并设置密码</a> : <p role="alert">未配置激活地址，请联系管理员。</p>}
      <Button className={primaryActionClass} onClick={() => restart(invitationHash(invite.token))}>我已激活，继续登录</Button>
    </Page>;
  }
  return <AuthGate><SignedIn>{children}</SignedIn></AuthGate>;
}
