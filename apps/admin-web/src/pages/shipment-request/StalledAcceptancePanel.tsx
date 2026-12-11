import { useEffect, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { Button, Textarea } from '@idpxyz/ui-primitives';
import { ReloginButton } from '../../auth/ReloginButton';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../catalogue-view';
import { shipmentDisplayNoOf } from './ref-no';
import {
  listStalledAcceptances,
  requestAcceptanceRerun,
  rerunOutcomeText,
  stalledAcceptanceCount,
  stalledCauseText,
  stalledWaitText,
  type StalledAcceptanceEntry,
  type StalledAcceptanceListResponseBody,
} from './stalled-acceptance';
import { commandNoteOf, type OperatorNote } from './words';

/** 读不到时的一句：这一栏读不到不等于没有，不能让人以为没有停住的运单。 */
function unreadableText(answer: ApiResult<StalledAcceptanceListResponseBody>): string {
  switch (answer.kind) {
    case 'unconfigured':
      return '「已提交但受理没有跑起来」这一栏的接入还没配置好，不是没有停住的运单。';
    case 'loginRequired':
    case 'notGranted':
      return '你的账号看不到「已提交但受理没有跑起来」这一栏。';
    default:
      return '「已提交但受理没有跑起来」这一栏这次没读到，稍后刷新再看。';
  }
}

function RerunNote({ note }: { note: OperatorNote | null }) {
  if (!note) return null;
  return (
    <div className={`type-body ${note.tone === 'outcome' ? 'text-idpxyz-text' : 'text-idpxyz-textMuted'}`}>
      {note.text}
      {note.tone === 'refused' && note.kind === 'loginRequired' ? <ReloginButton size="inline" /> : null}
      <TechnicalDetails rows={note.technical} />
    </div>
  );
}

function rerunTrail(entry: StalledAcceptanceEntry): string | null {
  if (!entry.rerunRequestedAt) return null;
  return `已请求重新受理（${entry.rerunRequestedBy ?? '—'}，${formatInstant(entry.rerunRequestedAt)}，理由：${entry.rerunReason ?? '—'}）`;
}

/**
 * 待受理复核页顶上的「已提交但受理没有跑起来」。这些运单提交后既没有受理结果，也没有记下在等谁，复核队列里看不到它们。
 *
 * 一票都没有时整栏不出现；读不到时说读不到，不当成没有。「重新受理」要填理由，答复照命令口的结局说一句；记下请求之后由系统下一拍重跑，
 * 所以这里只叫人稍后刷新，不在页面上等结果。
 */
export function StalledAcceptancePanel({ reloadKey }: { reloadKey: number }) {
  const [answer, setAnswer] = useState<ApiResult<StalledAcceptanceListResponseBody> | null>(null);
  const [nonce, setNonce] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<OperatorNote | null>(null);

  useEffect(() => {
    let cancelled = false;
    void listStalledAcceptances().then((loaded) => {
      if (!cancelled) setAnswer(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [reloadKey, nonce]);

  if (!answer) return null;
  if (answer.kind !== 'outcome') {
    return <p className="border-b border-idpxyz-border px-4 py-2 type-caption text-idpxyz-textMuted">{unreadableText(answer)}</p>;
  }
  const entries = answer.body.entries;
  if (entries.length === 0) return null;
  const now = new Date();

  const submit = (entry: StalledAcceptanceEntry) => {
    if (!reason.trim()) return;
    setPending(true);
    setNote(null);
    void requestAcceptanceRerun(entry, reason).then((result) => {
      setPending(false);
      setNote(commandNoteOf('重新受理', result, rerunOutcomeText, (body) => body.outcome));
      if (result.kind === 'outcome') {
        setPicked(null);
        setReason('');
        setNonce((value) => value + 1);
      }
    });
  };

  return (
    <section className="flex flex-col gap-2 border-b border-idpxyz-border px-4 py-3" aria-label="已提交但受理没有跑起来">
      <div className="flex items-center justify-between gap-2">
        <h2 className="type-section text-idpxyz-textBright">已提交但受理没有跑起来（{stalledAcceptanceCount(answer.body)} 票）</h2>
        <Button variant="outline" size="sm" onClick={() => setNonce((value) => value + 1)}>
          刷新
        </Button>
      </div>
      <p className="type-caption text-idpxyz-textMuted">
        这些运单提交后既没有受理结果，也没有在等谁处理。系统每隔十分钟会自动再试一次；确认缺的东西已经补上（比如网络、结算账户已登记）后，可以填理由点「重新受理」让系统马上重跑。
      </p>
      <ul className="flex flex-col divide-y divide-idpxyz-border">
        {entries.map((entry) => {
          const trail = rerunTrail(entry);
          const open = picked === entry.shipmentRequestId;
          return (
            <li key={entry.shipmentRequestId} className="flex flex-col gap-1 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-col">
                  <span className="type-body text-idpxyz-text">
                    {shipmentDisplayNoOf(entry)} · 客户 {entry.customerAccountId} · {entry.declaredParcelCount} 件
                  </span>
                  <span className="type-caption text-idpxyz-textMuted">
                    {stalledWaitText(entry.waitingSince, now)} · {stalledCauseText(entry)}
                    {entry.lastAttemptedAt ? `（最近一次 ${formatInstant(entry.lastAttemptedAt)}）` : ''}
                  </span>
                  {trail ? <span className="type-caption text-idpxyz-textMuted">{trail}</span> : null}
                </div>
                {!open ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={() => {
                      setPicked(entry.shipmentRequestId);
                      setReason('');
                      setNote(null);
                    }}
                  >
                    <RotateCw size={13} /> 重新受理
                  </Button>
                ) : null}
              </div>
              {open ? (
                <div className="flex flex-col gap-2">
                  <Textarea
                    aria-label="重新受理的理由"
                    rows={2}
                    placeholder="为什么现在重跑：比如网络定义已补登、结算账户已登记"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                  <div className="flex gap-2">
                    <Button variant="default" size="sm" disabled={pending || !reason.trim()} onClick={() => submit(entry)}>
                      确认重新受理
                    </Button>
                    <Button variant="outline" size="sm" disabled={pending} onClick={() => setPicked(null)}>
                      先不重跑
                    </Button>
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      <RerunNote note={note} />
    </section>
  );
}
