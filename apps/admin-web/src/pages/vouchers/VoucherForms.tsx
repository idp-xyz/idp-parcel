import { useEffect, useState } from 'react';
import { Ban, BookCheck, FileSpreadsheet, Undo2 } from 'lucide-react';
import { useAnswer } from '../../query/answers';
import { FormFrame } from '../network/network-fields';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { Hint, Slot } from '../party/PublicationRun';
import { formatMoney } from '../settlement/money';
import { previewVouchers, type VoucherBatchMove, type VoucherBatchRecord, type VoucherGenerationPayload, type VoucherPreviewResponseBody } from '../settlement/voucher-api';
import { need } from '../claims/claim-issues';
import { useTouched } from '../shipment-request/sheet-parts';
import { Note, useShipmentWrite, Words, type SheetForm } from '../shipment-request/shipment-fields';
import { generationJob, moveJob } from './vouchers-run';
import { batchName, earlierLeftBehind, earlierOf, firstNumberIssue, monthName, numberRange, sameVouchers, vouchersTotal } from './vouchers-words';

// 记账凭证页的两张表单：把看过的凭证生成一批；一批登已入账、撤回、作废。

const useJobs = (sheet: SheetForm, unsaved: boolean) => useShipmentWrite({ unsaved, unit: '批', domain: 'settlement', onDirty: sheet.onDirty, onDone: sheet.onDone });

// ── 生成 ──

export interface GenerateProps extends SheetForm {
  company: { id: string; name: string };
  period: string;
  /** 页上此刻编出来的那一份；重新编过就换成新的。 */
  now?: VoucherPreviewResponseBody;
  /** 勾着的几张，记编出来的号；空着是全部。 */
  picked: ReadonlySet<number>;
}
/** 起始号停下来不敲了再问。 */
function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), 400);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}
export function GenerateForm({ company, period, now, picked, ...sheet }: GenerateProps) {
  // 打开那一刻看过的那一份：账上后来有了变化，就不照它生成。
  const [seen] = useState(now);
  const { draft, touched, put } = useTouched(() => ({ first: '' }));
  const write = useJobs(sheet, touched.current);
  // 送出去却没等到答复的那一份：再按一次照原样再送。它可能已经生成了，这时重编出来的已经是别的凭证，不能拿来接着送。
  const [sent, setSent] = useState<{ payload: VoucherGenerationPayload; picked: ReadonlySet<number> } | null>(null);
  const unsure = write.results.some(({ stop }) => stop) ? sent : null;
  const issue = firstNumberIssue(draft.first);
  const typed = useSettled(draft.first.trim());
  const other = typed && !firstNumberIssue(typed) && Number(typed) !== seen?.firstNumber ? Number(typed) : null;
  // 换了起始号，摘要也跟着换：照新号再编一遍，拿那一份的摘要去生成。
  const renumbered = useAnswer(['settlement', 'voucher-preview', company.id, period, other ?? 0], () => previewVouchers(company.id, period, other ?? undefined), { enabled: other !== null, fresh: true });
  const settling = !unsure && (draft.first.trim() !== typed || (other !== null && !renumbered.answer));
  const body = other === null ? seen : renumbered.answer?.kind === 'outcome' ? renumbered.answer.body : undefined;
  const all = seen?.vouchers ?? [];
  // 开着的时候重读没读到，说不出变没变：不能当成变了。
  const lost = !unsure && !!seen && !now;
  const changed = !unsure && !lost && (!seen || now?.digest !== seen.digest || (!!body && !settling && !sameVouchers(body.vouchers, all)));
  const unread = !unsure && other !== null && !!renumbered.answer && renumbered.answer.kind !== 'outcome';
  // 要照原样再送的，表上写的也是那一份：后来在左边改勾了几张不算。
  const marks = unsure?.picked ?? picked;
  const some = marks.size > 0 && marks.size < all.length;
  const places = all.flatMap(({ number }, at) => (!some || marks.has(number) ? [at] : []));
  const chosen = places.map((at) => all[at]);
  const left = all.length - chosen.length;
  const first = unsure?.payload.firstNumber ?? body?.firstNumber ?? 1;
  const behind = some ? earlierLeftBehind(all, marks) : null;
  const earlier = seen ? earlierOf(seen) : null;
  const send = () => {
    if (!unsure && !body?.digest) return;
    // 点名的是那一份上的号：换了起始号，同一张的号也跟着换了。
    const payload = unsure?.payload ?? { legalEntity: company.id, period, firstNumber: first, digest: body?.digest ?? '', ...(some ? { vouchers: places.map((at) => body?.vouchers[at].number ?? 0) } : {}) };
    setSent({ payload, picked: marks });
    void write.write(!!issue, [generationJob(payload, left)]);
  };
  return (
    <FormFrame
      icon={FileSpreadsheet}
      title={`生成 ${chosen.length} 张凭证`}
      intro={`${company.name}，${monthName(period)}`}
      write={{ ...write, doing: '正在生成…', waits: settling && !issue ? '正在照新的号编…' : undefined }}
      submit={changed || lost || unread || !chosen.length ? null : `生成 ${chosen.length} 张`}
      onSubmit={send}
      onClose={sheet.onClose}
    >
      {lost ? (
        <Note>这个月的凭证这次没有重新读到，先不能生成。关掉以后再读一次。</Note>
      ) : changed ? (
        <Note>打开以后账上有了变化，已经重新编了一遍。关掉看一眼新的，再来生成。</Note>
      ) : (
        <>
          {unsure ? <Note>{`刚才送出去的这 ${chosen.length} 张没等到答复，可能已经生成了。再按一次照原样再送，不会重复生成；要改出哪几张，先关掉，到「出过的批次」里看一眼。`}</Note> : null}
          <dl className="space-y-1.5 type-body">
            {[
              ['凭证号', issue || settling || unread ? '—' : numberRange(first, first + chosen.length - 1)],
              ['合计', formatMoney(vouchersTotal(chosen), seen?.bookCurrency ?? '')],
            ].map(([label, value]) => (
              <div key={label} className="flex justify-between gap-3">
                <dt className="text-idpxyz-breadcrumb">{label}</dt>
                <dd className="font-mono tabular-nums text-idpxyz-textBright">{value}</dd>
              </div>
            ))}
          </dl>
          <Slot label="起始凭证号" issue={issue}>
            <input className={inputClass} inputMode="numeric" placeholder={`接着往后排，从 ${seen?.firstNumber ?? 1} 起`} value={draft.first} data-wrong={issue ? '' : undefined} onChange={(event) => (write.edited(), setSent(null), put({ first: event.target.value }))} />
            <Hint>这个月在财务系统里手工记过凭证的，写一个不会撞上的号；不写就接着上一批往后排</Hint>
          </Slot>
          {unread ? (
            <Note>
              照新的号没有编出来。
              <button type="button" className={linkClass} onClick={renumbered.retry}>
                再编一次
              </button>
            </Note>
          ) : null}
          {left ? <p className="type-body text-idpxyz-text">{`没勾的 ${left} 张留着，以后可以再出。`}</p> : null}
          {behind ? <Note>{`没勾的里有日期更早的（${behind}）。它以后再出，号在后、日期在前；财务系统按时序查号的会不收，最好这次一起出。`}</Note> : null}
          {earlier ? <Note>{`${some ? '能出的这些里' : '其中'}有 ${earlier.count} 条是更早月份的业务（最早在 ${monthName(earlier.month)}），${some ? '勾着它，' : ''}这次出就记进 ${monthName(period)}。`}</Note> : null}
          {seen?.blocked ? <p className="type-body text-idpxyz-text">{`还有 ${seen.blocked} 条缺东西的不在里面，补齐以后可以再出一批。`}</p> : null}
          <Hint>生成以后这些业务就算出过了，不会再出第二次；出错了可以整批作废重出。</Hint>
        </>
      )}
    </FormFrame>
  );
}

// ── 一批接着办的 ──

const moves = {
  post: { icon: BookCheck, title: '登记已入账', intro: '这一批在财务系统里导进去、审核入账了，才登', submit: '已入账', doing: '正在登记…', told: '登了以后不能直接作废；要改，先撤回。', why: undefined },
  withdraw: { icon: Undo2, title: '撤回已入账', intro: '财务系统里这一批删掉或冲销了，才撤回', submit: '撤回', doing: '正在撤回…', told: '撤回以后回到待入账，可以重新登，也可以作废重出。', why: '为什么撤回' },
  void: { icon: Ban, title: '作废重出', intro: '里面的业务放回去，可以重新出凭证', submit: '作废这一批', doing: '正在作废…', told: '已经导进财务系统的，先在那边删掉，不然会重复记账。作废以后撤不回来。', why: '为什么作废' },
} as const;

export function MoveForm({ move, batch, company, ...sheet }: SheetForm & { move: VoucherBatchMove; batch: VoucherBatchRecord; company: string }) {
  const { icon, title, intro, submit, doing, told, why } = moves[move];
  const { draft, touched, put } = useTouched(() => ({ reason: '' }));
  const write = useJobs(sheet, touched.current);
  const issue = why ? need(draft.reason, `写一句${why}`) : undefined;
  return (
    <FormFrame icon={icon} title={title} intro={intro} write={{ ...write, doing }} submit={submit} onSubmit={() => void write.write(!!issue, [moveJob(move, batch, draft.reason)])} onClose={sheet.onClose}>
      <p className="type-body text-idpxyz-text">{`${company}，${batchName(batch)}，凭证号 ${numberRange(batch.firstNumber, batch.lastNumber)}，${formatMoney(batch.bookMinor, batch.bookCurrency)}`}</p>
      {move === 'post' ? null : <Note>{told}</Note>}
      {why ? <Words label={why} value={draft.reason} issue={write.tried ? issue : undefined} hint="留在这一批的经过里" onChange={(reason) => (write.edited(), put({ reason }))} /> : null}
      {move === 'post' ? <Hint>{told}</Hint> : null}
    </FormFrame>
  );
}
