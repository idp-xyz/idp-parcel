import type { GrantDraft } from './grant-checklist';

export function memberBasicsProblem(name: string, email: string, basis: string) {
  if (!name.trim()) return '请填写成员姓名。';
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email.trim())) return '请填写有效的登录邮箱。';
  if (!basis) return '请选择授权原因。';
  return null;
}

// 绑定的主体与授权编号均由服务端确定，浏览器只提交权限内容。
export function memberGrants(grants: GrantDraft[]) {
  return grants.map(({ issuer: _issuer, subject: _subject, ...grant }) => grant);
}

export function invitationHash(token: string, activation?: string) {
  return '#/join/' + token + (activation ? '.' + activation : '');
}

export function parseInvitation(hash: string) {
  const match = /^#\/join\/([A-Z2-7]{52})(?:\.([A-Za-z0-9_-]{43}))?$/.exec(hash);
  return match ? { token: match[1], activation: match[2] ?? '' } : null;
}

export function activationPage(base: string | undefined): string | null {
  if (!base) return null;
  try {
    const url = new URL(base);
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) return null;
    return new URL('invite', url).href;
  } catch {
    return null;
  }
}

export function memberProblem(outcome?: string): string {
  const messages: Record<string, string> = {
    CANCELLED_LOCALLY: '未保存本次邀请。请联系登录系统管理员核对是否还有待激活的账号。',
    USE_EXISTING: '这个邮箱已有登录账号。请返回成员资料，选择「添加已有账号」。',
    ACCOUNT_NOT_FOUND: '没有找到可用的账号。请核对登录邮箱，或返回成员资料邀请新成员。',
    ALREADY_PENDING: '这个邮箱已有待接受的邀请。如需重新生成链接，请先在成员资料页撤销原邀请。',
    SUBJECT_BOUND_TO_ANOTHER_TENANT: '该账号已绑定其他公司，无法加入。请核对登录账号或联系管理员。',
    ALREADY_REGISTERED: '该账号已经是公司成员。原有权限保持不变。',
    SIGNUP_UNAVAILABLE: '当前登录系统暂不支持自助开户，请联系账号管理员。',
    DIRECTORY_UNAVAILABLE: '暂时无法核对登录账号，请稍后重试。',
    UNAVAILABLE: '邀请已失效或已使用。如仍需加入，请联系管理员重新邀请。',
    ACCOUNT_MISMATCH: '当前登录邮箱与邀请不一致，请使用收到邀请的账号登录。',
    EMAIL_NOT_VERIFIED: '登录系统尚未确认你的邮箱，请先验证邮箱或联系管理员。',
  };
  return messages[outcome ?? ''] ?? '未能确认操作结果，请核对成员和待接受的邀请后重试。';
}
