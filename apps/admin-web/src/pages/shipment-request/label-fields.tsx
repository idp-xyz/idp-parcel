import { useEffect, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, CircleX, FileText, X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { InstantInput } from '../../components/guided-form/InstantInput';
import type { ApiResult } from '../catalogue-api';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { Hint, Slot, Wrong } from '../party/PublicationRun';
import { labelDocumentFormatOf, maxLabelDocumentBytes } from './label-document-upload';
import { fileParcel, type LabelFile } from './label-draft';
import { parcelNoOf } from './ref-no';
import type { Settled, ShipmentJob } from './shipment-draft';

// 面单页几张表单共用的几格：打开时读一次的底子、渠道的时间、面单文件、各批出得怎样。

/** 表单打开那一刻读一次。办的途中别处登了什么，手上正照着填的这一份不跟着变。 */
export function useOnce<Body>(load: () => Promise<ApiResult<Body>>) {
  const [answer, setAnswer] = useState<ApiResult<Body> | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    setAnswer(null);
    void load().then((found) => {
      if (live) setAnswer(found);
    });
    return () => {
      live = false;
    };
  }, [round]);
  return { body: answer?.kind === 'outcome' ? answer.body : null, /** 读到了，册上没有。 */ gone: answer?.kind === 'outcome' && answer.body === null, failed: answer !== null && answer.kind !== 'outcome', retry: () => setRound((now) => now + 1) };
}
export const ReadAgain = ({ what, retry }: { what: string; retry: () => void }) => (
  <p role="status" className="flex flex-wrap items-center gap-2 type-body text-idpxyz-text">
    没有读到{what}。
    <button type="button" className={linkClass} onClick={retry}>
      再读一次
    </button>
  </p>
);

/** 渠道那边的时间：空着就是按下去那一刻。 */
export const MomentField = ({ label, must, value, issue, hint, onChange }: { label: string; must?: boolean; value: string; issue?: string; hint?: string; onChange: (value: string) => void }) => (
  <Slot label={label} must={must} as="div" issue={issue}>
    <span role="group" aria-label={label} className="block" data-wrong={issue ? '' : undefined}>
      <InstantInput value={value} onChange={onChange} reportIncomplete />
    </span>
    {issue ? null : <Hint>{hint ?? '空着就按现在'}</Hint>}
  </Slot>
);
export function momentIssue(value: string, now: number, floor?: string): string | undefined {
  if (!value) return undefined;
  const at = Date.parse(value);
  if (Number.isNaN(at)) return '时间没填全';
  if (at > now + 60_000) return '不能晚于现在';
  return floor && at < Date.parse(floor) ? '不能早于提交给渠道的时间' : undefined;
}

export const whole = '*';
/** 一格文件：哪一份、是哪一件的。`parcel` 为 `whole` 时是整批一份。 */
export interface FileDraft extends Omit<LabelFile, 'parcels'> {
  parcel: string;
}
export const filesOf = (drafts: readonly FileDraft[], parcels: readonly string[]): LabelFile[] => drafts.map(({ parcel, ...file }) => ({ ...file, parcels: parcel === whole ? parcels : [parcel] }));
/** 改成没收的那一件，原来认给它的文件要重新选是谁的。 */
export const stillOf = (drafts: readonly FileDraft[], parcels: readonly string[]): FileDraft[] => drafts.map((draft) => (draft.parcel === whole || parcels.includes(draft.parcel) ? draft : { ...draft, parcel: '' }));
export const fileIssue = ({ name, size, parcel }: Pick<FileDraft, 'name' | 'size' | 'parcel'>): string => (!labelDocumentFormatOf(name) ? '文件名没有扩展名，认不出是什么格式' : !size ? '这份文件是空的' : size > maxLabelDocumentBytes ? '超过 8 MB，传不了' : !parcel ? '没认出是哪一件的，请选' : '');

/** 拖进来或点选几份文件；文件名里有面单号、包裹号的自己对到那一件。 */
export function FileField({ label = '面单文件', files, parcels, tried, must, onChange }: { label?: string; files: readonly FileDraft[]; parcels: readonly { parcel: string; numbers: readonly string[] }[]; tried: boolean; must?: boolean; onChange: (files: FileDraft[]) => void }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const take = (list: FileList | null) => {
    const added = [...(list ?? [])].map((file) => ({ file, name: file.name, size: file.size, parcel: parcels.length === 1 ? parcels[0].parcel : fileParcel(file.name, parcels) || (list?.length === 1 && !files.length ? whole : '') }));
    // 同名再选一次是换掉：渠道重出过一份，不留两份分不清的。
    onChange([...files.filter((each) => !added.some((one) => one.name === each.name)), ...added]);
  };
  const missing = tried && must && !files.length;
  return (
    <Slot label={label} must={must} as="div" issue={missing ? '还没选文件' : undefined}>
      <span
        className={`flex flex-wrap items-center gap-2 rounded-lg border border-dashed px-3 py-2.5 type-body ${over ? 'border-idpxyz-accent bg-idpxyz-hover' : 'border-idpxyz-border'}`}
        data-wrong={missing ? '' : undefined}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          take(event.dataTransfer.files);
        }}
      >
        <span className="min-w-0 flex-1 text-idpxyz-breadcrumb">把渠道给的 PDF、PNG、ZPL 拖到这里</span>
        <Button type="button" size="sm" variant="outline" className="text-idpxyz-text" onClick={() => input.current?.click()}>
          选文件
        </Button>
        <input
          ref={input}
          type="file"
          multiple={parcels.length > 1}
          className="hidden"
          aria-label={label}
          onChange={(event) => {
            take(event.target.files);
            event.target.value = '';
          }}
        />
      </span>
      {files.length ? (
        <ul aria-label="选好的文件" className="mt-2 space-y-1.5">
          {files.map((file, index) => {
            const issue = fileIssue(file);
            const swap = (parcel: string) => onChange(files.map((each, at) => (at === index ? { ...each, parcel } : each)));
            return (
              <li key={file.name} className="type-body text-idpxyz-text">
                <span className="flex items-center gap-2">
                  <FileText aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
                  <span className="min-w-0 flex-1 truncate" title={file.name}>
                    {file.name}
                  </span>
                  {parcels.length > 1 || (parcels.length && !file.parcel) ? (
                    <select aria-label={`${file.name} 是哪一件的`} className={inputClass + ' !w-44 shrink-0'} value={file.parcel} onChange={(event) => swap(event.target.value)}>
                      <option value="">选是哪一件的</option>
                      {parcels.length > 1 ? <option value={whole}>这 {parcels.length} 件合成一份</option> : null}
                      {parcels.map(({ parcel }) => (
                        <option key={parcel} value={parcel}>
                          {parcelNoOf(parcel)}
                        </option>
                      ))}
                    </select>
                  ) : null}
                  <button type="button" aria-label={`去掉 ${file.name}`} className="shrink-0 rounded p-1 text-idpxyz-breadcrumb hover:bg-idpxyz-hover" onClick={() => onChange(files.filter((_, at) => at !== index))}>
                    <X aria-hidden className="h-3.5 w-3.5" />
                  </button>
                </span>
                {issue && (tried || file.parcel) ? (
                  <span data-wrong="">
                    <Wrong>{issue}</Wrong>
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </Slot>
  );
}

/** 各批出得怎样：一家都用不了的逐家说缘故，建成了的能点开，一样便宜的接着定。 */
export function Outcomes({ results, single, onTransaction, onDecision }: { results: readonly Settled[]; /** 只有一批时那句话已经写在底下，这里只摆逐家的缘故与去处。 */ single: boolean; onTransaction: (id: string) => void; onDecision?: (id: string, tied: boolean) => void }) {
  const shown = results.filter((result) => !single || result.lines?.length || result.transaction || (result.decision && onDecision));
  if (!shown.length) return null;
  return (
    <ul aria-label="各批出得怎样" className="space-y-2.5">
      {shown.map(({ key, name, done, over, text, lines, transaction, decision }) => {
        const Icon = done ? CircleCheck : over || decision ? CircleAlert : CircleX;
        const tone = done ? 'success' : over || decision ? 'warning' : 'danger';
        return (
          <li key={key} className="flex items-start gap-2 type-body text-idpxyz-text">
            <Icon aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: `var(--ds-status-${tone}-fg)` }} />
            <div className="min-w-0 flex-1 space-y-1 break-words">
              {single ? null : (
                <p>
                  {name ? <span className="font-mono">{name}</span> : null}
                  {name ? '：' : ''}
                  {text}
                </p>
              )}
              {lines?.length ? (
                <ul className="list-disc space-y-0.5 pl-4 type-body text-idpxyz-text">
                  {lines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : null}
              {transaction ? (
                <button type="button" className={linkClass} onClick={() => onTransaction(transaction)}>
                  看这一笔
                </button>
              ) : decision && onDecision ? (
                <button type="button" className={linkClass} onClick={() => onDecision(decision, !lines)}>
                  {lines ? '看这一次比价' : '定用哪家'}
                </button>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** 照现在填的这一份，各批都已经有定论：没有可再按的，只留「关闭」。 */
export const allSettled = (jobs: readonly ShipmentJob[], results: readonly Settled[]) => jobs.length > 0 && jobs.every((job) => results.some((result) => result.key === job.key && (result.done || result.over) && result.content === JSON.stringify(job.content)));
