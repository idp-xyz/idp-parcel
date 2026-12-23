// 「分区与偏远表」：承运商公布的收件邮编对照表。登一版、换个人对着原表复核，通过了价卡才查得到分区。
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { MapPinned, PencilLine } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import type { RegistrationResponseBody } from '../../components/registration';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { moduleInfoById } from '../../navigation';
import { WorkbenchPageTemplate, type WorkbenchColumn, type WorkbenchHeadParts } from '../../templates';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState } from '../catalogue-view';
import { formatInstant } from '../moment';
import { DayPair } from '../party/DayPair';
import { DetailRow } from '../party/detail-primitives';
import { inputClass, Sheet } from '../party/party-workspace-parts';
import { Footer, Hint, Slot } from '../party/PublicationRun';
import { registrationGroup } from '../party/unsaved-guard';
import { useSheetForm } from '../party/WorkspaceFrame';
import { useApprovalEntry } from '../use-operator-grants';
import { problemNote } from './presentation';
import { readTextFile } from './file-text';
import {
  catalogueDraftIssues,
  catalogueKindLabels,
  catalogueOriginLabels,
  cataloguePayloadOf,
  cataloguePeriod,
  catalogueRegistrationOutcomeLabels,
  catalogueReviewOutcomeLabels,
  catalogueReviewStatus,
  catalogueUse,
  entryChanges,
  parseCatalogueEntries,
  registerReferenceCatalogue,
  reviewReferenceCatalogue,
  type CatalogueDraft,
  type ReferenceCatalogueListBody,
  type ReferenceCatalogueRecord,
} from './reference-catalogues';

export const zoneKey = (r: Pick<ReferenceCatalogueRecord, 'catalogueId' | 'catalogueVersion'>) => `zone:${r.catalogueId}@${r.catalogueVersion}`;
const valueWord = (kind: string) => (kind === 'REMOTE_TIER' ? '偏远档位' : '分区');
const originText = (r: ReferenceCatalogueRecord) => (r.origin.scope === 'POSTAL_PREFIXES' ? `从 ${(r.origin.prefixes ?? []).join('、')} 发出的` : catalogueOriginLabels.INDEPENDENT);

/** 答复里没办成的那一句；办成了是空串。 */
function issueOf(answer: ApiResult<RegistrationResponseBody>, labels: Readonly<Record<string, string>>, done: readonly string[], what: string): string {
  switch (answer.kind) {
    case 'outcome':
      return done.includes(answer.body.outcome) ? '' : (labels[answer.body.outcome] ?? answer.body.outcome);
    case 'callerProblem':
      return `没有${what}：${problemNote(answer.code)}${answer.detail ? `（${answer.detail}）` : ''}`;
    case 'loginRequired':
      return '登录过期了，请重新登录再办。';
    case 'notGranted':
      return `你的账号没有${what}的权限，请找管理员。`;
    case 'unconfigured':
      return `系统还没接通，没有${what}。`;
    case 'noAnswer':
      return `这次没处理完，${what}了没有还不确定；刷新看一眼再决定要不要重来。`;
    default:
      return `连不上系统，没有${what}。`;
  }
}

const columns: WorkbenchColumn<ReferenceCatalogueRecord>[] = [
  {
    key: 'catalogue',
    header: '哪张表',
    render: (r) => (
      <div className="min-w-36">
        <div className="break-all font-medium text-idpxyz-textBright">{r.catalogueId}</div>
        <div className="mt-0.5 type-body text-idpxyz-breadcrumb">{r.catalogueVersion}</div>
      </div>
    ),
  },
  { key: 'kind', header: '种类', render: (r) => catalogueKindLabels[r.kind] ?? r.kind },
  { key: 'origin', header: '从哪里发出的适用', hideWhenDetailOpen: true, render: originText },
  { key: 'entries', header: '邮编', render: (r) => `${r.entries.length} 条` },
  { key: 'effective', header: '有效期', hideWhenDetailOpen: true, render: cataloguePeriod },
  {
    key: 'status',
    header: '状态',
    render: (r) => {
      const status = catalogueReviewStatus(r);
      return <StatusPill label={status.label} tone={status.tone} />;
    },
  },
];

export function ZoneTableRegister({
  rows,
  all,
  answer,
  reload,
  search,
  onSearch,
  aside,
  selected,
  frame,
  onOpen,
  onNew,
}: {
  rows: readonly ReferenceCatalogueRecord[];
  /** 没筛以前一共几版。 */
  all: number;
  answer: ApiResult<ReferenceCatalogueListBody> | null;
  reload: () => void;
  search: string;
  onSearch: (search: string) => void;
  aside: boolean;
  selected: string | null;
  frame: (parts: WorkbenchHeadParts) => ReactNode;
  onOpen: (key: string | null) => void;
  onNew?: () => void;
}) {
  return (
    <WorkbenchPageTemplate<ReferenceCatalogueRecord>
      title="分区与偏远表"
      viewStateKey="price-card-catalog.zones"
      head={frame}
      onRefresh={reload}
      refreshing={answer === null}
      search={{ value: search, onChange: onSearch, placeholder: '表的编号或原表名称' }}
      columns={columns}
      rows={rows as ReferenceCatalogueRecord[]}
      rowKey={zoneKey}
      aside={aside}
      selectedKey={selected}
      onSelect={onOpen}
      renderDetail={() => null}
      noMatchText="没有匹配的对照表"
      onClearFilters={() => onSearch('')}
      viewState={catalogueViewState(answer, all, reload, {
        module: moduleInfoById['price-card-catalog'],
        endpoint: 'GET /pricing-reference-catalogues',
        emptyTitle: '还没有登记分区表或偏远表',
        emptyDescription: `价卡按收件邮编分区收费的，要先登承运商的邮编对照表，换人复核通过才查得到分区。${onNew ? '在 Excel 里复制两列粘进来，或把 CSV 拖进页面。' : ''}`,
        emptyAction: onNew ? { label: '登记第一张', onClick: onNew } : undefined,
      })}
    />
  );
}

/** 一版对照表：先看复核到哪一步、和更正前差在哪，再往下查邮编。复核就在栏底。 */
export function ZoneTableSheet({
  record,
  prior,
  person,
  mayWrite,
  onCorrect,
  onDirty,
  onClose,
}: {
  record: ReferenceCatalogueRecord;
  /** 它更正的那一版。 */
  prior?: ReferenceCatalogueRecord;
  person: (reference: string) => string;
  mayWrite: boolean;
  onCorrect: () => void;
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
}) {
  const { addToast } = useToast();
  const mayReview = useApprovalEntry('/pricing-reference-catalogue-reviews');
  const [phrase, setPhrase] = useState('');
  const [reviewing, setReviewing] = useState<'APPROVED' | 'RETURNED' | null>(null);
  const [basis, setBasis] = useState('');
  const [busy, setBusy] = useState(false);
  const [alarm, setAlarm] = useState('');
  const { form, live, finish } = useSheetForm(registrationGroup('zone-table-review'), { unsaved: basis.trim() !== '', running: busy, onDirty });
  const status = catalogueReviewStatus(record);
  const changes = useMemo(() => (prior ? entryChanges(prior.entries, record.entries) : null), [prior, record]);
  const shown = record.entries.filter((e) => !phrase.trim() || phrase.trim().startsWith(e.prefix) || e.prefix.startsWith(phrase.trim()) || e.value === phrase.trim());
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!reviewing || !basis.trim() || busy) return;
    setBusy(true);
    setAlarm('');
    const answer = await reviewReferenceCatalogue({ catalogueId: record.catalogueId, catalogueVersion: record.catalogueVersion, decision: reviewing, basis: basis.trim() });
    if (!live.current) return;
    setBusy(false);
    const issue = issueOf(answer, catalogueReviewOutcomeLabels, ['RECORDED', 'ALREADY_RECORDED'], '复核');
    if (issue) return setAlarm(issue);
    addToast({ type: 'success', title: `${record.catalogueId} ${record.catalogueVersion} ${reviewing === 'APPROVED' ? '复核通过了' : '退回了'}`, message: reviewing === 'APPROVED' ? '价卡从现在起按它查分区' : '登记的人更正后再登一版' });
    finish();
    setBasis('');
    setReviewing(null);
  };
  return (
    <>
      <Sheet
        icon={MapPinned}
        title={record.catalogueId}
        intro={
          <span className="flex flex-wrap items-center gap-2">
            {record.catalogueVersion}
            <StatusPill label={status.label} tone={status.tone} />
          </span>
        }
        onClose={onClose}
      >
        <div className="space-y-5 pb-5">
          <p className="type-body text-idpxyz-text">{catalogueUse(record)}</p>
          <dl className="rounded-lg border border-idpxyz-border px-3" aria-label="这张表">
            <DetailRow label="种类">{catalogueKindLabels[record.kind] ?? record.kind}</DetailRow>
            <DetailRow label="照哪份原表">{record.sourceIdentifier}</DetailRow>
            <DetailRow label="哪里发出">{originText(record)}</DetailRow>
            <DetailRow label="有效期">{cataloguePeriod(record)}</DetailRow>
            <DetailRow label="登记">
              {person(record.registrant)}，{formatInstant(record.registeredAt)}
            </DetailRow>
            {record.priorVersion ? (
              <DetailRow label="更正">
                更正 {record.priorVersion}：{record.correctionBasis}
              </DetailRow>
            ) : null}
            {record.lastReview ? (
              <DetailRow label="复核">
                {record.lastReview.decision === 'APPROVED' ? '通过' : '退回'}：{record.lastReview.basis}
                <span className="block type-caption text-idpxyz-breadcrumb">
                  {person(record.lastReview.reviewer)}，{formatInstant(record.lastReview.reviewedAt)}
                  {record.reviewCount > 1 ? `；前后复核过 ${record.reviewCount} 次，通过 ${record.approvedReviewCount} 次` : ''}
                </span>
              </DetailRow>
            ) : null}
          </dl>
          {changes ? (
            <section aria-label="和更正前比" className="space-y-2">
              <p role="status" className="type-body text-idpxyz-text">
                {changes.length ? `和 ${prior!.catalogueVersion} 比，改了 ${changes.length} 条邮编：` : `邮编和 ${prior!.catalogueVersion} 一样。`}
              </p>
              {changes.length ? (
                <dl className="max-h-56 overflow-auto rounded-lg border border-[color:var(--ds-status-warning-border)] px-3">
                  {changes.map((c) => (
                    <DetailRow key={c.prefix} label={c.prefix}>
                      {c.now ?? '去掉了'}
                      <span className="ml-2 text-[color:var(--ds-status-warning-fg)]">{c.was ? `原来 ${c.was}` : '新加的'}</span>
                    </DetailRow>
                  ))}
                </dl>
              ) : null}
            </section>
          ) : null}
          <section aria-label="邮编对照" className="space-y-2">
            <input className={inputClass} value={phrase} aria-label="查邮编" placeholder={`填一个收件邮编，看它落在哪个${valueWord(record.kind)}`} onChange={(e) => setPhrase(e.target.value)} />
            <div className="max-h-72 overflow-auto rounded-lg border border-idpxyz-border">
              <table className="w-full type-body">
                <thead className="sticky top-0 bg-idpxyz-sidebar text-left text-idpxyz-breadcrumb">
                  <tr>
                    <th className="px-3 py-1.5 font-normal">收件邮编开头 {record.prefixLength} 位</th>
                    <th className="px-3 py-1.5 font-normal">{valueWord(record.kind)}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((e) => (
                    <tr key={e.prefix} className="border-t border-idpxyz-border">
                      <td className="px-3 py-1 font-mono">{e.prefix}</td>
                      <td className="px-3 py-1">{e.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {shown.length ? null : <p className="px-3 py-2 type-body text-idpxyz-breadcrumb">表里没有这个邮编，按它算价会算不出来。</p>}
            </div>
          </section>
          <TechnicalDetails
            rows={[
              { label: '内容摘要', value: record.contentDigest },
              { label: '登记人', value: record.registrant },
            ]}
          />
        </div>
      </Sheet>
      {mayReview || mayWrite ? (
        <form ref={form} className="shrink-0 space-y-2 border-t border-idpxyz-border px-5 py-3" onSubmit={(e) => void send(e)}>
          {alarm ? (
            <p role="alert" className="type-body text-idpxyz-danger">
              {alarm}
            </p>
          ) : null}
          {reviewing ? (
            <>
              <textarea
                autoFocus
                rows={2}
                aria-label={reviewing === 'APPROVED' ? '核对结果' : '退回原因'}
                placeholder={reviewing === 'APPROVED' ? '怎么核对的，如「和承运商原表逐条对过」' : '哪里和原表对不上，写给登记的人看'}
                className={inputClass.replace('h-8 ', 'py-1.5 leading-5 ')}
                value={basis}
                onChange={(e) => setBasis(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  setReviewing(null);
                }}
              />
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setReviewing(null);
                    setBasis('');
                    setAlarm('');
                  }}
                >
                  取消
                </Button>
                <Button type="submit" variant="default" size="sm" className={primaryActionClass} disabled={busy || !basis.trim()}>
                  {busy ? '提交中…' : reviewing === 'APPROVED' ? '确认通过' : '确认退回'}
                </Button>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-2">
              {mayWrite ? (
                <Button type="button" variant="outline" size="sm" className="mr-auto" title="照这一版带出来，改好登成新的一版" onClick={onCorrect}>
                  更正
                </Button>
              ) : null}
              {mayReview ? (
                <>
                  <Button type="button" variant="outline" size="sm" onClick={() => setReviewing('RETURNED')}>
                    退回
                  </Button>
                  {record.lastReview?.decision === 'APPROVED' ? null : (
                    <Button type="button" variant="default" size="sm" className={primaryActionClass} onClick={() => setReviewing('APPROVED')}>
                      复核通过
                    </Button>
                  )}
                </>
              ) : null}
            </div>
          )}
        </form>
      ) : null}
    </>
  );
}

/** 登一版对照表：从 Excel 里复制两列粘进来，或把 CSV 拖进来。更正是照原来那一版带出来改，登成新的一版。 */
export function ZoneTableForm({
  initial,
  file,
  onDirty,
  onClose,
  onDone,
}: {
  initial: CatalogueDraft;
  /** 拖到页面上的那一份文字表格。 */
  file?: File;
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  onDone: (key: string) => void;
}) {
  const { addToast } = useToast();
  const [draft, setDraft] = useState(initial);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [alarm, setAlarm] = useState('');
  const correcting = initial.priorVersion !== '';
  const { form, live, point, finish } = useSheetForm(registrationGroup('zone-table'), { unsaved: JSON.stringify(draft) !== JSON.stringify(initial), running: busy, onDirty });
  const patch = (change: Partial<CatalogueDraft>) => {
    setAlarm('');
    setDraft((now) => ({ ...now, ...change }));
  };
  const take = async (from?: File | null) => {
    if (!from) return;
    if (/\.xlsx?$/i.test(from.name)) return addToast({ type: 'info', title: '这里不读 Excel 文件', message: '在 Excel 里选中邮编和分区两列，复制过来粘贴；或另存成 CSV 再拖进来' });
    const text = await readTextFile(from);
    if (text === null) return addToast({ type: 'info', title: '这个文件读不出来', message: '在 Excel 里选中邮编和分区两列，复制过来粘贴' });
    patch({ entriesText: text, ...(draft.sourceIdentifier ? {} : { sourceIdentifier: from.name.replace(/\.[^.]+$/, '') }) });
  };
  const takeRef = useRef(take);
  takeRef.current = take;
  useEffect(() => void takeRef.current(file), [file]);
  // 位数照粘进来的头一行认，人不用数；认错了改得动。
  const guessed = useMemo(() => {
    const first = parseCatalogueEntries(draft.entriesText, null).entries[0];
    return first ? String(first.prefix.length) : '';
  }, [draft.entriesText]);
  const filled = { ...draft, prefixLength: draft.prefixLength || guessed };
  const parsed = useMemo(() => parseCatalogueEntries(filled.entriesText, Number(filled.prefixLength) || null), [filled.entriesText, filled.prefixLength]);
  const issues = catalogueDraftIssues(filled);
  const shown = tried ? issues : {};
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setTried(true);
    if (Object.keys(issues).length) return point();
    setBusy(true);
    const answer = await registerReferenceCatalogue(cataloguePayloadOf(filled));
    if (!live.current) return;
    setBusy(false);
    const issue = issueOf(answer, catalogueRegistrationOutcomeLabels, ['RECORDED', 'ALREADY_REGISTERED'], '登记');
    if (issue) return setAlarm(issue);
    addToast({ type: 'success', title: `${filled.catalogueId.trim()} ${filled.catalogueVersion.trim()} 登记好了`, message: '换一位同事对着原表复核，通过了才参与算价' });
    finish();
    onDone(zoneKey({ catalogueId: filled.catalogueId.trim(), catalogueVersion: filled.catalogueVersion.trim() }));
  };
  const choice = (field: 'kind' | 'originScope', labels: Readonly<Record<string, string>>) => (
    <select className={inputClass} value={draft[field]} data-wrong={shown[field] ? '' : undefined} onChange={(e) => patch({ [field]: e.target.value })}>
      <option value="">未选</option>
      {Object.entries(labels).map(([value, label]) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </select>
  );
  const line = (field: keyof CatalogueDraft, placeholder = '') => <input className={inputClass} value={draft[field]} placeholder={placeholder} data-wrong={shown[field] ? '' : undefined} onChange={(e) => patch({ [field]: e.target.value })} />;
  return (
    <Sheet icon={PencilLine} title={correcting ? `更正 ${initial.catalogueId}` : '登记分区或偏远表'} intro={correcting ? `照 ${initial.priorVersion} 带出来改，登成新的一版，原来那版留着` : '承运商给的邮编对照表，登好换人复核'} onClose={onClose}>
      <form ref={form} className="space-y-5" noValidate onSubmit={(e) => void submit(e)}>
        <fieldset disabled={busy} className="m-0 min-w-0 space-y-5 border-0 p-0">
          <div className="grid grid-cols-2 gap-3">
            <Slot label="表的编号" must issue={shown.catalogueId}>
              {correcting ? <input className={inputClass} value={draft.catalogueId} readOnly /> : line('catalogueId', '如 UPS-US-ZONE')}
            </Slot>
            <Slot label={correcting ? '新版本' : '版本'} must issue={shown.catalogueVersion}>
              {line('catalogueVersion', '如 2027-01')}
            </Slot>
            <Slot label="种类" must issue={shown.kind}>
              {choice('kind', catalogueKindLabels)}
            </Slot>
            <Slot label="照哪份原表" must issue={shown.sourceIdentifier}>
              {line('sourceIdentifier', '承运商原表的名称')}
            </Slot>
          </div>
          <Slot label="从哪里发出的适用" must issue={shown.originScope}>
            {choice('originScope', catalogueOriginLabels)}
          </Slot>
          {draft.originScope === 'POSTAL_PREFIXES' ? (
            <Slot label="始发邮编开头" must issue={shown.originPrefixes}>
              {line('originPrefixes', '几个用逗号隔开，如 900, 917')}
            </Slot>
          ) : null}
          <DayPair from={draft.effectiveFrom} to={draft.effectiveTo} issues={{ from: shown.effectiveFrom, to: shown.effectiveTo }} onFrom={(effectiveFrom) => patch({ effectiveFrom })} onTo={(effectiveTo) => patch({ effectiveTo })} />
          <Slot label="收件邮编和取值" must issue={shown.entriesText}>
            <textarea
              rows={9}
              aria-label="收件邮编和取值"
              placeholder={'在 Excel 里选中两列，复制过来粘贴；也可以把 CSV 拖进来\n005\t2\n006\t8'}
              className={inputClass.replace('h-8 ', 'py-1.5 leading-5 ') + ' font-mono'}
              value={draft.entriesText}
              onChange={(e) => patch({ entriesText: e.target.value })}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                if (!e.dataTransfer.files.length) return;
                e.preventDefault();
                e.stopPropagation();
                void take(e.dataTransfer.files[0]);
              }}
            />
            {parsed.entries.length ? <Hint>{`认出 ${parsed.entries.length} 条${parsed.problems.length ? `，另有 ${parsed.problems.length} 行要改` : ''}`}</Hint> : null}
          </Slot>
          <Slot label="邮编看开头几位" must issue={shown.prefixLength}>
            <input inputMode="numeric" className={inputClass} value={filled.prefixLength} data-wrong={shown.prefixLength ? '' : undefined} placeholder="粘贴以后自己认" onChange={(e) => patch({ prefixLength: e.target.value.replace(/\D/g, '') })} />
          </Slot>
          {correcting ? (
            <Slot label="为什么更正" must issue={shown.correctionBasis}>
              {line('correctionBasis', '如承运商更正通知的日期或编号')}
            </Slot>
          ) : null}
        </fieldset>
        {alarm ? (
          <p role="alert" className="type-body text-idpxyz-danger">
            {alarm}
          </p>
        ) : null}
        <Footer>
          <Button type="button" variant="outline" className="type-body" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="default" className={primaryActionClass + ' type-body'} disabled={busy}>
            {busy ? '登记中…' : '登记，等复核'}
          </Button>
        </Footer>
      </form>
    </Sheet>
  );
}
