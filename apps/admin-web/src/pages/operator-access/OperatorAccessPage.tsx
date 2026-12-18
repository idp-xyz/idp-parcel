import { useEffect, useState } from 'react';
import { ShieldX, X } from 'lucide-react';
import { Button, Dialog, DialogContent, Input } from '@idpxyz/ui-primitives';
import { WorkbenchPageTemplate, type WorkbenchColumn } from '../../templates';
import type { TemplateViewState } from '../../templates/state-slot';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { usePushedAddress } from '../../templates/use-pushed-address';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { moduleInfoById } from '../../navigation';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { accessRefusalCode, accessRefusalTitle } from '../../auth/access-refusal';
import { ensureSession } from '../../auth/oidc';
import type { ApiResult } from '../catalogue-api';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { currentDisplayTimeZone, wallTimeOf, wallTimeToRfc3339 } from '../moment';
import { useOperatorAccessGrant } from '../use-operator-grants';
import { RegisterView } from '../party/RegisterView';
import { RefText } from '../party/copy-affordance';
import { selectClass } from '../party/PublicationFormFields';
import { operatorNameOutcomeNote, operatorNamePayload, operatorNameProblem, subjectWord } from './operator-names';
import {
  listOperators,
  recordOperatorName,
  registerOperator,
  registerOperatorGrant,
  revokeOperatorGrant,
  type OperatorGrantRecord,
  type OperatorListResponseBody,
  type OperatorRecord,
  type OperatorWriteResponseBody,
} from './api';
import { createGrantNumbering, grantBasis, isGrantRecorded } from './grant-checklist';
import { GrantReasonFields } from './grant-reason-fields';
import { AdjustGrantsForm } from './adjust-grants-form';
import { ApprovalRulesView } from './ApprovalRulesView';
import { decisionBundles, operatorBrief } from './operator-brief';
import {
  faceLabel,
  grantQualifier,
  grantStandingAt,
  grantStandingLabels,
  operatorWriteOutcomeLabel,
  shortSubject,
  dataVisibilityKindLabels,
  decisionKindLabel,
  workScopeKindLabels,
  type GrantStanding,
} from './presentation';

// 主责出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['operator-access'];
const MODULE_ID = 'operator-access';
const VIEW_PARAM = 'tab';
const APPROVAL_RULES_TAB = 'approval-rules';

const standingTone: Record<GrantStanding, 'good' | 'info' | 'warn' | 'muted'> = {
  effective: 'good',
  pending: 'info',
  expired: 'muted',
  revoked: 'warn',
};

const columns: WorkbenchColumn<OperatorRecord>[] = [
  {
    key: 'name',
    header: '姓名',
    render: (row) =>
      row.name ? (
        <span className="whitespace-nowrap type-body">{row.name}</span>
      ) : (
        // 没登姓名的人只剩一截主体标识可认；前面说一声「未登姓名」，不然这一格像是坏掉的数据。
        <span className="whitespace-nowrap text-idpxyz-textMuted" title={row.subject}>
          未登姓名 · <span className="font-mono">{shortSubject(row.subject)}</span>
        </span>
      ),
  },
  {
    key: 'duty',
    header: '能做的事',
    render: (row) => <span className="type-body">{operatorBrief(row, new Date()).duty}</span>,
  },
  {
    key: 'visibility',
    header: '看得见',
    render: (row) => <span className="type-body">{operatorBrief(row, new Date()).visibility}</span>,
  },
];

/** 写口答复的一行：业务答案按代数译成中文；传输层各格照 ApiResult 的种类说续办。 */
function WriteAnswerLine({ answer }: { answer: ApiResult<OperatorWriteResponseBody> | null }) {
  if (answer === null) return null;
  switch (answer.kind) {
    case 'outcome':
      return (
        <p className={`type-body ${answer.body.outcome === 'RECORDED' ? 'text-idpxyz-text' : 'text-idpxyz-textMuted'}`}>
          {operatorWriteOutcomeLabel(answer.body.outcome)}
        </p>
      );
    case 'callerProblem':
      return <p className="type-body text-idpxyz-danger">请求的格式不对（{answer.code}）{answer.detail ? `：${answer.detail}` : ''}</p>;
    case 'notGranted':
      return <p className="type-body text-idpxyz-danger">你的账号没有操作者接入管理授予。</p>;
    case 'loginRequired':
      return <p className="type-body text-idpxyz-danger">登录已失效，请重新登录。</p>;
    case 'unconfigured':
      return <p className="type-body text-idpxyz-danger">操作者渠道尚未配置。</p>;
    default:
      return <p className="type-body text-idpxyz-danger">答案未形成，请稍后重试。</p>;
  }
}

/** 本地时刻输入：datetime-local 的值按显示时区折成 RFC3339；折不动（空或畸形）交回 null。 */
function WallTimeInput({ label, value, onChange, note }: { label: string; value: string; onChange: (value: string) => void; note?: string }) {
  return (
    <label className="flex flex-col gap-1 type-body">
      <span className="text-idpxyz-textMuted">{label}</span>
      <Input type="datetime-local" value={value} onChange={(event) => onChange(event.target.value)} className="font-mono type-body" />
      {note ? <span className="type-caption text-idpxyz-breadcrumb">{note}</span> : null}
    </label>
  );
}

function TextInput({ label, value, onChange, placeholder, mono = true }: { label: string; value: string; onChange: (value: string) => void; placeholder?: string; mono?: boolean }) {
  return (
    <label className="flex flex-col gap-1 type-body">
      <span className="text-idpxyz-textMuted">{label}</span>
      <Input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} className={mono ? 'font-mono type-body' : 'type-body'} />
    </label>
  );
}

/**
 * 「姓名」就地表单：登、改、删是同一个口，留空保存就是删掉。姓名只给人认——波次的拣货人、放波次人这些格示它；
 * 授权与「是不是同一个人」始终按主体标识判，所以这里不查重名。
 */
function NameForm({ operator, onRecorded, onClose }: { operator: OperatorRecord; onRecorded: () => void; onClose: () => void }) {
  const [draft, setDraft] = useState(operator.name ?? '');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<OperatorWriteResponseBody> | null>(null);
  const problem = operatorNameProblem(draft);
  const unchanged = draft.trim() === (operator.name ?? '');
  const submit = () => {
    if (problem !== null || unchanged) return;
    setBusy(true);
    void recordOperatorName(operatorNamePayload(operator.issuer, operator.subject, draft)).then((next) => {
      setBusy(false);
      setAnswer(next);
      if (next.kind === 'outcome' && operatorNameOutcomeNote(next.body.outcome).done) onRecorded();
    });
  };
  return (
    <section className="flex flex-col gap-3 rounded border border-idpxyz-border bg-idpxyz-inputBg p-3">
      <h3 className="type-value font-medium text-idpxyz-text">{operator.name ? '改姓名' : '登姓名'}</h3>
      <TextInput label="姓名" value={draft} onChange={setDraft} placeholder="这个人的名字" mono={false} />
      <p className="type-caption text-idpxyz-breadcrumb">
        存在本系统的库里，能查阅运营数据的人都看得到。只填名字，不填电话、证件号这些。{operator.name ? '清空再保存就是删掉。' : ''}
      </p>
      {problem ? <p className="type-body text-idpxyz-danger">{problem}</p> : null}
      {answer?.kind === 'outcome' ? (
        <p className="type-body text-idpxyz-danger">{operatorNameOutcomeNote(answer.body.outcome).text}</p>
      ) : (
        <WriteAnswerLine answer={answer} />
      )}
      <div className="flex items-center justify-end gap-2">
        <Button variant="outline" size="sm" className="type-body" onClick={onClose}>
          取消
        </Button>
        <Button variant="default" size="sm" className={`${primaryActionClass} type-body`} disabled={problem !== null || unchanged || busy} onClick={submit}>
          {/* 只有本来登着姓名、现在清空了，才是删。 */}
          {busy ? '保存中…' : operator.name && draft.trim() === '' ? '删掉姓名' : '保存姓名'}
        </Button>
      </div>
    </section>
  );
}

/**
 * 「授予」就地表单（ADR-0363 决定五）：面从读口交回的产品词表里选；运营决定要决定种类、作业事实要作业范围，别的面没有细分。
 * 编号随本次授权自动生成；授权原因由人选择。终点留空即不设终点。
 */
function GrantForm({
  operator,
  vocabulary,
  onRecorded,
  onClose,
}: {
  operator: OperatorRecord;
  vocabulary: Pick<OperatorListResponseBody, 'faces' | 'decisionKinds' | 'workScopeKinds' | 'visibilityKinds'>;
  onRecorded: () => void;
  onClose: () => void;
}) {
  const timeZone = currentDisplayTimeZone();
  const [face, setFace] = useState(vocabulary.faces[0] ?? '');
  const [decisionKind, setDecisionKind] = useState(vocabulary.decisionKinds[0] ?? '');
  const [scopeKind, setScopeKind] = useState(vocabulary.workScopeKinds[0] ?? '');
  const [scopeReference, setScopeReference] = useState('');
  const visibilityKinds = vocabulary.visibilityKinds ?? [];
  const [visibilityKind, setVisibilityKind] = useState(visibilityKinds[0] ?? '');
  const [visibilityReference, setVisibilityReference] = useState('');
  const [numberGrant] = useState(createGrantNumbering);
  const [startsAt, setStartsAt] = useState(() => wallTimeOf(new Date(), timeZone));
  const [endsAt, setEndsAt] = useState('');
  const [reason, setReason] = useState({ reason: '', note: '' });
  const basis = grantBasis(reason);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<OperatorWriteResponseBody> | null>(null);
  const startsRfc = wallTimeToRfc3339(startsAt, timeZone);
  const endsRfc = endsAt ? wallTimeToRfc3339(endsAt, timeZone) : null;
  const complete =
    basis !== '' &&
    startsRfc !== null &&
    (endsAt === '' || endsRfc !== null) &&
    (face !== 'OPERATION_DECISION' || decisionKind !== '') &&
    (face !== 'WORK_FACT_REGISTRATION' || (scopeKind !== '' && scopeReference.trim() !== '')) &&
    (face !== 'DATA_VISIBILITY' || (visibilityKind !== '' && visibilityReference.trim() !== ''));
  const submit = () => {
    if (busy || !complete || startsRfc === null) return;
    setBusy(true);
    const payload = numberGrant({
      issuer: operator.issuer,
      subject: operator.subject,
      capabilityFace: face,
      ...(face === 'OPERATION_DECISION' ? { decisionKind } : {}),
      ...(face === 'WORK_FACT_REGISTRATION' ? { workScope: { kind: scopeKind, reference: scopeReference.trim() } } : {}),
      ...(face === 'DATA_VISIBILITY' ? { dataVisibility: { kind: visibilityKind, reference: visibilityReference.trim() } } : {}),
      effectiveStartsAt: startsRfc,
      ...(endsRfc ? { effectiveEndsAt: endsRfc } : {}),
      basis,
    });
    void registerOperatorGrant(payload).then((next) => {
      setBusy(false);
      setAnswer(next);
      if (next.kind === 'outcome' && isGrantRecorded(next.body.outcome)) onRecorded();
    });
  };
  return (
    <section className="flex flex-col gap-3 rounded border border-idpxyz-border bg-idpxyz-inputBg p-3">
      <h3 className="type-value font-medium text-idpxyz-text">授予能力面</h3>
      <label className="flex flex-col gap-1 type-body">
        <span className="text-idpxyz-textMuted">能力面</span>
        <select className={selectClass} value={face} onChange={(event) => setFace(event.target.value)}>
          {vocabulary.faces.map((candidate) => (
            <option key={candidate} value={candidate}>
              {faceLabel(candidate)}
            </option>
          ))}
        </select>
      </label>
      {face === 'OPERATION_DECISION' ? (
        <label className="flex flex-col gap-1 type-body">
          <span className="text-idpxyz-textMuted">决定种类</span>
          <select className={selectClass} value={decisionKind} onChange={(event) => setDecisionKind(event.target.value)}>
            {vocabulary.decisionKinds.map((candidate) => (
              <option key={candidate} value={candidate} title={candidate}>
                {decisionKindLabel(candidate)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {face === 'WORK_FACT_REGISTRATION' ? (
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 type-body">
            <span className="text-idpxyz-textMuted">作业范围种类</span>
            <select className={selectClass} value={scopeKind} onChange={(event) => setScopeKind(event.target.value)}>
              {vocabulary.workScopeKinds.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {workScopeKindLabels[candidate] ?? candidate}
                </option>
              ))}
            </select>
          </label>
          <TextInput label="作业范围引用" value={scopeReference} onChange={setScopeReference} placeholder="网点或场外作业范围标识" />
        </div>
      ) : null}
      {face === 'DATA_VISIBILITY' ? (
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 type-body">
            <span className="text-idpxyz-textMuted">可见范围种类</span>
            <select className={selectClass} value={visibilityKind} onChange={(event) => setVisibilityKind(event.target.value)}>
              {visibilityKinds.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {dataVisibilityKindLabels[candidate] ?? candidate}
                </option>
              ))}
            </select>
          </label>
          <TextInput label="可见范围引用" value={visibilityReference} onChange={setVisibilityReference} placeholder="标识，或 * 表示这一类全部" />
        </div>
      ) : null}
      <GrantReasonFields value={reason} onChange={setReason} disabled={busy} />
      <div className="grid grid-cols-2 gap-3">
        <WallTimeInput label="生效起点" value={startsAt} onChange={setStartsAt} note={`按本地时刻（${timeZone}）填。`} />
        <WallTimeInput label="生效终点" value={endsAt} onChange={setEndsAt} note="留空即不设终点。" />
      </div>
      <WriteAnswerLine answer={answer} />
      <div className="flex items-center justify-end gap-2">
        <Button variant="outline" size="sm" className="type-body" onClick={onClose}>
          取消
        </Button>
        <Button variant="default" size="sm" className={`${primaryActionClass} type-body`} disabled={!complete || busy} onClick={submit}>
          {busy ? '登记中…' : '登记授予'}
        </Button>
      </div>
    </section>
  );
}

/** 「撤销」对话框：撤销时刻与依据都要人给；答复原样示在框里，落册后页面重取。 */
function RevokeDialog({ grant, onClose, onRevoked }: { grant: OperatorGrantRecord | null; onClose: () => void; onRevoked: () => void }) {
  const timeZone = currentDisplayTimeZone();
  const [revokedAt, setRevokedAt] = useState('');
  const [basis, setBasis] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<OperatorWriteResponseBody> | null>(null);
  // 换一条、或关掉再开：时刻、依据、答复与在途标记都回到初态，上一条的东西不留。
  useEffect(() => {
    setRevokedAt(wallTimeOf(new Date(), timeZone));
    setBasis('');
    setAnswer(null);
    setBusy(false);
  }, [grant?.grantId]);
  const revokedRfc = wallTimeToRfc3339(revokedAt, timeZone);
  const complete = grant !== null && basis.trim() !== '' && revokedRfc !== null;
  const submit = () => {
    if (!complete || grant === null || revokedRfc === null) return;
    setBusy(true);
    void revokeOperatorGrant({ grantId: grant.grantId, revokedAt: revokedRfc, basis: basis.trim() }).then((next) => {
      setBusy(false);
      setAnswer(next);
      if (next.kind === 'outcome' && next.body.outcome === 'RECORDED') onRevoked();
    });
  };
  return (
    <Dialog open={grant !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="md" className="p-0" aria-label="撤销授予">
        {grant ? (
          <div className="flex flex-col gap-3 p-5">
            <h2 className="type-title font-semibold text-idpxyz-textBright">撤销授予 {grant.grantId}？</h2>
            <p className="type-body text-idpxyz-textMuted">
              {faceLabel(grant.capabilityFace)}
              {grantQualifier(grant) ? ` · ${grantQualifier(grant)}` : ''}。撤销自撤销时刻起生效，写入后没有撤回的入口。
            </p>
            <WallTimeInput label="撤销时刻" value={revokedAt} onChange={setRevokedAt} note={`默认是打开这个窗口的时刻；按本地时刻（${timeZone}）填。`} />
            <TextInput label="依据" value={basis} onChange={setBasis} placeholder="撤销的单据或依据引用" />
            <WriteAnswerLine answer={answer} />
            <div className="flex items-center justify-end gap-2">
              <Button variant="outline" size="sm" className="type-body" onClick={onClose}>
                再想想
              </Button>
              <Button variant="default" size="sm" className={`${primaryActionClass} type-body`} disabled={!complete || busy} onClick={submit}>
                {busy ? '撤销中…' : '确认撤销'}
              </Button>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

const grantGrid = 'grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-2';

function GrantLine({
  grant,
  now,
  readOnly,
  onRevoke,
  label,
}: {
  grant: OperatorGrantRecord;
  now: Date;
  readOnly: boolean;
  onRevoke: () => void;
  /** 格子上的名字。缺省用能力面或决定种类的中文。 */
  label?: string;
}) {
  const standing = grantStandingAt(grant, now);
  const text = label ?? (grant.decisionKind ? decisionKindLabel(grant.decisionKind) : faceLabel(grant.capabilityFace));
  return (
    <li className="flex min-w-0 flex-col gap-0.5 rounded border border-idpxyz-border px-2.5 py-1.5 type-body">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-idpxyz-text">{text}</span>
          <StatusPill label={grantStandingLabels[standing]} tone={standingTone[standing]} />
        </div>
        {!readOnly && (standing === 'effective' || standing === 'pending') ? (
          <Button variant="ghost" size="sm" className="type-caption shrink-0 text-idpxyz-textMuted" onClick={onRevoke}>
            撤销
          </Button>
        ) : null}
      </div>
      <TechnicalDetails
        rows={[
          { label: '授权编号', value: grant.grantId },
          { label: '授权原因', value: grant.basis },
          { label: '登记时间', value: grant.recordedAt },
          ...(grant.decisionKind ? [{ label: '决定种类', value: grant.decisionKind }] : []),
          ...(grant.workScope ? [{ label: '作业范围', value: `${grant.workScope.kind} ${grant.workScope.reference}` }] : []),
          ...(grant.dataVisibility ? [{ label: '可见范围', value: `${grant.dataVisibility.kind} ${grant.dataVisibility.reference}` }] : []),
          { label: '生效', value: `${formatInstant(grant.effectiveStartsAt)} → ${grant.effectiveEndsAt ? formatInstant(grant.effectiveEndsAt) : '不设终点'}` },
          ...(grant.revocation ? [{ label: '撤销', value: `${formatInstant(grant.revocation.revokedAt)} · ${grant.revocation.basis}` }] : []),
        ]}
      />
    </li>
  );
}

/**
 * 右栏按三句展开：能做的事、看得见、登记事实。调整一次登多笔，撤销仍是一笔。没有管理授予时只看。
 */
function OperatorDetailPanel({
  operator,
  vocabulary,
  readOnly,
  onClose,
  onWritten,
}: {
  operator: OperatorRecord;
  vocabulary: Pick<OperatorListResponseBody, 'faces' | 'decisionKinds' | 'workScopeKinds' | 'visibilityKinds'>;
  readOnly: boolean;
  onClose: () => void;
  onWritten: () => void;
}) {
  const [granting, setGranting] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const [naming, setNaming] = useState(false);
  const [revoking, setRevoking] = useState<OperatorGrantRecord | null>(null);
  const now = new Date();
  const brief = operatorBrief(operator, now);
  const offered = new Set(vocabulary.decisionKinds);
  const knownBundles = new Set(decisionBundles.flatMap((bundle) => bundle.kinds));
  return (
    <div className="flex h-full w-full flex-col bg-idpxyz-bg" aria-label={`操作者 ${operator.name ?? operator.subject}`}>
      <div className="space-y-2 border-b border-idpxyz-border px-5 pb-3 pt-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="type-title font-semibold text-idpxyz-textBright">{operator.name ?? shortSubject(operator.subject)}</h2>
            <p className="mt-0.5 type-body text-idpxyz-textMuted">
              {brief.duty} · {brief.visibility}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {!readOnly && !granting && !adjusting ? (
              <>
                <Button variant="default" size="sm" className={`${primaryActionClass} type-body`} onClick={() => setAdjusting(true)}>
                  调整…
                </Button>
                <Button variant="outline" size="sm" className="type-body" onClick={() => setGranting(true)}>
                  单笔…
                </Button>
              </>
            ) : null}
            <Button className="text-idpxyz-breadcrumb" variant="ghost" size="icon" onClick={onClose} aria-label="关闭详情" title="关闭（Esc）">
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-3">
        {!readOnly && !naming ? (
          <Button variant="outline" size="sm" className="type-body self-start" onClick={() => setNaming(true)}>
            {operator.name ? '改姓名…' : '登姓名…'}
          </Button>
        ) : null}
        {naming ? (
          <NameForm
            operator={operator}
            onRecorded={() => {
              setNaming(false);
              onWritten();
            }}
            onClose={() => setNaming(false)}
          />
        ) : null}
        {granting ? (
          <GrantForm
            operator={operator}
            vocabulary={vocabulary}
            onRecorded={() => {
              setGranting(false);
              onWritten();
            }}
            onClose={() => setGranting(false)}
          />
        ) : null}
        {adjusting ? (
          <AdjustGrantsForm
            operator={operator}
            vocabulary={vocabulary}
            onWritten={onWritten}
            onClose={() => setAdjusting(false)}
          />
        ) : null}
        <section className="flex flex-col gap-2">
          <h3 className="type-body font-medium text-idpxyz-text">能做的事</h3>
          {operator.grants.some(
            (grant) => grant.capabilityFace !== 'OPERATION_DECISION' && grant.capabilityFace !== 'DATA_VISIBILITY' && grant.capabilityFace !== 'WORK_FACT_REGISTRATION',
          ) ? (
            <ul className={grantGrid}>
              {operator.grants
                .filter(
                  (grant) =>
                    grant.capabilityFace !== 'OPERATION_DECISION' &&
                    grant.capabilityFace !== 'DATA_VISIBILITY' &&
                    grant.capabilityFace !== 'WORK_FACT_REGISTRATION',
                )
                .map((grant) => (
                  <GrantLine key={grant.grantId} grant={grant} now={now} readOnly={readOnly} onRevoke={() => setRevoking(grant)} />
                ))}
            </ul>
          ) : operator.grants.some((grant) => grant.decisionKind || grant.capabilityFace === 'WORK_FACT_REGISTRATION') ? null : (
            <p className="type-body text-idpxyz-textMuted">还不能做业务。</p>
          )}
          {operator.grants.some((grant) => grant.capabilityFace === 'WORK_FACT_REGISTRATION') ? (
            <div className="flex flex-col gap-2">
              <h4 className="type-body text-idpxyz-textMuted">现场作业</h4>
              <ul className={grantGrid}>
                {operator.grants
                  .filter((grant) => grant.capabilityFace === 'WORK_FACT_REGISTRATION')
                  .map((grant) => (
                    <GrantLine
                      key={grant.grantId}
                      grant={grant}
                      now={now}
                      readOnly={readOnly}
                      label={grantQualifier(grant) || faceLabel(grant.capabilityFace)}
                      onRevoke={() => setRevoking(grant)}
                    />
                  ))}
              </ul>
            </div>
          ) : null}
          {decisionBundles.map((bundle) => {
            const grants = operator.grants.filter((grant) => grant.decisionKind && bundle.kinds.includes(grant.decisionKind));
            if (grants.length === 0) return null;
            const held = grants.filter((grant) => grantStandingAt(grant, now) === 'effective').length;
            const total = bundle.kinds.filter((kind) => offered.has(kind)).length;
            return (
              <div key={bundle.id} className="flex flex-col gap-2">
                <h4 className="type-body text-idpxyz-textMuted">
                  {bundle.label} {held}/{total || bundle.kinds.length}
                </h4>
                <ul className={grantGrid}>
                  {grants.map((grant) => (
                    <GrantLine key={grant.grantId} grant={grant} now={now} readOnly={readOnly} onRevoke={() => setRevoking(grant)} />
                  ))}
                </ul>
              </div>
            );
          })}
          {operator.grants.some((grant) => grant.decisionKind && !knownBundles.has(grant.decisionKind)) ? (
            <div className="flex flex-col gap-2">
              <h4 className="type-body text-idpxyz-textMuted">其他</h4>
              <ul className={grantGrid}>
                {operator.grants
                  .filter((grant) => grant.decisionKind && !knownBundles.has(grant.decisionKind))
                  .map((grant) => (
                    <GrantLine key={grant.grantId} grant={grant} now={now} readOnly={readOnly} onRevoke={() => setRevoking(grant)} />
                  ))}
              </ul>
            </div>
          ) : null}
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="type-body font-medium text-idpxyz-text">看得见</h3>
          {operator.grants.some((grant) => grant.capabilityFace === 'DATA_VISIBILITY') ? (
            <ul className={grantGrid}>
              {operator.grants
                .filter((grant) => grant.capabilityFace === 'DATA_VISIBILITY')
                .map((grant) => (
                  <GrantLine
                    key={grant.grantId}
                    grant={grant}
                    now={now}
                    readOnly={readOnly}
                    label={grantQualifier(grant) || faceLabel(grant.capabilityFace)}
                    onRevoke={() => setRevoking(grant)}
                  />
                ))}
            </ul>
          ) : (
            <p className="type-body text-idpxyz-textMuted">看不见业务数据。没授客户或仓，就是这一类什么都看不见。</p>
          )}
        </section>
        <TechnicalDetails
          title="登记事实"
          rows={[
            { label: '发行方', value: operator.issuer },
            { label: subjectWord, value: operator.subject },
            { label: '登记依据', value: operator.basis },
            { label: '登记时间', value: operator.recordedAt },
          ]}
        />
      </div>
      <RevokeDialog
        grant={revoking}
        onClose={() => setRevoking(null)}
        onRevoked={() => {
          setRevoking(null);
          onWritten();
        }}
      />
    </div>
  );
}

/**
 * 「新增操作者」登记视图里的表单。一位操作者从登记到能干活在这一处走完：先登记（发行方从读口预填，主体标识与依据要人给，
 * 姓名可以先不填），落册后原地接着授予。分两处做的话，只登记不授予的人登录了什么都做不了，而回目录去找他只能认一截主体标识。
 * 授予那一段就是右栏的「调整」表单，勾中的每项单独编号，共用一次选择的授权原因。落册经 onRecorded 交回这个人是谁：目录回去时重取、
 * 并把他选中。「再登记一位」留着依据不清——同一批人常是同一份依据，那是人自己填的，不是代填。
 */
function OperatorRegistrationForm({
  issuer,
  vocabulary,
  onRecorded,
  onBack,
}: {
  issuer: string;
  /** 目录读口交回的产品词表；读口没答成时没有，授予那一段就改说回目录去给。 */
  vocabulary: Pick<OperatorListResponseBody, 'decisionKinds' | 'workScopeKinds' | 'visibilityKinds'> | null;
  onRecorded: (identity: { issuer: string; subject: string }) => void;
  onBack: () => void;
}) {
  const [subject, setSubject] = useState('');
  const [name, setName] = useState('');
  const [basis, setBasis] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<OperatorWriteResponseBody> | null>(null);
  const [nameMissed, setNameMissed] = useState(false);
  const [registered, setRegistered] = useState<OperatorRecord | null>(null);
  const nameProblem = operatorNameProblem(name);
  const complete = subject.trim() !== '' && basis.trim() !== '' && issuer !== '' && nameProblem === null;
  const submit = () => {
    if (!complete || busy) return;
    setBusy(true);
    setNameMissed(false);
    void (async () => {
      const identity = { issuer, subject: subject.trim() };
      const next = await registerOperator({ ...identity, basis: basis.trim() });
      setAnswer(next);
      if (next.kind === 'outcome' && next.body.outcome === 'RECORDED') {
        // 姓名是另一个口：人已经落册，姓名没登上不回滚登记，照实说一句，之后在右栏里再登。
        let recordedName: string | undefined;
        if (name.trim() !== '') {
          const named = await recordOperatorName(operatorNamePayload(issuer, identity.subject, name));
          if (named.kind === 'outcome' && operatorNameOutcomeNote(named.body.outcome).done) recordedName = name.trim();
          else setNameMissed(true);
        }
        setRegistered({
          ...identity,
          ...(recordedName ? { name: recordedName } : {}),
          basis: basis.trim(),
          recordedAt: new Date().toISOString(),
          grants: [],
        });
        onRecorded(identity);
      }
      setBusy(false);
    })();
  };
  const another = () => {
    setSubject('');
    setName('');
    setAnswer(null);
    setNameMissed(false);
    setRegistered(null);
  };

  if (registered !== null) {
    const called = registered.name ?? shortSubject(registered.subject);
    return (
      <div className="flex-1 overflow-auto p-4">
        <div className="mx-auto flex max-w-3xl flex-col gap-3">
          <section className="flex flex-col gap-2 rounded border border-idpxyz-border bg-idpxyz-bg p-4" role="status">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill label="已登记" tone="good" />
              <span className="type-value font-medium text-idpxyz-textBright">{called}</span>
              <Button variant="outline" size="sm" className="ml-auto type-body" onClick={another}>
                再登记一位
              </Button>
            </div>
            <p className="type-body text-idpxyz-textMuted">
              他现在还没有任何授予，登录了也什么都做不了。接着在下面勾上他要做的事和看得见的范围；也可以先回目录，之后在他的右栏里给。
            </p>
            {nameMissed ? <p className="type-body text-idpxyz-danger">人已登记，姓名没有登上；回到目录后在他的右栏里再登。</p> : null}
            <TechnicalDetails
              rows={[
                { label: '发行方', value: registered.issuer },
                { label: subjectWord, value: registered.subject },
                { label: '登记依据', value: registered.basis },
              ]}
            />
          </section>
          {vocabulary ? (
            <AdjustGrantsForm
              key={registered.subject}
              title={`给${registered.name ? ` ${registered.name} ` : '他'}授予`}
              operator={registered}
              vocabulary={vocabulary}
              onWritten={() => undefined}
              onClose={onBack}
            />
          ) : (
            <p className="type-body text-idpxyz-textMuted">可授的选项这会儿没读到。回到目录，在他的右栏里点「调整…」给授予。</p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-auto p-4">
      <section className="mx-auto flex max-w-3xl flex-col gap-3 rounded border border-idpxyz-border bg-idpxyz-bg p-4">
        <p className="type-body text-idpxyz-textMuted">
          {subjectWord}不是邮箱，是登录系统给每个账号的一串码：请对方先登录一次，打开「操作者与授予」，把页面上显示的{subjectWord}复制给你。登记之后接着给授予，
          否则他登录了也什么都做不了。
        </p>
        <TextInput label={subjectWord} value={subject} onChange={setSubject} placeholder="对方页面上显示的那一串" />
        <label className="flex flex-col gap-1 type-body">
          <span className="text-idpxyz-textMuted">姓名（可不填）</span>
          <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="这个人的名字" className="type-body" />
          <span className="type-caption text-idpxyz-breadcrumb">填了，目录和各页上就示姓名而不是一截{subjectWord}。只填名字，不填电话、证件号这些。</span>
        </label>
        {nameProblem ? <p className="type-body text-idpxyz-danger">{nameProblem}</p> : null}
        <TextInput label="登记依据" value={basis} onChange={setBasis} placeholder="入职单、授权函等依据引用" mono={false} />
        {/* 发行方不是人填的（读口预填、本进程只信这一个），摆成一格输入框只会让人以为要核对它；收进技术详情，读口没答成时才明说登不了。 */}
        {issuer === '' ? (
          <p className="type-body text-idpxyz-danger">登录系统的地址这会儿没读到，登记不了。回目录刷新一下再来。</p>
        ) : (
          <TechnicalDetails rows={[{ label: '发行方', value: issuer }]} />
        )}
        <WriteAnswerLine answer={answer} />
        <div className="flex items-center justify-end">
          <Button variant="default" size="sm" className={`${primaryActionClass} type-body`} disabled={!complete || busy} onClick={submit}>
            {busy ? '登记中…' : '登记操作者'}
          </Button>
        </div>
      </section>
    </div>
  );
}

/**
 * 没有操作者接入管理授予的人在这一页看到的：这页不对他开放，但他要靠这页把自己的主体标识交给管理员——那串码别处拿不到。
 * 主体标识整个是按钮、点一下即复制；从一段话里手选一串几十位的码容易漏头尾，漏一位登记的就是另一个不存在的人。
 */
function OwnIdentityCard({ own }: { own: { issuer: string; subject: string } }) {
  return (
    <div className="max-w-[460px] px-6 text-center">
      <ShieldX className="mx-auto mb-3 h-8 w-8 text-idpxyz-textMuted" aria-hidden />
      <p className="mb-1 type-section text-idpxyz-textBright">{accessRefusalTitle('notGranted')}</p>
      <p className="type-body leading-5 text-idpxyz-textMuted">
        这一页只对管人的同事（持操作者接入管理授予）开放。要请管理员登记你、或给你授予，把下面这串{subjectWord}发给他。
      </p>
      <p className="mt-3 type-body text-idpxyz-text">
        <RefText name={subjectWord} value={own.subject} />
      </p>
      <p className="mt-1 type-caption text-idpxyz-textMuted">点一下即复制。</p>
      <TechnicalDetails
        rows={[
          { label: '发行方', value: own.issuer },
          { label: subjectWord, value: own.subject },
          { label: '主责上下文', value: info.owner },
          { label: '接口', value: 'GET /operators' },
          { label: '错误码', value: accessRefusalCode('notGranted') },
        ]}
        className="mt-3 text-idpxyz-textMuted"
      />
    </div>
  );
}

/** 当前会话的发行方与主体标识：从 ID token 的声明解出，只显示、不上送。 */
function useOwnSubject(): { issuer: string; subject: string } | null {
  const [own, setOwn] = useState<{ issuer: string; subject: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void ensureSession().then((session) => {
      if (cancelled || !session) return;
      const issuer = typeof session.claims.iss === 'string' ? session.claims.iss : '';
      const subject = typeof session.claims.sub === 'string' ? session.claims.sub : '';
      setOwn({ issuer, subject });
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return own;
}

/**
 * 操作者与授予（ADR-0363 决定五）：工作台列本租户的操作者，右栏显绑定与授予、就地授予、对话框撤销；「新增操作者」是
 * `?tab=register` 的登记视图，登记完原地接着授予；「审批规则」是 `?tab=approval-rules`，定录入与批准的人分不分开。没有操作者接入管理授予的人不摆写入口（ADR-0315 同款）；读口答未授予时，
 * 状态区把本人的主体标识显出来、点一下即复制——未在册的人靠它把标识交给管理员登记。
 *
 * 列表按游标翻页（ADR-0144，票 catalogue-read-pagination-rollout/14），次序是读口的缺省序（登记先后）。检索词（地址 `?q=`）停稳后
 * 下推成 q，读口只在主体标识、绑定依据与姓名上找：授予的标识与能力面挂在各个操作者名下、不是这一册的列（accessidentity 的
 * OperatorCataloguePages）。这一页原先在页内也按授予与能力面找，迁过来就只搜这几格——检索框的提示照实只写这几格，收窄在框上
 * 看得见；页内不再补搜，补搜只对这一页成立，会让人以为整册都按授予找过了。
 */
export function OperatorAccessPage() {
  const grant = useOperatorAccessGrant();
  const mayWrite = grant.mayAdminister;
  const [hash, setHash] = useState(() => window.location.hash);
  useOwnAddressChange(() => setHash(window.location.hash));
  const requestedTab = hashQueryValue(hash, VIEW_PARAM);
  const requested = requestedTab === 'register' || requestedTab === APPROVAL_RULES_TAB ? requestedTab : 'catalogue';
  const view = mayWrite ? requested : 'catalogue';
  useEffect(() => {
    if (requested !== 'catalogue' && grant.settled && !grant.mayAdminister) {
      const next = hashWithQueryValue(window.location.hash, VIEW_PARAM, '');
      window.location.replace(next);
      setHash(next);
    }
  }, [requested, grant.settled, grant.mayAdminister]);
  const pushed = usePushedAddress();
  const openRegister = () => pushed.push(hashWithQueryValue(window.location.hash, VIEW_PARAM, 'register'));
  const openApprovalRules = () => pushed.push(hashWithQueryValue(window.location.hash, VIEW_PARAM, APPROVAL_RULES_TAB));
  const leaveRegister = () => {
    if (pushed.back()) return;
    const next = hashWithQueryValue(window.location.hash, VIEW_PARAM, '');
    window.location.replace(next);
    setHash(next);
  };

  const [search, setSearch] = useAddressKeyword();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const conditions = { q: useSettledKeyword(search) };
  const { answer, pagination, retry } = useCatalogueCursor(conditions, listOperators);
  const own = useOwnSubject();
  const body = answer?.kind === 'outcome' ? answer.body : null;
  const operators = body?.operators ?? [];
  const keyOf = (operator: OperatorRecord) => `${operator.issuer}|${operator.subject}`;
  const viewState: TemplateViewState = catalogueViewState(answer, operators.length, retry, {
    module: info,
    endpoint: 'GET /operators',
    emptyTitle: '还没有任何操作者',
    emptyDescription: '本公司的第一个操作者与他的操作者接入管理授予由实施方在开通时登记；之后在这里新增。',
    narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
  });
  // 登记视图里落了册，回到目录时才重取当前这一页：当场重取的话，登记表单上取自答复的发行方一格会随重取闪空。
  const [registeredAway, setRegisteredAway] = useState(false);
  useEffect(() => {
    if (view !== 'catalogue' || !registeredAway) return;
    setRegisteredAway(false);
    retry();
    // retry 每次渲染是新函数，只认视图与落册标记。
  }, [view, registeredAway]);
  if (view === APPROVAL_RULES_TAB) {
    // 登记人示姓名：就取目录这一页上已经读到的人，读不到的由视图示账号标识那一截。
    const named = new Map(operators.filter((operator) => operator.name).map((operator) => [`${operator.issuer}#${operator.subject}`, operator.name as string]));
    return (
      <RegisterView title="审批规则" subtitle="录入的人与批准的人要不要分开。登记之后，发布稿才批得了" onBack={leaveRegister}>
        <ApprovalRulesView nameOf={(operator) => named.get(operator)} />
      </RegisterView>
    );
  }
  if (view === 'register') {
    return (
      <RegisterView title="新增操作者" subtitle="把一个已经登录过的账号登进本公司的操作者册，接着给他授予" onBack={leaveRegister}>
        <OperatorRegistrationForm
          issuer={body?.issuer ?? ''}
          vocabulary={body}
          onRecorded={(identity) => {
            setRegisteredAway(true);
            setSelectedKey(`${identity.issuer}|${identity.subject}`);
          }}
          onBack={leaveRegister}
        />
      </RegisterView>
    );
  }

  return (
    <WorkbenchPageTemplate<OperatorRecord>
      title={info.title}
      viewStateKey="operator-access"
      subtitle={info.summary}
      onRefresh={retry}
      refreshing={answer === null}
      primaryAction={
        mayWrite ? (
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={openApprovalRules}>
              审批规则
            </Button>
            <Button variant="default" className={primaryActionClass} onClick={openRegister}>
              新增操作者
            </Button>
          </div>
        ) : undefined
      }
      search={{ value: search, onChange: setSearch, placeholder: `搜姓名、${subjectWord}、登记依据` }}
      pagination={pagination}
      columns={columns}
      rows={operators}
      rowKey={keyOf}
      selectedKey={selectedKey}
      onSelect={setSelectedKey}
      noMatchText="没有匹配的操作者"
      onClearFilters={() => setSearch('')}
      renderDetail={(key) => {
        const operator = operators.find((candidate) => keyOf(candidate) === key);
        if (!operator || !body) return null;
        return (
          <OperatorDetailPanel
            key={key}
            operator={operator}
            vocabulary={body}
            readOnly={!mayWrite}
            onClose={() => setSelectedKey(null)}
            onWritten={retry}
          />
        );
      }}
      viewState={viewState}
      stateOverride={own ? { notGranted: () => <OwnIdentityCard own={own} /> } : undefined}
    />
  );
}

