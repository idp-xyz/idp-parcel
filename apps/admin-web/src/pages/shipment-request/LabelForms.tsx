import { useRef, useState, type ClipboardEvent } from 'react';
import { Ban, Banknote, CircleHelp, ClipboardCheck, FileUp, ListChecks, Repeat, Search, Send, Tag, type LucideIcon } from 'lucide-react';
import { serverNow } from '../../query/server-clock';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { Choice, FormFrame } from '../network/network-fields';
import { inputClass } from '../party/party-workspace-parts';
import { Hint, Slot, Wrong } from '../party/PublicationRun';
import { everyChannelAccountUse } from '../party/whole-register';
import { todayIn } from '../pricing/rate-lines';
import { listLabelTransactions, type LabelManifestRow, type LabelTransactionRow } from './api';
import { stands, type LabelForm, type LabelTransaction } from './label-book';
import {
  channelVoidJob,
  dispatchJob,
  fileJob,
  followUpJob,
  followUpTries,
  manifestDispatchJob,
  manifestJob,
  manifestResultJob,
  resultJob,
  settleJob,
  uncertainJob,
  type IssueTries,
  type ManifestDraft,
  type ParcelResultDraft,
} from './label-draft';
import { allSettled, FileField, fileIssue, filesOf, momentIssue, MomentField, ReadAgain, stillOf, useOnce, type FileDraft } from './label-fields';
import { IssueForm, RuleTieForm, type LabelFormProps } from './LabelIssueForms';
import { EndpointForm, SourcingForm } from './LabelSourcingForms';
import { parcelNoOf, shipmentDisplayNoOf } from './ref-no';
import type { ShipmentJob } from './shipment-draft';
import { Line, Note, Pick, Results, useShipmentWrite, type PickOption } from './shipment-fields';
import { useEndpoints, useManifests } from './use-label-books';

// 面单页右栏里的表单：渠道那边的结果、文件、作废与退款、交接清单。出面单与定一家在 LabelIssueForms.tsx，渠道怎么选的在
// LabelSourcingForms.tsx。

/** 办法跟着渠道账号接没接接口走的几张：接了的由系统去买，没接的人去渠道那边办。 */
const asksEndpoints: readonly LabelForm['kind'][] = ['issue', 'rule', 'void', 'manifest'];
export function LabelFormSheet(props: { form: LabelForm } & LabelFormProps) {
  const { answer, rows, connected, retry } = useEndpoints();
  // 不知道接没接时不能当成没接：那会叫人去渠道手工买一张，系统这边随后又能再买一张。
  if (rows === null && asksEndpoints.includes(props.form.kind)) return <EndpointsFirst reading={answer === null} retry={retry} {...props} />;
  return <FormOf {...props} connected={connected} />;
}
function EndpointsFirst({ reading, retry, onDirty, onDone, onClose }: { reading: boolean; retry: () => void } & LabelFormProps) {
  const write = useShipmentWrite({ unsaved: false, onDirty, onDone });
  return (
    <FormFrame icon={Tag} title="面单" intro="先看哪些渠道账号接了接口" write={write} submit={null} onSubmit={() => undefined} onClose={onClose}>
      {reading ? <p className="type-body text-idpxyz-breadcrumb">正在读……</p> : <ReadAgain what="哪些渠道账号接了接口，说不准该由系统去买还是人去渠道那边办" retry={retry} />}
    </FormFrame>
  );
}
function FormOf({ form, ...props }: { form: LabelForm } & LabelFormProps) {
  switch (form.kind) {
    case 'issue':
      return <IssueForm {...form} {...props} />;
    case 'rule':
      return <RuleTieForm {...form} {...props} />;
    case 'result':
      return <ResultForm transaction={form.transaction} {...props} />;
    case 'upload':
      return <UploadForm transaction={form.transaction} {...props} />;
    case 'void':
      return <VoidForm transaction={form.transaction} {...props} />;
    case 'refund':
    case 'supersede':
      return <FollowUpForm kind={form.kind} transaction={form.transaction} {...props} />;
    case 'dispatch':
    case 'settle':
    case 'uncertain':
      return <OneStep kind={form.kind} transaction={form.transaction} {...props} />;
    case 'manifest':
      return <ManifestForm account={form.account} {...props} />;
    case 'manifest-dispatch':
      return <SendManifest manifest={form.manifest} {...props} />;
    case 'manifest-result':
      return <ManifestResultForm manifest={form.manifest} {...props} />;
    case 'sourcing':
      return <SourcingForm scope={form.scope} candidate={form.candidate} {...props} />;
    case 'endpoint':
      return <EndpointForm account={form.account} {...props} />;
  }
}

const numberOf = ({ head }: LabelTransaction) => (head.shipmentRequestId ? shipmentDisplayNoOf({ ...head, shipmentRequestId: head.shipmentRequestId }) : parcelNoOf(head.parcelId));
const introOf = (transaction: LabelTransaction, names: LabelFormProps['names']) => [numberOf(transaction), names.party(transaction.head.channelServicer), transaction.head.channelAccount].join(' · ');
const parcelOption = (row: LabelTransactionRow): PickOption => ({ value: row.parcelId, first: <span className="font-mono">{row.parcelIdentifier || parcelNoOf(row.parcelId)}</span>, second: row.parcelIdentifier ? `包裹 ${parcelNoOf(row.parcelId)}` : undefined, numbers: [parcelNoOf(row.parcelId), row.parcelIdentifier ?? ''].filter(Boolean) });
const nowIs = () => serverNow().getTime();

// ── 渠道结果 ──

type Verdict = 'all' | 'some' | 'none';
function ResultForm({ transaction, names, onDirty, onClose, onDone }: { transaction: LabelTransaction } & LabelFormProps) {
  const [verdict, setVerdict] = useState<Verdict>('all');
  const [rows, setRows] = useState<ParcelResultDraft[]>(() => transaction.parcels.map((row) => ({ parcel: row.parcelId, accepted: true, identifier: '', reason: '' })));
  const [reason, setReason] = useState('');
  const [observedAt, setObservedAt] = useState('');
  const [original, setOriginal] = useState('');
  const [picked, setPicked] = useState<FileDraft[]>([]);
  const single = rows.length === 1;
  const write = useShipmentWrite({ unsaved: verdict !== 'all' || !!reason || !!observedAt || !!original || picked.length > 0 || rows.some((row) => row.identifier || row.reason || !row.accepted), unit: '样', onDirty, onDone });
  const submitted = transaction.head.submittedAt;
  const final: ParcelResultDraft[] = rows.map((row) => (verdict === 'all' ? { ...row, accepted: true } : verdict === 'none' ? { ...row, accepted: false, reason } : row));
  const twice = (row: ParcelResultDraft) => final.some((other) => other !== row && other.accepted && other.identifier.trim() === row.identifier.trim());
  const issueOf = (row: ParcelResultDraft) => (row.accepted ? (!row.identifier.trim() ? '填面单号' : twice(row) ? '和另一件的面单号一样' : '') : row.reason.trim() ? '' : '写渠道没收的原因');
  const when = momentIssue(observedAt, nowIs(), submitted);
  const got = final.filter((row) => row.accepted);
  const files = stillOf(picked, got.map((row) => row.parcel));
  const sent = got.length ? filesOf(files, got.map((row) => row.parcel)) : [];
  const wrong = final.some(issueOf) || !!when || !original.trim() || (got.length > 0 && files.some(fileIssue));
  const jobs: ShipmentJob[] = [resultJob(transaction, { parcels: final, observedAt, original }), ...sent.map((file) => fileJob(transaction, file, 'LABEL', observedAt, original))];
  const change = (at: number, next: Partial<ParcelResultDraft>) => setRows(rows.map((row, index) => (index === at ? { ...row, ...next } : row)));
  // 从渠道的下单表里整列粘：一行一件，从光标这一件往下填。
  const paste = (at: number) => (event: ClipboardEvent<HTMLInputElement>) => {
    const lines = event.clipboardData.getData('text').split(/\r?\n/).map((line) => line.split('\t')[0].trim());
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    if (lines.length < 2) return;
    event.preventDefault();
    setRows(rows.map((row, index) => (index < at || index >= at + lines.length ? row : final[index].accepted ? { ...row, identifier: lines[index - at] } : { ...row, reason: lines[index - at] })));
  };
  return (
    <FormFrame icon={ClipboardCheck} title="录渠道结果" intro={introOf(transaction, names)} write={write} submit="登记结果" onSubmit={() => void write.write(wrong, jobs)} onClose={onClose}>
      {transaction.head.transactionResult === 'ESTABLISHED' ? <Hint>到渠道那边下好单，照回执录。登记时一并记下已经提交给渠道，提交与结果的时间都按登记那一刻。</Hint> : null}
      <Slot label="渠道收了没有" as="div">
        <Choice
          label="渠道收了没有"
          value={verdict}
          options={single ? [{ value: 'all', label: '收了' }, { value: 'none', label: '没收' }] : [{ value: 'all', label: '都收了' }, { value: 'some', label: '有的没收' }, { value: 'none', label: '都没收' }]}
          onChange={(next: Verdict) => setVerdict(next)}
        />
      </Slot>
      {verdict === 'none' ? (
        <Line label="渠道没收的原因" value={reason} placeholder="照渠道回执上写的" issue={write.tried && !reason.trim() ? '写渠道没收的原因' : undefined} onChange={setReason} />
      ) : (
        <Slot label={single ? '面单号' : '各件的面单号'} must as="div">
          <span className="block space-y-1.5">
            {final.map((row, at) => {
              const issue = write.tried ? issueOf(row) : '';
              const name = parcelNoOf(row.parcel);
              return (
                <span key={row.parcel} className="block" data-wrong={issue ? '' : undefined}>
                  <span className="flex items-center gap-2">
                    {single ? null : (
                      <span className="w-40 shrink-0 truncate font-mono type-body text-idpxyz-text" title={row.parcel}>
                        {name}
                      </span>
                    )}
                    <input
                      className={inputClass + (row.accepted ? ' font-mono' : '')}
                      aria-label={single ? '面单号' : `${name} 的${row.accepted ? '面单号' : '没收的原因'}`}
                      placeholder={row.accepted ? '渠道给的面单号' : '没收的原因'}
                      value={row.accepted ? row.identifier : row.reason}
                      onChange={(event) => change(at, row.accepted ? { identifier: event.target.value } : { reason: event.target.value })}
                      onPaste={single ? undefined : paste(at)}
                    />
                    {verdict === 'some' ? (
                      <label className="flex shrink-0 items-center gap-1.5 type-body text-idpxyz-text">
                        <input type="checkbox" checked={!row.accepted} onChange={() => change(at, { accepted: !row.accepted })} />
                        没收
                      </label>
                    ) : null}
                  </span>
                  {issue ? <Wrong>{issue}</Wrong> : null}
                </span>
              );
            })}
          </span>
          {single ? null : <Hint>从表格里复制一列面单号，粘到头一件，会往下逐件填。</Hint>}
        </Slot>
      )}
      <Line label="凭什么录的" value={original} placeholder="渠道的下单号、回执或邮件的存档编号" issue={write.tried && !original.trim() ? '写凭的是哪份回执' : undefined} onChange={setOriginal} />
      {verdict === 'none' ? null : <FileField files={files} parcels={got.map((row) => ({ parcel: row.parcel, numbers: [row.identifier, parcelNoOf(row.parcel)].filter(Boolean) }))} tried={write.tried} onChange={setPicked} />}
      {submitted ? <MomentField label="渠道什么时候给的结果" value={observedAt} issue={write.tried ? when : undefined} hint={`空着就按现在；提交给渠道是 ${formatInstant(submitted)}`} onChange={setObservedAt} /> : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 面单文件 ──

const roles = [
  { value: 'LABEL', label: '面单' },
  { value: 'CUSTOMS_FORM', label: '报关单' },
  { value: '', label: '别的' },
];
function UploadForm({ transaction, names, onDirty, onClose, onDone }: { transaction: LabelTransaction } & LabelFormProps) {
  const [role, setRole] = useState('LABEL');
  const [other, setOther] = useState('');
  const [files, setFiles] = useState<FileDraft[]>([]);
  const [original, setOriginal] = useState('');
  const [observedAt, setObservedAt] = useState('');
  const write = useShipmentWrite({ unsaved: files.length > 0 || !!original || !!other || !!observedAt, unit: '份', onDirty, onDone });
  const good = transaction.parcels.filter(stands);
  const named = role || other.trim();
  const when = momentIssue(observedAt, nowIs(), transaction.head.submittedAt);
  const jobs = filesOf(files, good.map((row) => row.parcelId)).map((file) => fileJob(transaction, file, named, observedAt, original));
  return (
    <FormFrame icon={FileUp} title="传面单文件" intro={introOf(transaction, names)} write={{ ...write, doing: write.doing || '正在传…' }} submit={files.length > 1 ? `传这 ${files.length} 份` : '传上来'} onSubmit={() => void write.write(!files.length || files.some(fileIssue) || !named || !original.trim() || !!when, jobs)} onClose={onClose}>
      <FileField label="文件" must files={files} parcels={good.map((row) => ({ parcel: row.parcelId, numbers: [row.parcelIdentifier ?? '', parcelNoOf(row.parcelId)].filter(Boolean) }))} tried={write.tried} onChange={setFiles} />
      <Slot label="是什么" as="div">
        <Choice label="是什么" value={role} options={roles} onChange={setRole} />
      </Slot>
      {role ? null : <Line label="渠道叫它什么" value={other} placeholder="如 INVOICE" issue={write.tried && !other.trim() ? '写渠道给它的名目' : undefined} onChange={setOther} />}
      <Line label="凭什么录的" value={original} placeholder="渠道的下单号或存档编号" issue={write.tried && !original.trim() ? '写凭的是哪一单' : undefined} onChange={setOriginal} />
      <MomentField label="渠道什么时候给的" value={observedAt} issue={write.tried ? when : undefined} onChange={setObservedAt} />
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 作废、退款、换掉 ──

function VoidForm({ transaction, names, connected, onDirty, onClose, onDone }: { transaction: LabelTransaction } & LabelFormProps) {
  const good = transaction.parcels.filter(stands);
  const linked = connected(transaction.head.channelAccount);
  const [parcels, setParcels] = useState<string[]>(good.length === 1 ? [good[0].parcelId] : []);
  const [way, setWay] = useState<'channel' | 'done'>(linked ? 'channel' : 'done');
  const [reason, setReason] = useState('');
  const [occurredAt, setOccurredAt] = useState('');
  const write = useShipmentWrite({ unsaved: !!reason || !!occurredAt || (good.length > 1 && parcels.length > 0), onDirty, onDone });
  const tries = useRef(followUpTries());
  const when = way === 'done' ? momentIssue(occurredAt, nowIs(), transaction.head.resultObservedAt) : undefined;
  const jobs = way === 'channel' ? parcels.map((parcel) => channelVoidJob(transaction, parcel, reason)) : [followUpJob(transaction, 'CHANNEL_VOID', { parcels, reason, occurredAt }, tries.current)];
  return (
    <FormFrame icon={Ban} title="作废面单" intro={introOf(transaction, names)} write={{ ...write, doing: write.doing || '正在作废…' }} submit={allSettled(jobs, write.results) ? null : way === 'channel' ? '向渠道作废' : '登记作废'} onSubmit={() => void write.write(!parcels.length || !reason.trim() || !!when, jobs)} onClose={onClose}>
      <Slot label="怎么作废" as="div">
        <Choice
          label="怎么作废"
          value={way}
          options={[
            { value: 'channel', label: '让系统向渠道作废' },
            { value: 'done', label: '已经在渠道那边作废' },
          ]}
          onChange={setWay}
        />
        {way === 'channel' && !linked ? <Hint>这个渠道账号还没接接口，系统作废不了；到渠道那边作废好，选右边那样记一笔。</Hint> : null}
        {way === 'done' ? <Hint>这里只记一笔，不会替你去渠道那边作废。</Hint> : null}
      </Slot>
      {good.length > 1 ? <Pick label="作废哪几张" many options={good.map(parcelOption)} chosen={parcels} issue={write.tried && !parcels.length ? '至少勾一张' : undefined} onChange={setParcels} /> : null}
      <Note>作废以后撤不回来。这件货还要走的，会回到「要出面单」里等着再出。</Note>
      <Line label="为什么作废" value={reason} placeholder="如：地址写错了" issue={write.tried && !reason.trim() ? '写为什么作废' : undefined} onChange={setReason} />
      {way === 'done' ? <MomentField label="渠道什么时候作废的" value={occurredAt} issue={write.tried ? when : undefined} onChange={setOccurredAt} /> : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

const followUps = {
  refund: { icon: Banknote, title: '记渠道退款', kind: 'CHANNEL_REFUND', which: '退的是哪几张', why: '退了多少、凭什么', placeholder: '如：退 6.20 美元，渠道账单 11 月第 3 行', missing: '写退了多少、凭什么', when: '渠道什么时候退的', submit: '登记退款', note: '只记渠道把钱退回来了，不改面单作废没有，也不动账。' },
  supersede: { icon: Repeat, title: '标成换掉了', kind: 'REPLACEMENT', which: '换掉的是哪几张', why: '换成了哪一张、为什么', placeholder: '如：换成 9400…，原来那张收件邮编错了', missing: '写换成了哪一张', when: '什么时候换的', submit: '标成换掉了', note: '标上以后原来这一张不再算数。渠道那边的旧单要不要作废，另外办。' },
} as const;
function FollowUpForm({ kind, transaction, names, onDirty, onClose, onDone }: { kind: keyof typeof followUps; transaction: LabelTransaction } & LabelFormProps) {
  const words = followUps[kind];
  const rows = transaction.parcels.filter((row) => (kind === 'refund' ? row.parcelAccepted : stands(row)));
  const [parcels, setParcels] = useState<string[]>(rows.map((row) => row.parcelId));
  const [reason, setReason] = useState('');
  const [occurredAt, setOccurredAt] = useState('');
  const write = useShipmentWrite({ unsaved: !!reason || !!occurredAt, onDirty, onDone });
  const tries = useRef(followUpTries());
  const when = momentIssue(occurredAt, nowIs(), transaction.head.resultObservedAt);
  const jobs = [followUpJob(transaction, words.kind, { parcels, reason, occurredAt }, tries.current)];
  return (
    <FormFrame icon={words.icon} title={words.title} intro={introOf(transaction, names)} write={write} submit={allSettled(jobs, write.results) ? null : words.submit} onSubmit={() => void write.write(!parcels.length || !reason.trim() || !!when, jobs)} onClose={onClose}>
      {rows.length > 1 ? <Pick label={words.which} many options={rows.map(parcelOption)} chosen={parcels} issue={write.tried && !parcels.length ? '至少勾一张' : undefined} onChange={setParcels} /> : null}
      <Line label={words.why} value={reason} placeholder={words.placeholder} issue={write.tried && !reason.trim() ? words.missing : undefined} hint={words.note} onChange={setReason} />
      <MomentField label={words.when} value={occurredAt} issue={write.tried ? when : undefined} onChange={setOccurredAt} />
    </FormFrame>
  );
}

// ── 按一下就办的几步 ──

const steps: Record<'dispatch' | 'settle' | 'uncertain', { icon: LucideIcon; title: string; text: string; submit: string; doing: string; job: (transaction: LabelTransaction) => ShipmentJob }> = {
  dispatch: { icon: Send, title: '发往渠道', text: '由系统照运单上的寄收件人、重量和尺寸向渠道买这几件的面单。买到了直接记上面单号，文件也一并存下。', submit: '发往渠道', doing: '正在等渠道答复…', job: dispatchJob },
  settle: { icon: Search, title: '向渠道查一次', text: '问渠道原来那一次收了没有，查到了就记上结果。不会再买一张。', submit: '查一次', doing: '正在等渠道答复…', job: settleJob },
  uncertain: { icon: CircleHelp, title: '标成说不清', text: '渠道没说收没收时标上：它不会被当成没收，也不会再买一张。到渠道那边核对清楚以后，在这一笔上录结果。', submit: '标成说不清', doing: '正在登记…', job: uncertainJob },
};
function OneStep({ kind, transaction, names, onDirty, onClose, onDone }: { kind: keyof typeof steps; transaction: LabelTransaction } & LabelFormProps) {
  const { icon, title, text, submit, doing, job } = steps[kind];
  const write = useShipmentWrite({ unsaved: false, onDirty, onDone });
  const jobs = [job(transaction)];
  return (
    <FormFrame icon={icon} title={title} intro={introOf(transaction, names)} write={{ ...write, doing }} submit={allSettled(jobs, write.results) ? null : submit} onSubmit={() => void write.write(false, jobs)} onClose={onClose}>
      <p className="type-body leading-6 text-idpxyz-text">{text}</p>
      <ul aria-label="这一笔的包裹" className="space-y-1 font-mono type-body text-idpxyz-text">
        {transaction.parcels.slice(0, 20).map((row) => (
          <li key={row.parcelId}>{parcelNoOf(row.parcelId)}</li>
        ))}
        {transaction.parcels.length > 20 ? <li className="font-sans text-idpxyz-breadcrumb">另有 {transaction.parcels.length - 20} 件</li> : null}
      </ul>
    </FormFrame>
  );
}

// ── 交接清单 ──

/** 一张清单上能放的面单，一次最多列这么多页。 */
const mostPages = 5;
async function readManifestable(channelAccount: string): Promise<ApiResult<{ rows: LabelTransactionRow[]; more: boolean }>> {
  const rows: LabelTransactionRow[] = [];
  let after: string | null = null;
  for (let page = 0; page < mostPages; page += 1) {
    const answer: Awaited<ReturnType<typeof listLabelTransactions>> = await listLabelTransactions({ filters: { manifestable: ['true'], ...(channelAccount ? { channelAccount: [channelAccount] } : {}) }, pageSize: 200 }, after);
    if (answer.kind !== 'outcome') return answer;
    rows.push(...answer.body.rows.filter((row) => row.manifestable));
    after = answer.body.page.next ?? null;
    if (after === null) break;
  }
  return { kind: 'outcome', status: 200, body: { rows, more: after !== null } };
}
/** 哪几个渠道账号有能上清单的面单。太多、没看完的，册上别的账号也列出来：不然哪一家的面单排在后面，就选不到它。 */
async function readManifestAccounts(): Promise<ApiResult<{ accounts: [string, string][]; more: boolean }>> {
  const found = await readManifestable('');
  if (found.kind !== 'outcome') return found;
  const { rows, more } = found.body;
  const by = new Map(rows.map((row) => [row.channelAccount, row.channelServicer]));
  if (more) {
    const uses = await everyChannelAccountUse();
    if (uses.kind !== 'outcome') return uses;
    for (const { account } of uses.body) if (!by.has(account)) by.set(account, '');
  }
  return { ...found, body: { accounts: [...by], more } };
}
const empty = { street: '', city: '', region: '', postalCode: '' };
const manifestId = () => `MF-${todayIn().replace(/-/g, '')}-${Array.from({ length: 5 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 32)]).join('')}`;

function ManifestForm({ account: given = '', names, connected, onDirty, onClose, onDone }: { account?: string } & LabelFormProps) {
  const manifests = useManifests();
  const endpoints = useEndpoints();
  const waiting = useOnce(readManifestAccounts);
  const [account, setAccount] = useState(given);
  const found = waiting.body?.accounts ?? [];
  const accounts: readonly [string, string][] = account && !found.some(([code]) => code === account) ? [...found, [account, '']] : found;
  const only = accounts.length === 1 ? accounts[0][0] : account;
  return (
    <ManifestFields
      key={only}
      {...{ names, connected, onDirty, onClose, onDone, accounts, account: only, onAccount: setAccount }}
      last={manifests.rows?.find((row) => row.channelAccount === only)}
      reading={(!waiting.body && !waiting.failed) || manifests.answer === null || endpoints.answer === null}
      failed={waiting.failed}
      retry={waiting.retry}
    />
  );
}
function ManifestFields({ names, connected, onDirty, onClose, onDone, accounts, account, onAccount, last, reading, failed, retry }: Pick<LabelFormProps, 'names' | 'connected' | 'onDirty' | 'onClose' | 'onDone'> & { accounts: readonly [string, string][]; account: string; onAccount: (account: string) => void; last?: LabelManifestRow; reading: boolean; failed: boolean; retry: () => void }) {
  const labels = useOnce(() => (account ? readManifestable(account) : Promise.resolve<Awaited<ReturnType<typeof readManifestable>>>({ kind: 'outcome', status: 200, body: { rows: [], more: false } })));
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [handoverDate, setHandoverDate] = useState(() => todayIn());
  const [entry, setEntry] = useState<string | null>(null);
  const [origin, setOrigin] = useState<ManifestDraft['origin'] | null>(null);
  const tries = useRef<IssueTries>(new Map());
  const write = useShipmentWrite({ unsaved: chosen !== null || entry !== null || origin !== null, onDirty, onDone });
  const keyOf = (row: LabelTransactionRow) => `${row.transactionId}|${row.parcelId}`;
  const rows = labels.body?.rows ?? [];
  const picked = chosen ?? rows.map(keyOf);
  // 同一个账号多半天天从同一处交：照上一张带出来。
  const from = origin ?? (last ? { ...empty, ...last.origin } : empty);
  const entryPostalCode = entry ?? last?.entryPostalCode ?? '';
  const draft: ManifestDraft = { channelAccount: account, labels: rows.filter((row) => picked.includes(keyOf(row))).map((row) => ({ transaction: row.transactionId, parcel: row.parcelId })), handoverDate, entryPostalCode: entryPostalCode.trim(), origin: { street: from.street.trim(), city: from.city.trim(), region: from.region.trim(), postalCode: from.postalCode.trim() } };
  const linked = connected(account);
  const jobs = [manifestJob(draft, tries.current, linked, manifestId)];
  const missing = { account: !account, labels: !draft.labels.length, date: !handoverDate, entry: !draft.entryPostalCode, street: !draft.origin.street, city: !draft.origin.city, postal: !draft.origin.postalCode };
  const say = (bad: boolean, text: string) => (write.tried && bad ? text : undefined);
  const box = (label: string, value: string, onChange: (value: string) => void, issue?: string, placeholder?: string) => (
    <Slot label={label} must={placeholder !== '可空'} issue={issue}>
      <input className={inputClass} placeholder={placeholder} value={value} data-wrong={issue ? '' : undefined} onChange={(event) => onChange(event.target.value)} />
    </Slot>
  );
  const none = !reading && !failed && !accounts.length;
  return (
    <FormFrame icon={ListChecks} title="做一张交接清单" intro="一个渠道账号一张，交货时一并交给承运商" write={{ ...write, doing: linked ? '正在等渠道答复…' : undefined }} submit={reading || failed || none || allSettled(jobs, write.results) ? null : linked ? '做好并发往渠道' : '做好清单'} onSubmit={() => void write.write(Object.values(missing).some(Boolean), jobs)} onClose={onClose}>
      {failed ? <ReadAgain what="还没上清单的面单" retry={retry} /> : null}
      {reading ? <p className="type-body text-idpxyz-breadcrumb">正在读还没上清单的面单……</p> : null}
      {none ? <Note>没有能上清单的面单：出好的都已经上过清单，或者作废、签收了。</Note> : null}
      {reading || failed || none ? null : (
        <>
          <Slot label="渠道账号" must issue={say(missing.account, '选一个账号')}>
            <select className={inputClass} data-wrong={say(missing.account, '') === undefined ? undefined : ''} value={account} disabled={accounts.length === 1} onChange={(event) => onAccount(event.target.value)}>
              <option value="">未选</option>
              {accounts.map(([code, servicer]) => (
                <option key={code} value={code}>
                  {[servicer ? names.party(servicer) : '', code].filter(Boolean).join(' · ')}
                </option>
              ))}
            </select>
          </Slot>
          {account && labels.body && !rows.length ? <Note>这个账号没有能上清单的面单。</Note> : null}
          {labels.failed ? <ReadAgain what="这个账号的面单" retry={labels.retry} /> : null}
          {account && !labels.body && !labels.failed ? <p className="type-body text-idpxyz-breadcrumb">正在读这个账号的面单……</p> : null}
          {rows.length ? <Pick label="上哪几张" many options={rows.map((row) => ({ value: keyOf(row), first: <span className="font-mono">{row.parcelIdentifier}</span>, second: [row.shipmentRequestId ? shipmentDisplayNoOf({ ...row, shipmentRequestId: row.shipmentRequestId }) : '', `包裹 ${parcelNoOf(row.parcelId)}`].filter(Boolean).join(' · '), numbers: [row.parcelIdentifier ?? '', parcelNoOf(row.parcelId), row.documentNumber ?? ''].filter(Boolean) }))} chosen={picked} issue={say(missing.labels, '至少勾一张')} onChange={setChosen} /> : null}
          {labels.body?.more ? <Hint>没上清单的太多，只列了最近的 {rows.length} 张；先做这一张，剩下的再做一张。</Hint> : null}
          <div className="grid grid-cols-2 gap-3">
            <Slot label="哪天交" must issue={say(missing.date, '填交接日期')}>
              <input type="date" className={inputClass} value={handoverDate} data-wrong={say(missing.date, '') === undefined ? undefined : ''} onChange={(event) => setHandoverDate(event.target.value)} />
            </Slot>
            {box('交到哪个邮编', entryPostalCode, setEntry, say(missing.entry, '填交货点的邮编'))}
          </div>
          <Slot label="从哪里发" as="div">
            {last && !origin ? <Hint>照这个账号的上一张带出来的。</Hint> : null}
            <span className="mt-1 grid grid-cols-2 gap-3">
              {box('街道地址', from.street, (street) => setOrigin({ ...from, street }), say(missing.street, '填街道地址'))}
              {box('城市', from.city, (city) => setOrigin({ ...from, city }), say(missing.city, '填城市'))}
              {box('州、省', from.region, (region) => setOrigin({ ...from, region }), undefined, '可空')}
              {box('邮编', from.postalCode, (postalCode) => setOrigin({ ...from, postalCode }), say(missing.postal, '填邮编'))}
            </span>
          </Slot>
        </>
      )}
    </FormFrame>
  );
}

function SendManifest({ manifest, names, onDirty, onClose, onDone }: { manifest: LabelManifestRow } & LabelFormProps) {
  const write = useShipmentWrite({ unsaved: false, onDirty, onDone });
  const jobs = [manifestDispatchJob(manifest)];
  return (
    <FormFrame icon={Send} title="把清单发往渠道" intro={`${manifest.manifest} · ${names.party(manifest.serviceProvider)}`} write={{ ...write, doing: '正在等渠道答复…' }} submit={allSettled(jobs, write.results) ? null : '发往渠道'} onSubmit={() => void write.write(false, jobs)} onClose={onClose}>
      <p className="type-body leading-6 text-idpxyz-text">
        由系统把清单上的 {manifest.entries.length} 张面单交给渠道，收下了直接记上清单号，清单文件也一并存下。
      </p>
    </FormFrame>
  );
}

function ManifestResultForm({ manifest, names, onDirty, onClose, onDone }: { manifest: LabelManifestRow } & LabelFormProps) {
  const [verdict, setVerdict] = useState<'yes' | 'no'>('yes');
  const [word, setWord] = useState({ yes: '', no: '' });
  const [original, setOriginal] = useState('');
  const [observedAt, setObservedAt] = useState('');
  const [files, setFiles] = useState<FileDraft[]>([]);
  const write = useShipmentWrite({ unsaved: !!word.yes || !!word.no || !!original || !!observedAt || files.length > 0, onDirty, onDone });
  const accepted = verdict === 'yes';
  const when = momentIssue(observedAt, nowIs(), manifest.submittedAt);
  const file = files[0];
  const wrong = !word[verdict].trim() || !original.trim() || !!when || (accepted && !!file && !!fileIssue(file));
  return (
    <FormFrame icon={ClipboardCheck} title="录清单结果" intro={`${manifest.manifest} · ${names.party(manifest.serviceProvider)} · ${manifest.entries.length} 张面单`} write={write} submit="登记结果" onSubmit={() => void write.write(wrong, [manifestResultJob(manifest, { accepted, word: word[verdict], observedAt, original, file: file ?? null })])} onClose={onClose}>
      <Slot label="渠道收了没有" as="div">
        <Choice label="渠道收了没有" value={verdict} options={[{ value: 'yes', label: '收下了' }, { value: 'no', label: '没收' }]} onChange={setVerdict} />
      </Slot>
      <Line label={accepted ? '渠道给的清单号' : '渠道没收的原因'} value={word[verdict]} issue={write.tried && !word[verdict].trim() ? (accepted ? '填清单号' : '写没收的原因') : undefined} hint={accepted ? '有结果以后不能再改，照回执填准。' : '有结果以后不能再改。上面的面单可以另做一张清单。'} onChange={(next) => setWord({ ...word, [verdict]: next })} />
      <Line label="凭什么录的" value={original} placeholder="渠道回执或邮件的存档编号" issue={write.tried && !original.trim() ? '写凭的是哪份回执' : undefined} onChange={setOriginal} />
      {accepted ? <FileField label="清单文件" files={files} parcels={[{ parcel: manifest.manifest, numbers: [] }]} tried={write.tried} onChange={(next) => setFiles(next.slice(-1))} /> : null}
      <MomentField label="渠道什么时候给的结果" value={observedAt} issue={write.tried ? when : undefined} onChange={setObservedAt} />
    </FormFrame>
  );
}
