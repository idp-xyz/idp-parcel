import { useTabViewState } from '../../templates/workspace-view-state';
import { useApprovalEntry } from '../use-operator-grants';
import { useEffect, useState } from 'react';
import { Button, Textarea } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { EmptyState, OperatorRefusalNote } from '../../components/states';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import type { RegistrationResponseBody } from '../../components/registration';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { operatorLabel } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { fieldLabel, selectClass } from '../party/PublicationFormFields';
import { problemNote } from './presentation';
import {
  catalogueDraftProblems,
  catalogueKindLabels,
  catalogueOriginLabels,
  cataloguePayloadOf,
  catalogueRegistrationOutcomeLabels,
  catalogueReviewOutcomeLabels,
  catalogueReviewStatus,
  correctionDraftOf,
  emptyCatalogueDraft,
  listReferenceCatalogues,
  registerReferenceCatalogue,
  reviewReferenceCatalogue,
  type CatalogueDraft,
  type ReferenceCatalogueListBody,
  type ReferenceCatalogueRecord,
} from './reference-catalogues';

const inputClass = selectClass;

/**
 * 「分区与偏远表」签：登过的各版目录、登一版新的、复核一版。登记需要业务配置管理，复核按租户的参考复核规则判断
 * （登记的人能不能自己复核），那条规则在「设置 › 审批规则 › 计价基础数据」里登。
 */
export function ReferenceCataloguesPanel({ mayWrite }: { mayWrite: boolean }) {
  const [answer, setAnswer] = useState<ApiResult<ReferenceCatalogueListBody> | null>(null);
  const [openKey, setOpenKey] = useTabViewState<string | null>('ReferenceCataloguesPanel.openKey', null);
  const [draft, setDraft] = useState<CatalogueDraft | null>(null);
  const load = () => {
    setAnswer(null);
    void listReferenceCatalogues().then(setAnswer);
  };
  useEffect(load, []);
  const keyOf = (record: ReferenceCatalogueRecord) => `${record.catalogueId}@${record.catalogueVersion}`;

  return (
    <div className="flex-1 overflow-auto p-4">
      <div className="mx-auto flex max-w-5xl flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <p className="flex-1 type-body text-idpxyz-textMuted">
            承运商公布的分区表与偏远档位表，按版本登记，复核通过后参与计价。价卡在「参考数据」那一步按目录编号用它们。
          </p>
          <Button variant="outline" onClick={load}>
            刷新
          </Button>
          {mayWrite ? (
            <Button variant="default" className={primaryActionClass} onClick={() => setDraft(emptyCatalogueDraft)}>
              登记目录
            </Button>
          ) : null}
        </div>
        {draft !== null ? (
          <RegistrationForm
            initial={draft}
            onClose={() => setDraft(null)}
            onRegistered={() => {
              setDraft(null);
              load();
            }}
          />
        ) : null}
        {answer === null ? (
          <p className="type-body text-idpxyz-textMuted">正在读取…</p>
        ) : answer.kind !== 'outcome' ? (
          answer.kind === 'loginRequired' || answer.kind === 'notGranted' ? (
            <OperatorRefusalNote kind={answer.kind} what="查看分区与偏远表" />
          ) : (
            <p className="type-body text-idpxyz-danger">这会儿没读到目录。</p>
          )
        ) : answer.body.catalogues.length === 0 ? (
          <EmptyState
            compact
            title="还没有登记分区表或偏远档位表"
            description="登记并复核承运商的原表后，价卡可以引用这些目录。"
            action={mayWrite && !draft && (
              <Button type="button" size="sm" variant="outline" className="type-body" onClick={() => setDraft(emptyCatalogueDraft)}>
                登记目录
              </Button>
            )}
          />
        ) : (
          <table className="w-full type-body">
            <thead className="text-left text-idpxyz-textMuted">
              <tr>
                <th className="py-1 pr-3 font-normal">目录</th>
                <th className="py-1 pr-3 font-normal">种类</th>
                <th className="py-1 pr-3 font-normal">始发地</th>
                <th className="py-1 pr-3 font-normal">条目</th>
                <th className="py-1 pr-3 font-normal">生效</th>
                <th className="py-1 pr-3 font-normal">状态</th>
              </tr>
            </thead>
            <tbody>
              {answer.body.catalogues.map((record) => {
                const key = keyOf(record);
                const status = catalogueReviewStatus(record);
                return (
                  <CatalogueRow
                    key={key}
                    record={record}
                    status={status}
                    open={openKey === key}
                    mayWrite={mayWrite}
                    onToggle={() => setOpenKey(openKey === key ? null : key)}
                    onCorrect={() => setDraft(correctionDraftOf(record))}
                    onReviewed={load}
                  />
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function CatalogueRow({
  record,
  status,
  open,
  mayWrite,
  onToggle,
  onCorrect,
  onReviewed,
}: {
  record: ReferenceCatalogueRecord;
  status: ReturnType<typeof catalogueReviewStatus>;
  open: boolean;
  mayWrite: boolean;
  onToggle: () => void;
  onCorrect: () => void;
  onReviewed: () => void;
}) {
  const origin =
    record.origin.scope === 'POSTAL_PREFIXES' ? `始发 ${(record.origin.prefixes ?? []).join('、')}` : catalogueOriginLabels.INDEPENDENT;
  return (
    <>
      <tr className="cursor-pointer border-t border-idpxyz-border hover:bg-idpxyz-inputBg" onClick={onToggle}>
        <td className="py-1.5 pr-3">
          <div className="font-medium text-[color:var(--ds-text-link-hover)]">{record.catalogueId}</div>
          <div className="type-caption text-idpxyz-breadcrumb">版本 {record.catalogueVersion}</div>
        </td>
        <td className="py-1.5 pr-3">{catalogueKindLabels[record.kind] ?? record.kind}</td>
        <td className="py-1.5 pr-3">{origin}</td>
        <td className="py-1.5 pr-3">
          {record.entries.length} 条（前缀 {record.prefixLength} 位）
        </td>
        <td className="py-1.5 pr-3">
          {formatInstant(record.effectiveFrom)}
          {record.effectiveTo ? ` 至 ${formatInstant(record.effectiveTo)}` : ' 起'}
        </td>
        <td className="py-1.5 pr-3">
          <StatusPill label={status.label} tone={status.tone} />
        </td>
      </tr>
      {open ? (
        <tr>
          <td colSpan={6} className="pb-3">
            <CatalogueDetail record={record} mayWrite={mayWrite} onCorrect={onCorrect} onReviewed={onReviewed} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function CatalogueDetail({
  record,
  mayWrite,
  onCorrect,
  onReviewed,
}: {
  record: ReferenceCatalogueRecord;
  mayWrite: boolean;
  onCorrect: () => void;
  onReviewed: () => void;
}) {
  const names = useOperatorNames();
  const mayReview = useApprovalEntry('/pricing-reference-catalogue-reviews');
  return (
    <div className="flex flex-col gap-3 rounded border border-idpxyz-border bg-idpxyz-bg p-3">
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 type-body">
        <dt className="text-idpxyz-textMuted">来源</dt>
        <dd>{record.sourceIdentifier}</dd>
        <dt className="text-idpxyz-textMuted">登记人</dt>
        <dd>
          {operatorLabel(record.registrant, names)}，{formatInstant(record.registeredAt)}
        </dd>
        {record.priorVersion ? (
          <>
            <dt className="text-idpxyz-textMuted">更正</dt>
            <dd>
              更正版本 {record.priorVersion}：{record.correctionBasis}
            </dd>
          </>
        ) : null}
        <dt className="text-idpxyz-textMuted">复核</dt>
        <dd>
          {record.lastReview
            ? `${record.lastReview.decision === 'APPROVED' ? '通过' : '退回'}（${operatorLabel(record.lastReview.reviewer, names)}，${formatInstant(record.lastReview.reviewedAt)}）：${record.lastReview.basis}`
            : '还没有人复核'}
          {record.reviewCount > 1 ? `；共 ${record.reviewCount} 条复核，其中通过 ${record.approvedReviewCount} 条` : ''}
        </dd>
      </dl>
      <div className="max-h-64 overflow-auto rounded border border-idpxyz-border">
        <table className="w-full type-body">
          <thead className="sticky top-0 bg-idpxyz-inputBg text-left text-idpxyz-textMuted">
            <tr>
              <th className="px-2 py-1 font-normal">目的邮编前缀</th>
              <th className="px-2 py-1 font-normal">{record.kind === 'REMOTE_TIER' ? '偏远档位' : '分区'}</th>
            </tr>
          </thead>
          <tbody>
            {record.entries.map((entry) => (
              <tr key={entry.prefix} className="border-t border-idpxyz-border">
                <td className="px-2 py-0.5 font-mono">{entry.prefix}</td>
                <td className="px-2 py-0.5">{entry.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {mayReview && <ReviewForm record={record} onReviewed={onReviewed} />}
      {mayWrite ? (
        <div className="flex flex-col gap-3">
          <div>
            <Button variant="outline" size="sm" onClick={onCorrect}>
              更正此版本
            </Button>
          </div>
        </div>
      ) : null}
      <TechnicalDetails
        rows={[
          { label: '内容摘要', value: record.contentDigest },
          { label: '登记人', value: record.registrant },
          { label: '接口', value: 'GET /pricing-reference-catalogues' },
        ]}
      />
    </div>
  );
}

function ReviewForm({ record, onReviewed }: { record: ReferenceCatalogueRecord; onReviewed: () => void }) {
  const [decision, setDecision] = useState<'APPROVED' | 'RETURNED' | null>(null);
  const [basis, setBasis] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<RegistrationResponseBody> | null>(null);
  const send = () => {
    if (decision === null || basis.trim() === '') return;
    setBusy(true);
    void reviewReferenceCatalogue({
      catalogueId: record.catalogueId,
      catalogueVersion: record.catalogueVersion,
      decision,
      basis: basis.trim(),
    }).then((next) => {
      setBusy(false);
      setAnswer(next);
      if (next.kind === 'outcome' && next.body.outcome === 'RECORDED') onReviewed();
    });
  };
  return (
    <div className="flex flex-col gap-2 rounded border border-idpxyz-border p-3">
      <p className="type-body text-idpxyz-textMuted">
        复核：对着承运商的原表逐条核对上面的映射。通过后这一版参与计价；退回后登记人要更正再登一版。复核只另记一条结论，不改登记的映射。
      </p>
      <div className="flex items-center gap-2">
        <span className="type-body text-idpxyz-textMuted">结论</span>
        <Button variant={decision === 'APPROVED' ? 'default' : 'outline'} size="sm" onClick={() => setDecision('APPROVED')}>
          通过
        </Button>
        <Button variant={decision === 'RETURNED' ? 'default' : 'outline'} size="sm" onClick={() => setDecision('RETURNED')}>
          退回
        </Button>
      </div>
      <Textarea
        aria-label="复核理由"
        value={basis}
        onChange={(event) => setBasis(event.target.value)}
        placeholder="理由（必填）：例如「已与承运商原表逐条核对一致」"
        rows={2}
        className="type-body"
      />
      <div className="flex items-center gap-3">
        <Button
          variant="default"
          size="sm"
          className={primaryActionClass}
          disabled={decision === null || basis.trim() === '' || busy}
          onClick={send}
        >
          {busy ? '提交中…' : '提交复核结论'}
        </Button>
        {answer ? <AnswerNote answer={answer} labels={catalogueReviewOutcomeLabels} what="复核" /> : null}
      </div>
    </div>
  );
}

function RegistrationForm({
  initial,
  onClose,
  onRegistered,
}: {
  initial: CatalogueDraft;
  onClose: () => void;
  onRegistered: () => void;
}) {
  const [draft, setDraft] = useState<CatalogueDraft>(initial);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<RegistrationResponseBody> | null>(null);
  useEffect(() => setDraft(initial), [initial]);
  const problems = catalogueDraftProblems(draft);
  const set = (field: keyof CatalogueDraft) => (value: string) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setAnswer(null);
  };
  const submit = () => {
    if (problems.length > 0 || busy) return;
    setBusy(true);
    void registerReferenceCatalogue(cataloguePayloadOf(draft)).then((next) => {
      setBusy(false);
      setAnswer(next);
      if (next.kind === 'outcome' && next.body.outcome === 'RECORDED') onRegistered();
    });
  };
  const text = (label: string, field: keyof CatalogueDraft, placeholder = '') => (
    <label className="flex flex-col">
      <span className={fieldLabel}>{label}</span>
      <input className={inputClass} value={draft[field]} placeholder={placeholder} onChange={(event) => set(field)(event.target.value)} />
    </label>
  );

  return (
    <section className="flex flex-col gap-3 rounded border border-idpxyz-border bg-idpxyz-bg p-4" aria-label="登记目录">
      <h2 className="type-value font-medium text-idpxyz-textBright">{initial.priorVersion ? '更正目录（登一个新版本）' : '登记目录'}</h2>
      <div className="grid grid-cols-2 gap-3">
        {text('目录编号 *', 'catalogueId')}
        {text('版本 *', 'catalogueVersion')}
        <label className="flex flex-col">
          <span className={fieldLabel}>种类 *</span>
          <select className={selectClass} value={draft.kind} onChange={(event) => set('kind')(event.target.value)}>
            <option value="">请选择</option>
            {Object.entries(catalogueKindLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {text('来源 *', 'sourceIdentifier', '承运商原表的名称或编号')}
        <label className="flex flex-col">
          <span className={fieldLabel}>始发地范围 *</span>
          <select className={selectClass} value={draft.originScope} onChange={(event) => set('originScope')(event.target.value)}>
            <option value="">请选择</option>
            {Object.entries(catalogueOriginLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {draft.originScope === 'POSTAL_PREFIXES' ? text('始发邮编前缀 *', 'originPrefixes', '多个用逗号分开') : <span />}
        {text('前缀位数 *', 'prefixLength', '如 3')}
        <span />
        {text('生效日期 *', 'effectiveFrom', '如 2026-12-01')}
        {text('截止日期', 'effectiveTo', '不填即一直有效')}
        {initial.priorVersion ? (
          <>
            {text('被更正的版本', 'priorVersion')}
            {text('更正理由', 'correctionBasis')}
          </>
        ) : null}
      </div>
      <label className="flex flex-col">
        <span className={fieldLabel}>映射 *（每行一条「目的邮编前缀,取值」，可以直接从表格里粘贴两列）</span>
        <Textarea
          aria-label="映射"
          value={draft.entriesText}
          onChange={(event) => set('entriesText')(event.target.value)}
          rows={10}
          className="font-mono type-body"
        />
      </label>
      {problems.length > 0 ? (
        <ul className="ml-4 list-disc type-body text-idpxyz-textMuted">
          {problems.slice(0, 6).map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center gap-3">
        <Button variant="default" className={primaryActionClass} disabled={problems.length > 0 || busy} onClick={submit}>
          {busy ? '登记中…' : '登记'}
        </Button>
        <Button variant="outline" onClick={onClose}>
          收起
        </Button>
        {answer ? <AnswerNote answer={answer} labels={catalogueRegistrationOutcomeLabels} what="登记" /> : null}
      </div>
    </section>
  );
}

function AnswerNote({
  answer,
  labels,
  what,
}: {
  answer: ApiResult<RegistrationResponseBody>;
  labels: Readonly<Record<string, string>>;
  what: string;
}) {
  switch (answer.kind) {
    case 'outcome':
      return <p className="type-body text-idpxyz-text">{labels[answer.body.outcome] ?? answer.body.outcome}</p>;
    case 'loginRequired':
    case 'notGranted':
      return <OperatorRefusalNote kind={answer.kind} what={what} />;
    case 'callerProblem':
      return (
        <p className="type-body text-idpxyz-danger">
          没有{what}：{problemNote(answer.code)}
          {answer.detail ? `（${answer.detail}）` : ''}
        </p>
      );
    case 'unconfigured':
      return <p className="type-body text-idpxyz-danger">访问通道尚未配置，没有{what}。</p>;
    case 'noAnswer':
      return <p className="type-body text-idpxyz-danger">这次没处理完，{what}了没有还不确定；稍后刷新确认。</p>;
    default:
      return <p className="type-body text-idpxyz-danger">连不上系统，没有{what}。</p>;
  }
}
