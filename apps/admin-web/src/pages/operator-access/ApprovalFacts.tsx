import { StatusPill } from '../../components/StatusPill';
import { formatInstant } from '../moment';
import {
  baseFace,
  describe,
  eligibility,
  policy,
  read,
  roster,
  status,
  verbs,
  type Kind,
  type Snapshot,
  type Version,
} from './approval-model';
import { faceLabel } from './presentation';
import { operatorSubjectOf } from './operator-names';

export type NameOf = (actor: string) => string | undefined;
export function person(data: Snapshot, nameOf: NameOf, actor?: string) {
  if (!actor) return '未记录';
  return nameOf(actor) ?? (data.access.find((g) => g.actor === actor && g.name)?.name || operatorSubjectOf(actor));
}

export function People({
  data,
  kind,
  at,
  distinct,
  requireRead,
  existing,
  nameOf,
  onPermissions,
  scheduled = false,
}: {
  data: Snapshot;
  kind: Kind;
  at: number;
  distinct?: boolean;
  requireRead: boolean;
  existing?: Version;
  nameOf: NameOf;
  onPermissions?: () => void;
  scheduled?: boolean;
}) {
  const { makers, approvers, blocked, issue, withoutRead } = eligibility(
    roster(data.access, at),
    kind,
    distinct,
    requireRead,
    existing,
  );
  const names = (ids: string[]) => ids.map((actor) => person(data, nameOf, actor)).join('、') || '暂无';
  const required = faceLabel(baseFace(kind, existing)) + (requireRead ? '和数据查看' : '');
  return (
    <section className="space-y-1 rounded border border-idpxyz-border bg-idpxyz-bg p-3">
      <div className="flex flex-wrap items-center gap-2">
        <strong>{scheduled ? '预计生效时' : '当前人员'}</strong>
        <span>
          录入 {makers.length} 人 · 审批候选 {approvers.length} 人
        </span>
        {issue ? (
          <StatusPill label={issue} tone="warn" />
        ) : withoutRead.length ? (
          <StatusPill label="查看权限不全" tone="warn" />
        ) : (
          distinct !== undefined && <StatusPill label="人员齐备" tone="good" />
        )}
        {onPermissions && (
          <button type="button" className="ml-auto text-idpxyz-accent underline" onClick={onPermissions}>
            配置权限
          </button>
        )}
      </div>
      <div className="break-words text-idpxyz-textMuted">
        {!makers.length && '请为录入人授予「业务配置管理」。'}
        {!approvers.length && (
          <>
            请为{distinct ? '另一位' : ''}审批人授予「{required}」。{!requireRead && '使用管理台还需「数据查看」。'}
          </>
        )}
        {!!approvers.length && !!blocked.length && (
          <>
            由{names(blocked)}录入的单据没有其他人能批，请另授一人「{required}」。
          </>
        )}
        {!!withoutRead.length && <>有 {withoutRead.length} 名候选人缺少「数据查看」，无法在管理台查阅业务单据。</>}
        {issue && '可以先保存规则，保存不会自动授权。'}
      </div>
      {!!(makers.length || approvers.length) && (
        <details>
          <summary className="cursor-pointer text-idpxyz-textMuted">查看人员及可选审批人</summary>
          <div className="mt-2 max-h-36 space-y-1 overflow-auto break-all">
            <p>审批候选人　{names(approvers)}</p>
            {makers.map((actor) => (
              <p key={actor}>
                {person(data, nameOf, actor)} 录入 →{' '}
                {distinct === undefined ? '请选择审批方式' : names(approvers.filter((a) => !distinct || actor !== a))}
              </p>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

export function History({ data, kind, now, nameOf }: { data: Snapshot; kind: Kind; now: number; nameOf: NameOf }) {
  const rows = data.rules[kind];
  const { current, pending } = status(rows, now);
  return (
    <details className="rounded border border-idpxyz-border bg-idpxyz-bg p-3">
      <summary className="cursor-pointer font-medium">
        {policy[kind].title} · 变更记录（{rows.length}）
      </summary>
      {!rows.length && <p className="pt-2 text-idpxyz-textMuted">还没有登记记录。</p>}
      {[...rows].reverse().map((v) => {
        const label =
          v === current
            ? '生效中'
            : v.state === 'PENDING'
              ? '待复核'
              : v === pending
                ? '待生效'
                : v.state === 'REJECTED'
                  ? '已驳回'
                  : v.state === 'CANCELLED'
                    ? '已撤回'
                    : '已被替代';
        return (
          <article className="mt-3 space-y-1 break-words border-t border-idpxyz-border pt-3" key={v.version}>
            <strong>
              第 {v.version} 版 · {label}
            </strong>
            <p>{describe(kind, v)}</p>
            <p className="text-idpxyz-textMuted">
              {v.state === 'APPROVED' ? '生效时间' : '原定时间'}　{formatInstant(v.effectiveAt)}
            </p>
            {v.events.length ? (
              v.events.map((e) => (
                <p key={e.requestId}>
                  {formatInstant(e.at)}　{person(data, nameOf, e.actor)} · {verbs[e.action]}　{e.reason}
                </p>
              ))
            ) : (
              <p>
                {formatInstant(v.registeredAt)}　{person(data, nameOf, v.registeredBy)} · 历史登记　原因未记录
              </p>
            )}
            <details className="break-all text-idpxyz-textMuted">
              <summary className="cursor-pointer">技术详情</summary>
              <p>
                {baseFace(kind, v)}
                {v.required && v.required === read ? ' + ' + read : ''}
              </p>
              <p>登记人标识　{v.registeredBy || '未记录'}</p>
              {v.events.map((e) => (
                <p key={e.requestId}>
                  {e.actor} · 请求标识 {e.requestId}
                </p>
              ))}
            </details>
          </article>
        );
      })}
    </details>
  );
}
