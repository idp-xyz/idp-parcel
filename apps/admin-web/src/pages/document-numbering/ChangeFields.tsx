import { useMarkUnsavedInput } from '../../templates/unsaved-input';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button, Dialog, DialogContent, DialogTitle } from '@idpxyz/ui-primitives';
import { X } from 'lucide-react';
import { primaryActionClass } from '../../components/primary-action';
import { formatInstant, zoneLabel, zoneOffsetMinutes, currentDisplayTimeZone } from '../moment';
import { supportedTimeZones, timeZoneOptionsOf, zoneWords, failureWords } from './rows';
import { nextBoundary, reasonText, reasons, effectiveTime } from './planning';
import { withdrawVersion, type DocumentNumberingReadBody } from './api';
import { regionOf } from './zone-regions';

export const field =
  'h-8 w-full min-w-0 rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 type-body text-idpxyz-textBright focus:outline-none focus:ring-1 focus:ring-idpxyz-accent';
export const link = 'inline-flex items-center gap-1 text-idpxyz-accent hover:underline';
export type Refresh = () => void;
export type Changed = (message: string) => void;

export function ChangeDialog({
  title,
  close,
  dirty = false,
  busy = false,
  children,
  footer,
  wide = false,
}: {
  title: string;
  close: () => void;
  dirty?: boolean;
  busy?: boolean;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const active = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const [discard, ask] = useState(false);
  useMarkUnsavedInput(dirty || busy);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const cancel = () => {
    if (!busy) dirty ? ask(true) : close();
  };
  return (
    <Dialog
      open={active}
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogContent
        size={wide ? 'xl' : 'lg'}
        className={
          'flex max-h-[92vh] flex-col gap-0 overflow-hidden p-0 type-body text-idpxyz-text ' +
          (wide
            ? 'left-auto right-0 top-0 h-[100dvh] max-h-[100dvh] w-[min(100vw,55rem)] max-w-[100vw] translate-x-0 translate-y-0 rounded-none'
            : 'w-[min(94vw,36rem)] max-w-[94vw]')
        }
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-idpxyz-border px-5 py-3">
          <DialogTitle className="type-title font-semibold">{title}</DialogTitle>
          <button aria-label="关闭" disabled={busy} onClick={cancel}>
            <X size={17} />
          </button>
        </header>
        <div className={'flex min-h-0 flex-col ' + (wide ? 'flex-1' : '')} inert={discard || busy}>
          {children}
        </div>
        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-idpxyz-border px-5 py-3">
          {discard ? (
            <>
              <span role="alert" className="mr-auto">
                有未保存的修改，确定放弃吗？
              </span>
              <Button size="sm" variant="outline" autoFocus onClick={() => ask(false)}>
                继续编辑
              </Button>
              <Button size="sm" variant="outline" onClick={close}>
                放弃修改
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="outline" disabled={busy} onClick={cancel}>
                {footer ? '取消' : '关闭窗口'}
              </Button>
              {footer}
            </>
          )}
        </footer>
      </DialogContent>
    </Dialog>
  );
}

export function ZonePicker({ zone, select, label = '编号时区' }: { zone: string; select: (zone: string) => void; label?: string }) {
  const [search, find] = useState('');
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const options = useMemo(() => {
    const now = new Date();
    return timeZoneOptionsOf(
      supportedTimeZones(local),
      (z) => zoneLabel(z, now),
      (z) => zoneOffsetMinutes(now, z),
    ).map((item) => {
      const city = new Intl.DateTimeFormat('zh-CN', { timeZone: item.zone, timeZoneName: 'longGeneric' })
        .formatToParts(now)
        .find((p) => p.type === 'timeZoneName')?.value;
      const extra: Record<string, string> = {
        'Asia/Shanghai': '上海 北京',
        'America/New_York': '纽约',
        'Europe/London': '伦敦',
        'Asia/Tokyo': '东京',
        'America/Toronto': '多伦多',
        'America/Vancouver': '温哥华',
        'America/Los_Angeles': '洛杉矶',
        'Asia/Singapore': '新加坡',
        'Asia/Hong_Kong': '香港',
      };
      return { ...item, search: [item.label, regionOf(item.zone), city, extra[item.zone]].join(' ').toLowerCase().replace(/_/g, ' ') };
    });
  }, [local]);
  const q = search
    .trim()
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/utc([+-])0?(\d+):00/, 'utc$1$2');
  const matches = options.filter((item) => item.search.includes(q));
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap justify-between gap-1">
        <span className="font-medium">{label}</span>
        <button
          type="button"
          className={link}
          onClick={() => {
            select(local);
            find('');
          }}
        >
          使用当前设备时区（{zoneWords(local)}）
        </button>
      </div>
      <input
        type="search"
        className={field}
        aria-label="搜索时区"
        placeholder="搜索城市、国家、UTC 偏移或时区标识"
        value={search}
        onChange={(e) => {
          find(e.target.value);
          select('');
        }}
      />
      <select className={field} aria-label={label} value={zone} onChange={(e) => select(e.target.value)}>
        <option value="">{!matches.length ? '没有匹配的时区' : q ? '请选择时区（' + matches.length + '）' : '请选择时区'}</option>
        {matches.map((opt) => (
          <option key={opt.zone} value={opt.zone}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function usePlan(body: DocumentNumberingReadBody, initial = false) {
  const [wall, setWall] = useState<string | null>(null);
  const [reason, setReason] = useState(initial ? '系统初始化' : '');
  const [note, setNote] = useState('');
  const zone = currentDisplayTimeZone();
  const { instant, error } = effectiveTime(wall, zone, body.at);
  const text = reasonText(reason, note);
  return {
    wall,
    setWall,
    reason,
    setReason,
    note,
    setNote,
    zone,
    instant,
    error,
    text,
    dirty: wall !== null || !!note || reason !== (initial ? '系统初始化' : ''),
    valid: !error && !!text && text.length <= 200 && !!body.revision,
    change: { revision: body.revision ?? '', reason: text, immediate: wall === null },
  };
}
export function PlanFields({
  plan,
  body,
  withdraw = false,
}: {
  plan: ReturnType<typeof usePlan>;
  body: DocumentNumberingReadBody;
  withdraw?: boolean;
}) {
  const { wall, setWall, zone, reason, setReason, note, setNote, instant, error, text } = plan;
  return (
    <div className="space-y-3">
      {!withdraw && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-4">
            <strong>生效方式</strong>
            <label>
              <input type="radio" name="timing" checked={wall === null} onChange={() => setWall(null)} /> 立即生效
            </label>
            <label>
              <input type="radio" name="timing" checked={wall !== null} onChange={() => setWall('')} /> 指定时间
            </label>
          </div>
          {wall === null ? (
            <p className="text-idpxyz-breadcrumb">以服务器确认变更的时间为准。</p>
          ) : (
            <>
              <input aria-label="生效时间" type="datetime-local" className={field} value={wall} onChange={(e) => setWall(e.target.value)} />
              <div className="flex flex-wrap gap-2">
                <span>按 {zone} 填写</span>
                <button className={link} onClick={() => setWall(nextBoundary(body.at, zone, 'day'))}>
                  明天零点
                </button>
                <button className={link} onClick={() => setWall(nextBoundary(body.at, zone, 'month'))}>
                  下月 1 日零点
                </button>
              </div>
              {error ? (
                <p role="alert" className="text-idpxyz-danger">
                  {error}
                </p>
              ) : (
                instant && (
                  <p>
                    生效时刻　{formatInstant(instant)} · {new Date(instant).toISOString().slice(0, 16).replace('T', ' ')} UTC
                  </p>
                )
              )}
            </>
          )}
        </div>
      )}
      <label className="block space-y-1">
        <strong>变更原因（必填）</strong>
        <select aria-label="变更原因" className={field} value={reason} onChange={(e) => setReason(e.target.value)}>
          <option value="">请选择原因</option>
          {reasons.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </label>
      <label className="block space-y-1">
        <span>补充说明{reason === '其他' ? '（必填）' : '（选填）'}</span>
        <input
          className={field}
          value={note}
          aria-label="补充说明"
          maxLength={200}
          onChange={(e) => setNote(e.target.value)}
          placeholder="例如关联工单号或变更依据"
        />
      </label>
      {text.length > 200 && (
        <p role="alert" className="text-idpxyz-danger">
          原因和说明合计不能超过 200 字。
        </p>
      )}
    </div>
  );
}

export function WithdrawDialog({
  body,
  code,
  at,
  label,
  close,
  changed,
}: {
  body: DocumentNumberingReadBody;
  code?: string;
  at: string;
  label: string;
  close: () => void;
  changed: Changed;
}) {
  const plan = usePlan(body);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const submit = async () => {
    setBusy(true);
    const result = await withdrawVersion(code, at, { revision: body.revision!, reason: plan.text, withdraw: true });
    setBusy(false);
    if (result.kind === 'outcome' && result.body.outcome === 'VERSION_WITHDRAWN') changed('已撤回待生效计划');
    else setProblem(result.kind !== 'outcome' ? failureWords(result, '撤回') : '请刷新核对撤回结果。');
  };
  return (
    <ChangeDialog
      title="撤回待生效计划"
      close={close}
      busy={busy}
      dirty={plan.dirty}
      footer={
        <Button size="sm" className={primaryActionClass} onClick={submit} disabled={busy || !plan.valid || !!problem}>
          确认撤回
        </Button>
      }
    >
      <div className="space-y-3 overflow-auto p-5">
        <p className="break-all">
          {label} · {formatInstant(at)} 生效
        </p>
        <p>撤回将保留历史记录，原生效时刻仍会被占用。已生效的版本不能撤回。</p>
        <PlanFields plan={plan} body={body} withdraw />
        {problem && <p role="alert">{problem}</p>}
      </div>
    </ChangeDialog>
  );
}
