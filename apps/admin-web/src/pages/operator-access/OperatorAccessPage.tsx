import { pageQuery } from '../../templates/page-position';
import { useTabViewState } from '../../templates/workspace-view-state';
import { useEffect, useRef, useState } from 'react';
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
import { catalogueViewState } from '../catalogue-view';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { currentDisplayTimeZone, wallTimeOf, wallTimeToRfc3339 } from '../moment';
import { useOperatorAccessGrant } from '../use-operator-grants';
import { RegisterView } from '../party/RegisterView';
import { registrationGroup } from '../party/unsaved-guard';
import { useLeaveGuard, useSheetForm } from '../party/WorkspaceFrame';
import { MemberForm } from './MemberForm';
import { operatorNameOutcomeNote, operatorNamePayload, operatorNameProblem, subjectWord } from './operator-names';
import {
  listOperators,
  recordOperatorName,
  revokeOperatorGrant,
  type OperatorGrantRecord,
  type OperatorListResponseBody,
  type OperatorRecord,
  type OperatorWriteResponseBody,
} from './api';
import { PermissionForm } from './adjust-grants-form';
import { operatorBrief } from './operator-brief';
import { operatorWriteOutcomeLabel, shortSubject } from './presentation';
import { PermissionLedger } from './permission-ledger';
import { PermissionWarnings, period, useGrantClock } from './permission-common';
import { category, currentBasis, grantWarnings, permissionName, revokeBlock } from './permission-model';

// 主责出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['operator-access'];
const MODULE_ID = 'operator-access';
const VIEW_PARAM = 'tab';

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
function NameForm({ operator, onRecorded, onClose, onDirty }: { operator: OperatorRecord; onRecorded: () => void; onClose: () => void; onDirty: (dirty: boolean) => void }) {
  const [draft, setDraft] = useState(operator.name ?? '');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<OperatorWriteResponseBody> | null>(null);
  const problem = operatorNameProblem(draft);
  const unchanged = draft.trim() === (operator.name ?? '');
  const { finish } = useSheetForm(registrationGroup('operator-name'), { unsaved: !unchanged, running: false, onDirty });
  const submit = () => {
    if (problem !== null || unchanged) return;
    setBusy(true);
    void recordOperatorName(operatorNamePayload(operator.issuer, operator.subject, draft)).then((next) => {
      setBusy(false);
      setAnswer(next);
      if (next.kind !== 'outcome' || !operatorNameOutcomeNote(next.body.outcome).done) return;
      finish();
      onRecorded();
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

/** 「撤销」对话框：撤销时刻与依据都要人给；答复原样示在框里，落册后页面重取。 */
function RevokeDialog({ operator, grant, onClose, onRevoked }: { operator: OperatorRecord; grant: OperatorGrantRecord | null; onClose: () => void; onRevoked: () => void }) {
  const timeZone = currentDisplayTimeZone();
  const [revokedAt, setRevokedAt] = useState('');
  const [batchId, setBatchId] = useState('');
  const [basis, setBasis] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<OperatorWriteResponseBody> | null>(null);
  // 换一条、或关掉再开：时刻、依据、答复与在途标记都回到初态，上一条的东西不留。
  useEffect(() => {
    setBatchId(grant ? crypto.randomUUID() : '');
    setRevokedAt(wallTimeOf(new Date(), timeZone));
    setBasis('');
    setAnswer(null);
    setBusy(false);
  }, [grant?.grantId]);
  const revokedRfc = wallTimeToRfc3339(revokedAt, timeZone);
  const complete = grant !== null && !revokeBlock(grant, !!operator.self, new Date()) && basis.trim() !== '' && revokedRfc !== null;
  const submit = () => {
    if (busy || !complete || grant === null || revokedRfc === null) return;
    setBusy(true);
    void revokeOperatorGrant({ batchId, grantId: grant.grantId, revokedAt: revokedRfc, basis: basis.trim() }).then((next) => {
      setBusy(false);
      setAnswer(next);
      if (next.kind === 'outcome' && (next.body.outcome === 'RECORDED' || next.body.outcome === 'ALREADY_REGISTERED')) onRevoked();
    });
  };
  return (
    <Dialog open={grant !== null} onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent size="md" className="p-0" aria-label="撤销授予">
        {grant ? (
          <div className="flex max-h-[85vh] flex-col gap-3 overflow-y-auto break-words p-5">
            <h2 className="type-title font-semibold text-idpxyz-textBright">撤销 {operator.name ?? shortSubject(operator.subject)} 的「{category(grant)} · {permissionName(grant)}」权限？</h2>
            <div className="space-y-1 type-body">
              <p>原有效期　{period(grant)}</p>
              <p>授权原因　{currentBasis(grant)}</p>
            </div>
            <p className="type-body text-idpxyz-textMuted">
              撤销将从指定时刻生效。授权历史会保留，如需恢复权限，请重新授权。
            </p>
            <PermissionWarnings items={grantWarnings(operator.grants, [], [grant], new Date())} />
            <p className="break-all type-caption text-idpxyz-textMuted">授权编号 {grant.grantId}</p>
            <WallTimeInput label="撤销时刻" value={revokedAt} onChange={setRevokedAt} note={`默认是打开这个窗口的时刻；按本地时刻（${timeZone}）填。`} />
            <TextInput label="撤销原因" value={basis} onChange={setBasis} placeholder="请填写撤销原因或审批单号" />
            <WriteAnswerLine answer={answer} />
            <div className="flex items-center justify-end gap-2">
              <Button variant="outline" size="sm" className="type-body" disabled={busy} onClick={onClose}>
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

function OperatorDetailPanel({
  operator,
  vocabulary,
  readOnly,
  leave,
  onDirty,
  onClose,
  onWritten,
}: {
  operator: OperatorRecord;
  vocabulary: Pick<OperatorListResponseBody, 'faces' | 'decisionKinds' | 'workScopeKinds' | 'visibilityKinds'>;
  readOnly: boolean;
  /** 有没存的先问一句，答应了才往下走。 */
  leave: (then: () => void) => void;
  onDirty: (dirty: boolean, running?: boolean) => void;
  onClose: () => void;
  onWritten: () => void;
}) {
  const now = useGrantClock(operator.grants);
  const [configuring, setConfiguring] = useState<OperatorGrantRecord[] | null>(null);
  const [naming, setNaming] = useState(false);
  const [revoking, setRevoking] = useState<OperatorGrantRecord | null>(null);
  if (configuring && !readOnly) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col">
        <PermissionForm
          operator={operator}
          vocabulary={vocabulary}
          onWritten={onWritten}
          initialRemovals={configuring}
          onDirty={onDirty}
          onClose={() => leave(() => setConfiguring(null))}
        />
      </div>
    );
  }
  const brief = operatorBrief(operator, now);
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
            {!readOnly && !naming && (
              <Button variant="ghost" size="sm" className="type-body" onClick={() => setNaming(true)}>
                {operator.name ? '改姓名' : '登姓名'}
              </Button>
            )}
            {!readOnly && !naming && (
              <Button variant="default" size="sm" className={`${primaryActionClass} type-body`} onClick={() => setConfiguring([])}>
                配置权限
              </Button>
            )}
            <Button className="text-idpxyz-breadcrumb" variant="ghost" size="icon" onClick={onClose} aria-label="关闭详情" title="关闭（Esc）">
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-3">
        {naming ? (
          <NameForm
            operator={operator}
            onRecorded={() => {
              setNaming(false);
              onWritten();
            }}
            onDirty={onDirty}
            onClose={() => leave(() => setNaming(false))}
          />
        ) : null}
        <PermissionLedger operator={operator} readOnly={readOnly} now={now} onRevoke={setRevoking}
          onConfigure={setConfiguring} onWritten={onWritten} />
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
        operator={operator}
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

function OwnIdentityCard({ own }: { own: { issuer: string; subject: string } }) {
  return (
    <div className="max-w-[460px] px-6 text-center">
      <ShieldX className="mx-auto mb-3 h-8 w-8 text-idpxyz-textMuted" aria-hidden />
      <p className="mb-1 type-section text-idpxyz-textBright">{accessRefusalTitle('notGranted')}</p>
      <p className="type-body leading-5 text-idpxyz-textMuted">
        此页仅限管理员使用。如需加入公司或调整权限，请把登录邮箱提供给管理员。
      </p>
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
 * 管理员可添加成员，未获管理权限时只展示本人信息。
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
  const requested = requestedTab === 'register' ? requestedTab : 'catalogue';
  const view = mayWrite ? requested : 'catalogue';
  useEffect(() => {
    if (requested !== 'catalogue' && grant.settled && !grant.mayAdminister) {
      const next = hashWithQueryValue(window.location.hash, VIEW_PARAM, '');
      window.location.replace(next);
      setHash(next);
    }
  }, [requested, grant.settled, grant.mayAdminister]);
  const pushed = usePushedAddress();
  // 答应放弃以后，右栏要重新打开成没填过的样子；没填过东西的，换个地方不重开。
  const [discarded, setDiscarded] = useState(0);
  const dirty = useRef(false);
  const guard = useLeaveGuard(() => {
    if (dirty.current) setDiscarded((times) => times + 1);
    dirty.current = false;
  });
  const onDirty = (now: boolean, running = false) => {
    dirty.current = now;
    guard.onDirty(now, running);
  };
  const openRegister = () => pushed.push(hashWithQueryValue(window.location.hash, VIEW_PARAM, 'register'));
  const leaveRegister = () => {
    if (pushed.back()) return;
    const next = hashWithQueryValue(window.location.hash, VIEW_PARAM, '');
    window.location.replace(next);
    setHash(next);
  };

  const [search, setSearch] = useAddressKeyword('private');
  const [selected, saveSelection] = useTabViewState<string | null>('OperatorAccessPage.selectedKey', null);
  const conditions = { q: useSettledKeyword(search) };
  const { answer, pagination, retry } = useCatalogueCursor('operator-access', conditions, listOperators, 'listOperators');
  const turning = pagination && {
    ...pagination,
    onPrevious: () => guard.leave(pagination.onPrevious),
    onNext: (next: string) => guard.leave(() => pagination.onNext(next)),
    pageSize: pagination.pageSize && { ...pagination.pageSize, onChange: (size: number) => guard.leave(() => pagination.pageSize?.onChange(size)) },
  };
  const own = useOwnSubject();
  const body = answer?.kind === 'outcome' ? answer.body : null;
  const operators = body?.operators ?? [];
  const keyOf = (operator: OperatorRecord) => `${operator.issuer}|${operator.subject}`;
  // 只用本次目录中唯一匹配的行恢复选中。发行方与账号标识不进入视图存储。
  const matches = selected ? operators.filter(row => pageQuery(keyOf(row)) === selected) : [];
  const selectedKey = matches.length === 1 ? keyOf(matches[0]) : null;
  const setSelectedKey = (key: string | null) => saveSelection(key === null ? null : pageQuery(key));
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
  if (view === 'register') {
    return (
      <RegisterView title="添加成员" subtitle="填写成员资料，配置权限并确认添加方式" onBack={() => guard.leave(leaveRegister)}>
        <MemberForm vocabulary={body} onRecorded={() => setRegisteredAway(true)} onBack={leaveRegister} onDirty={onDirty} />
        {guard.dialog}
      </RegisterView>
    );
  }

  return (
    <>
    {guard.dialog}
    <WorkbenchPageTemplate<OperatorRecord>
      title={info.title}
      viewStateKey="operator-access"
      subtitle={info.summary}
      onRefresh={() => guard.leave(retry)}
      refreshing={answer === null}
      primaryAction={
        mayWrite ? (
          <Button variant="default" className={primaryActionClass} onClick={() => guard.leave(openRegister)}>
            添加成员
          </Button>
        ) : undefined
      }
      search={{ value: search, onChange: (next) => guard.leave(() => setSearch(next)), placeholder: `搜姓名、${subjectWord}、登记依据` }}
      pagination={turning}
      columns={columns}
      rows={operators}
      rowKey={keyOf}
      selectedKey={selectedKey}
      onSelect={(key) => guard.leave(() => setSelectedKey(key))}
      noMatchText="没有匹配的操作者"
      onClearFilters={() => guard.leave(() => setSearch(''))}
      renderDetail={(key) => {
        const operator = operators.find((candidate) => keyOf(candidate) === key);
        if (!operator || !body) return null;
        return (
          <OperatorDetailPanel
            key={`${key}|${discarded}`}
            operator={operator}
            vocabulary={body}
            readOnly={!mayWrite}
            leave={guard.leave}
            onDirty={onDirty}
            onClose={() => guard.leave(() => setSelectedKey(null))}
            onWritten={retry}
          />
        );
      }}
      viewState={viewState}
      stateOverride={own ? { notGranted: () => <OwnIdentityCard own={own} /> } : undefined}
    />
    </>
  );
}

