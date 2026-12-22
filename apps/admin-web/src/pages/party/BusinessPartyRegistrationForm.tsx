import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { CheckCircle2, ClipboardList, RotateCw } from 'lucide-react';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { useViewScope } from '../../shell/view-scope';
import { viewStorage } from '../../templates/view-memory';
import { useAnswer } from '../../query/answers';
import { useBoundTenant } from '../use-operator-binding';
import { useMasterRules } from '../document-numbering/use-master-rules';
import { listCountryEnablements } from '../reference-data/api';
import { enabledCodesFromAnswer } from '../reference-data/enabled-codes';
import { AddRegistrationType } from '../reference-data/RegistrationNumberTypesTab';
import { currentDisplayTimeZone, wallTimeTextOf } from '../moment';
import { listRegistrationNumberTypes, type BusinessPartyRecord } from './api';
import { partyAnswersDomain } from './party-writes';
import { registrationNumberTypeCandidateConditions } from './registration-number-type-candidates';
import { partyRoleLabels, labelOf } from './presentation';
import {
  effectiveOnboardingDraft,
  onboardingCompaniesOf,
  onboardingPartyDraftOf,
  onboardingPlanText,
  onboardingRelationshipDrafts,
  partyCodeKindOf,
  type PartyOnboardingDraft,
} from './business-party-onboarding';
import { creationIssues, firstProfileOf, instant, relationshipPhase, submissionTime, validTypes } from './party-create';
import { newSession, restoredCreation, storeCreation, type CreationSession } from './party-creation-session';
import { saveCreation } from './party-create-save';
import type { BusinessPartyDraft } from './business-party-form';
import { BasicFields, CreateSection, IdentityFields } from './PartyCreateFields';
import { PartyCreateRelationships, companyCaption } from './PartyCreateRelationships';
import { BusinessPartySimilarParties, useSimilarParties } from './BusinessPartySimilarParties';
import { businessPartyObjectHash } from './business-parties-address';
import './business-party-create.css';

export interface BusinessPartyRegistrationFormProps {
  ourCompanies: readonly BusinessPartyRecord[] | null;
  companyReadFailed: boolean;
  retryCompanies: () => void;
  onRegistered: (sent: BusinessPartyDraft | null) => void;
  onUnsavedChange: (unsaved: boolean) => void;
  onCancel: () => void;
  leaveCreation: MutableRefObject<(() => void) | null>;
}

export function BusinessPartyRegistrationForm(props: BusinessPartyRegistrationFormProps) {
  const scope = useViewScope();
  const tenant = useBoundTenant();
  if (scope === undefined)
    return (
      <div role="status" className="p-5 type-body">
        正在核对登记身份…
      </div>
    );
  // 只设置既有批准事实的录入偏好，不赋予权限，也不生成批准依据。
  const confirmed =
    !!tenant &&
    String(import.meta.env.VITE_PARTY_CONFIRMED_DEFAULT_TENANTS ?? '')
      .split(',')
      .some((t) => t.trim() === tenant);
  return <CreationForm key={scope ?? 'memory'} {...props} scope={scope} confirmed={confirmed} />;
}

function CreationForm({
  ourCompanies,
  companyReadFailed,
  retryCompanies,
  onRegistered,
  onUnsavedChange,
  onCancel,
  leaveCreation,
  scope,
  confirmed,
}: BusinessPartyRegistrationFormProps & { scope: string | null; confirmed: boolean }) {
  const { addToast } = useToast();
  const storage = useMemo(() => viewStorage('sessionStorage', scope), [scope]);
  const [restored] = useState(() => restoredCreation(storage));
  const [session, setSession] = useState<CreationSession>(() => restored ?? newSession(confirmed));
  const [recovered, setRecovered] = useState(!!restored);
  const [storageWarning, setStorageWarning] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<'cancel' | 'duplicate' | 'discard' | null>(null);
  const [generation, increment] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [continueAfter, setContinueAfter] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const running = useRef(false);
  // 打开就能接着打字；接着办上一次没办完的，不抢光标。
  useEffect(() => {
    if (!restored) root.current?.querySelector<HTMLInputElement>('input[aria-label="单位全称"]')?.focus();
  }, []);
  // 图片缩放可能晚于后续输入。回调只合并图片字段，不还原选图时的整份表单。
  const latest = useRef(session);
  useEffect(() => {
    mounted.current = true;
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => {
      mounted.current = false;
      window.clearInterval(timer);
    };
  }, []);
  const { draft: d, profile, progress: job } = session;
  const zone = job?.zone ?? currentDisplayTimeZone();
  const dirty = useMemo(() => JSON.stringify(session) !== JSON.stringify(newSession(confirmed)), [session, confirmed]);
  useEffect(() => {
    onUnsavedChange(dirty || busy);
  }, [dirty, busy, onUnsavedChange]);
  useEffect(() => () => onUnsavedChange(false), [onUnsavedChange]);

  const update = useCallback(
    (s: CreationSession) => {
      if (!mounted.current) throw new Error('已退出登记页');
      latest.current = s;
      setSession(s);
      const modified = JSON.stringify(s) !== JSON.stringify(newSession(confirmed));
      setStorageWarning(!storeCreation(storage, modified ? s : null));
      setError('');
    },
    [storage, confirmed],
  );
  const patch = (v: Partial<PartyOnboardingDraft>) => update({ ...latest.current, draft: { ...latest.current.draft, ...v } });
  const reset = () => {
    update(newSession(confirmed));
    setRecovered(false);
    setAttempted(false);
    setConfiguring(false);
    increment((v) => v + 1);
    setDialog(null);
    setError('');
    requestAnimationFrame(() => {
      root.current?.scrollTo(0, 0);
      root.current?.querySelector<HTMLInputElement>('input[aria-label="单位全称"]')?.focus();
    });
  };
  useLayoutEffect(() => {
    leaveCreation.current = () => {
      if (busy || processing) return;
      if (configuring) {
        setConfiguring(false);
        return;
      }
      if (job && !storeCreation(storage, latest.current)) {
        setStorageWarning(true);
        setError('无法保留进度，请在本页继续办理，或核对已登记内容后结束本次办理。');
        return;
      }
      if (job) setStorageWarning(false);
      if (dirty) setDialog('cancel');
      else onCancel();
    };
    return () => {
      leaveCreation.current = null;
    };
  });
  const companies = ourCompanies?.filter((c) => c.status === 'EFFECTIVE') ?? null;
  const candidates = companies?.map((c) => c.partyId) ?? [];
  const rules = useMasterRules(true);
  const kind = job?.kind ?? partyCodeKindOf(d.roles);
  const rule = rules.answer?.kind === 'outcome' ? rules.answer.body.rules.find((r) => r.kind === kind) : undefined;
  const preview = job?.code || rule?.next || '';
  const country = d.registrationCountry;
  const enabled = useAnswer([partyAnswersDomain, 'create-countries'], listCountryEnablements, { fresh: true });
  const countries = enabledCodesFromAnswer(enabled.answer);
  const typeQuery = useAnswer(
    [partyAnswersDomain, 'new-identity-types', country],
    () => listRegistrationNumberTypes({ ...registrationNumberTypeCandidateConditions('IDENTITY', country), pageSize: 200 }),
    { enabled: !!country, fresh: true },
  );
  const materialize = (at: number) => {
    const filled = effectiveOnboardingDraft(d, preview, candidates);
    if (job || d.ourCompanies !== null) filled.ourCompanies = d.ourCompanies;
    filled.effectiveFrom =
      job && (job.uncertain || d.registeredPartyId) ? job.at : d.specified ? d.effectiveFrom : submissionTime(at, zone);
    return filled;
  };
  const filled = materialize(now);
  const relations = onboardingRelationshipDrafts(filled);
  const profileItem = firstProfileOf(profile, filled, zone);
  const types =
    typeQuery.answer?.kind === 'outcome'
      ? validTypes(typeQuery.answer.body.registrationNumberTypes, country, instant(filled.effectiveFrom, zone) || now)
      : null;
  const locked = busy || !!job?.uncertain;
  const identityLocked = locked || !!d.registeredPartyId;
  const profileLocked = locked || d.profileSaved || !!d.registeredRelationshipIds.length || (!!job && job.step.startsWith('REL-'));
  const canRetry = !!job?.uncertain;
  const similar = useSimilarParties(d, profile, !job);
  const sameName = similar.matches.find((m) => m.rank === 2);
  const problemsAt = (unit: PartyOnboardingDraft, at: number) => {
    const problems = creationIssues({
      draft: unit,
      profile,
      companies: companies ?? [],
      types,
      countries,
      relations: onboardingRelationshipDrafts(unit),
      zone,
      now: at,
    });
    if (!job && d.roles.length && d.ourCompanies?.some((id) => !candidates.includes(id))) {
      problems['onboarding.ourCompanies'] = ['请移除已不可用的合作公司'];
    }
    if (!job && d.partyId && !rule?.allowManual) problems['businessParties[0].partyId'] = ['当前规则不允许手工编码，请清空后自动取号'];
    return problems;
  };
  const issues = attempted ? problemsAt(filled, now) : {};
  useEffect(() => {
    if (!identityLocked && country && types?.length && !d.lifetimeNumbers.length) {
      patch({ lifetimeNumbers: [{ typeCode: types.length === 1 ? types[0].typeCode : '', number: '' }] });
    }
  }, [identityLocked, country, types?.length, d.lifetimeNumbers.length]);
  const showCompany = (id: string) => {
    const c = ourCompanies?.find((row) => row.partyId === id);
    return c ? companyCaption(c) : id;
  };
  const displayTime = submissionTime(now, zone);
  function focusError(key: string) {
    requestAnimationFrame(() => {
      const target = root.current?.querySelector<HTMLElement>('[data-field-path="' + CSS.escape(key) + '"]');
      if (!target) return;
      const group = target.closest('details');
      if (group) group.open = true;
      target.querySelectorAll('details').forEach((s) => (s.open = true));
      target.scrollIntoView({ block: 'center' });
      target.querySelector<HTMLElement>('input:not(:disabled),select:not(:disabled),button:not(:disabled)')?.focus({ preventScroll: true });
    });
  }

  async function submit(again: boolean, duplicateConfirmed = false) {
    if (running.current || processing || !rule) return;
    setDialog(null);
    setError('');
    const at = Date.now();
    setNow(at);
    const unit = materialize(at);
    if (!canRetry) {
      setAttempted(true);
      const errors = problemsAt(unit, at);
      const first = Object.keys(errors)[0];
      if (first) {
        focusError(first);
        return;
      }
      if (sameName && !duplicateConfirmed) {
        setContinueAfter(again);
        setDialog('duplicate');
        return;
      }
    }
    const destination = window.location.hash;
    running.current = true;
    setBusy(true);
    try {
      const result = await saveCreation({ session, filled: unit, rule, zone, checkpoint: update });
      if (!mounted.current) return;
      if (!result.completed) {
        rules.retry();
        setError(result.message || '操作尚未完成，请检查后重试。');
        return;
      }
      const sent = onboardingPartyDraftOf(result.completed);
      storeCreation(storage, null);
      onUnsavedChange(false);
      if (again || window.location.hash !== destination) {
        reset();
        rules.retry();
        addToast({ type: 'success', title: '已登记 ' + sent.name + ' · ' + sent.partyId });
      } else onRegistered(sent);
    } catch {
      if (mounted.current) setError('本次结果待核实，请检查连接并重试原请求。');
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  if (configuring) {
    const back = () => {
      setConfiguring(false);
      typeQuery.retry();
      enabled.retry();
    };
    return <AddRegistrationType initialCountry={country} correcting={null} backLabel="返回新增往来单位" onBack={back} onLanded={back} />;
  }
  const form = { d, patch, issues, locked: identityLocked };
  const profileProps = {
    profile,
    profileLocked,
    changeProfile: (v: Partial<typeof profile>) => {
      if (mounted.current) update({ ...latest.current, profile: { ...latest.current.profile, ...v } });
    },
  };
  const starts = instant(filled.effectiveFrom, zone);
  const future = starts > now;
  const disabled =
    busy || processing || !rule || (!job && !d.partyId && !preview) || similar.pending || (!job && !!d.roles.length && !companies);
  const summary = onboardingPlanText(filled, relations);
  const partial = !!d.registeredPartyId;
  const count = canRetry ? 0 : Object.keys(issues).length;
  const resultText = (id: string, done: boolean) =>
    done ? '已登记' : job?.step === id ? (busy ? '处理中' : job.uncertain ? '待核实' : '未完成') : '待登记';
  const existing = d.registeredPartyId;
  const editableCode = !!rule?.allowManual && !job;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="business-party-create-body min-h-0 flex-1 overflow-y-auto" ref={root} key={generation}>
        <div className="business-party-create-wrap">
          <div className="min-w-0 space-y-4">
            {(recovered || storageWarning || job) && (
              <div className="create-notice flex flex-wrap items-center gap-2" role="status">
                {storageWarning
                  ? '浏览器未能保存草稿，离开前请完成登记。'
                  : job
                    ? '已保留办理进度，请核对下方结果。'
                    : '已恢复本账号在当前标签中的草稿。'}
                <button type="button" disabled={busy || processing} className="create-link" onClick={() => setDialog('discard')}>
                  {job ? '结束本次办理' : '清空草稿'}
                </button>
                {existing && (
                  <a className="create-link" href={businessPartyObjectHash(existing)}>
                    查看单位详情
                  </a>
                )}
              </div>
            )}
            <BasicFields
              {...form}
              {...profileProps}
              preview={preview}
              manual={editableCode || (!job && !!d.partyId)}
              zone={zone}
              processing={processing}
              updateLogo={setProcessing}
            />
            <PartyCreateRelationships
              {...form}
              {...profileProps}
              locked={locked}
              fixed={identityLocked}
              d={{ ...d, ourCompanies: d.ourCompanies ?? onboardingCompaniesOf(d, candidates) }}
              companies={companies}
              companyReadFailed={companyReadFailed}
              retryCompanies={retryCompanies}
              relations={relations}
              time={displayTime}
              now={now}
              zone={zone}
            />
            <IdentityFields
              {...form}
              countries={countries}
              types={types}
              configure={() => {
                if (!processing) setConfiguring(true);
              }}
              reload={() => {
                enabled.retry();
                if (country) typeQuery.retry();
              }}
            />
          </div>
          <aside className="business-party-create-similar min-w-0 space-y-4">
            <CreateSection icon={ClipboardList} title={job ? '办理进度' : '登记预览'}>
              <div className="space-y-2 type-body">
                {job?.step === 'assign' && <div role="status">{busy ? '正在取号…' : '请核实取号结果'}</div>}
                <div className="flex justify-between gap-2">
                  <span className="text-idpxyz-breadcrumb">单位编码</span>
                  <span className="break-all font-mono">{filled.partyId || '待获取'}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span>单位档案</span>
                  <strong>{job ? resultText('party', partial) : future ? '待生效' : d.specified ? '按指定时间' : '保存时生效'}</strong>
                </div>
                {(d.specified || job) && (
                  <div className="text-right type-caption text-idpxyz-breadcrumb">
                    {wallTimeTextOf(filled.effectiveFrom)} · {zone}
                  </div>
                )}
                {profileItem && (
                  <div className="flex justify-between gap-2">
                    <span>首版资料</span>
                    <span>{job ? resultText('profile', d.profileSaved) : '同步登记'}</span>
                  </div>
                )}
                <div className="border-t border-idpxyz-border pt-3">{summary}</div>
                {relations.map((r) => {
                  const done = d.registeredRelationshipIds.includes(r.relationshipId);
                  const phase = relationshipPhase(r, now, zone);
                  return (
                    <div className="flex justify-between gap-2" key={r.relationshipId}>
                      <span className="min-w-0 break-words">
                        {showCompany(r.counterparty)} · {labelOf(partyRoleLabels, r.role)}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 type-caption">
                        {done && <CheckCircle2 size={13} aria-hidden />}
                        {job ? resultText(r.relationshipId, done) : phase}
                      </span>
                    </div>
                  );
                })}
              </div>
            </CreateSection>
            {!job && <BusinessPartySimilarParties result={similar} />}
            <p className="type-caption leading-5 text-idpxyz-breadcrumb">建档后可在单位详情补充联系人、地址、开票及收款资料。</p>
          </aside>
        </div>
      </div>
      <footer className="business-party-create-footer shrink-0 border-t border-idpxyz-border bg-idpxyz-bg">
        <div className="business-party-create-footer-inner flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1 type-body" aria-live="polite">
            {!rule || (!preview && !d.partyId) ? (
              <div>
                编号规则暂不可用{' '}
                <button type="button" className="create-link" onClick={rules.retry}>
                  重新加载
                </button>
              </div>
            ) : error ? (
              <div role="alert" className="text-idpxyz-danger">
                {partial ? '单位已登记，仍有未完成项。' : ''}
                {error}
              </div>
            ) : count ? (
              <button type="button" className="text-left text-idpxyz-danger" onClick={() => focusError(Object.keys(issues)[0])}>
                请检查 {count} 项 · {Object.values(issues)[0][0]}
              </button>
            ) : (
              <span className="text-idpxyz-breadcrumb">
                {busy
                  ? '正在核对并登记…'
                  : job
                    ? '已完成的步骤将保留'
                    : future
                      ? '单位待生效 · ' + wallTimeTextOf(filled.effectiveFrom) + ' · ' + summary
                      : summary}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" disabled={busy || processing} onClick={() => leaveCreation.current?.()}>
              {job ? (storageWarning ? '重试保留进度' : '稍后继续') : '取消'}
            </Button>
            {!job && (
              <Button variant="outline" disabled={disabled} onClick={() => void submit(true)}>
                保存并继续新增
              </Button>
            )}
            <Button className={primaryActionClass} disabled={disabled} onClick={() => void submit(false)}>
              {busy ? (
                '处理中…'
              ) : job ? (
                <>
                  <RotateCw size={14} aria-hidden />
                  {canRetry ? '核实并继续' : '重试未完成项'}
                </>
              ) : (
                '保存并查看'
              )}
            </Button>
          </div>
        </div>
      </footer>
      <ConfirmDialog
        open={dialog !== null}
        renderFooter={confirmDialogFooter}
        tone="warning"
        title={
          dialog === 'duplicate'
            ? '确认是不同单位？'
            : dialog === 'discard'
              ? job
                ? '结束本次办理？'
                : '清空草稿？'
              : job
                ? '保留进度并离开？'
                : '离开新增页？'
        }
        message={
          dialog === 'duplicate'
            ? '名录中已有同名单位 ' + (sameName?.row.partyId ?? '') + '。如为同一单位，请在已有单位下添加合作关系。'
            : job
              ? dialog === 'discard'
                ? '已取出的编码和已完成的登记不会撤销。请先核对结果，结束后未完成的项目需在单位详情中处理。'
                : '已完成的登记不会撤销。在本浏览器标签中 24 小时内可继续办理。'
              : '尚未提交的输入将被清除。'
        }
        confirmLabel={
          dialog === 'duplicate' ? '确认新建' : dialog === 'discard' ? (job ? '结束办理' : '清空') : job ? '保留并离开' : '离开'
        }
        cancelLabel="继续填写"
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          if (dialog === 'duplicate') void submit(continueAfter, true);
          else if (dialog === 'discard') reset();
          else {
            if (job && !storeCreation(storage, latest.current)) {
              setStorageWarning(true);
              setDialog(null);
              setError('浏览器无法保留进度，请在本页完成办理。');
              return;
            }
            if (!job) storeCreation(storage, null);
            onCancel();
          }
        }}
      />
    </div>
  );
}
