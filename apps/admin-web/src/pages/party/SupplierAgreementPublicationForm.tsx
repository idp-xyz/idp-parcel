import { AgreementPeriodFields } from './AgreementPeriodFields';
import { deferredPlan, shortName, scopeCandidates, suggestedServices, templateTerms, renewalIssue } from './agreement-options';
import { draftStart, draftPeriodText } from './agreement-period';
import { planBrief, chargeEvents, chargeSummary } from './agreement-terms';
import { listScopeNames } from './api';
import { SystemVersionField } from './SystemVersionField';
import { useMemo, useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { statusToneText } from '../../components/status-tone';
import { currentDisplayTimeZone } from '../moment';

import { everySupplierAgreement } from './whole-register';
import { AgreementOverlap } from './AgreementOverlap';
import { agreementKnownVersions } from './known-versions';
import type { NewVersionStart } from './new-version';
import { PublicationDraftFlow, type PublicationFormContext } from './PublicationDraftFlow';
import { Field, SearchableSelect, selectClass, useLoaded } from './PublicationFormFields';
import {
  chargeConditionOptions,
  chargeConditionPaths,
  chargeReasonLabels,
  customsChargeReason,
  customsSharesSeveralPlans,
  transportChargeReasons,
} from './charge-conditions';
import { ScopePicker } from './ScopePicker';

import { SupplierLiabilityFields } from './SupplierLiabilityFields';
import { supplierLiabilityPaths } from './supplier-liability-form';
import { useRefdataNames } from '../use-refdata-names';
import { planUsersOf, purchasePlanOptionsOf, type PlanUsers } from './purchase-plan-pin';
import { useCommercialNameDirectory } from './RefLink';
import {
  additionalPurchasePlanPaths,
  emptySupplierAgreementDraft,
  purchasePlanPath,
  purchasePlansOf,
  supplierAgreementFieldPaths,
  supplierAgreementLocalProblems,
  supplierAgreementPayloadOf,
  withPurchasePlans,
  type SupplierAgreementDraft,
} from './supplier-agreement-form';

const noPlanUsers: PlanUsers = new Map();
import { assignMasterCode } from '../document-numbering/master-api';
import { useMasterRules } from '../document-numbering/use-master-rules';
import { masterIssue } from '../document-numbering/master-codes';
import { useAgreementDraft, type AskedTerms } from './use-agreement-draft';
import { useAgreementData } from './use-agreement-data';
import { AgreementDocuments } from './AgreementDocuments';
import { FieldLabel } from '../../components/FieldHelp';
import { registerViewHash } from './business-parties-address';
import { partyServiceCategoryCodes } from './presentation';
import {
  applyTemplate,
  agreementTemplates,
  agreementChoices,
  agreementState,
  checkPlan,
  newProfile,
  serviceNames,
  type AgreementProfile,
} from './agreement-management';
import { agreementInstant } from './agreement-period';
import type { PriceCardRecord } from '../pricing/api';
import { AgreementDiff } from './AgreementDiff';
import type { SupplierAgreementRecord } from './api';

export interface SupplierAgreementPublicationFormProps {
  completionLabel?: string;
  onPublished?: () => void;
  start?: NewVersionStart<SupplierAgreementDraft>;
  initialSupplier?: string;
  initialEntity?: string;
  /** 冲着哪项服务起草的，先勾上它；计费与条款仍由人填。 */
  initialService?: string;
  /** 双方的合作从什么时候开始；协议默认不早于它。 */
  notBefore?: string;
  /** 进来之前定下的几格，比本机草稿新的盖在草稿上。 */
  asked?: AskedTerms;
  source?: SupplierAgreementRecord;
  mode?: 'copy' | 'renew' | 'revise' | 'amend';
}
import { useViewScope } from '../../shell/view-scope';
// 本机草稿按来源认。签约主体由进来的地址指定时才并进去：同一份协议照给两家主体，是两份各写各的草稿；没指定的照旧键，写了一半的
// 旧草稿不会因为键变了而找不回来。
function draftEntity(entity: string, source: SupplierAgreementRecord | undefined, given: string): string[] {
  return given || (source && entity !== source.legalEntity) ? [entity] : [];
}
export function SupplierAgreementPublicationForm(props: SupplierAgreementPublicationFormProps) {
  const scope = useViewScope();
  return scope === undefined ? (
    <p className="m-4 type-body">正在读取草稿…</p>
  ) : (
    <AgreementForm key={scope ?? 'memory'} {...props} scope={scope} />
  );
}
function AgreementForm({
  onPublished,
  completionLabel,
  start,
  initialSupplier = '',
  initialEntity = '',
  initialService = '',
  notBefore = '',
  asked,
  mode,
  source,
  scope,
}: SupplierAgreementPublicationFormProps & { scope: string | null }) {
  useRefdataNames();
  const timeZone = currentDisplayTimeZone();
  const [now] = useState(Date.now);
  const service = (partyServiceCategoryCodes as readonly string[]).includes(initialService) ? initialService : '';
  const initial = start?.draft ?? {
    ...emptySupplierAgreementDraft(),
    ...(service ? { profile: { ...newProfile(), services: [service] } } : {}),
    supplier: initialSupplier,
    legalEntity: initialEntity,
    effectiveStartsAt: draftStart(new Date(now), notBefore, timeZone),
  };
  const local = useAgreementDraft(
    scope,
    initial,
    // 同一对双方的仓储与派送是两份协议，各写各的草稿。
    [mode ?? 'new', source?.objectId, source?.version, initialSupplier, start?.draft.version, ...draftEntity(initial.legalEntity, source, initialEntity), ...(service ? ['service', service] : [])]
      .map((v) => encodeURIComponent(v ?? ''))
      .join('/'),
    asked,
  );
  const { session, patch } = local;
  const [automatic, setAuto] = useState(!initial.objectId && !session.draft.objectId);
  const rules = useMasterRules(!initial.objectId);
  const rule = rules.answer?.kind === 'outcome' ? rules.answer.body.rules.find((r) => r.kind === 'SUPPLIER_AGREEMENT') : undefined;
  const draft = { ...session.draft, objectId: automatic ? session.assigned || rule?.next || '' : session.draft.objectId };
  const [reading, setReading] = useState(false);
  const [issue, setIssue] = useState('');
  const [attempt, setAttempt] = useState(false);
  const profile = draft.profile ?? newProfile();
  const update = (change: Partial<AgreementProfile>) => patch({ profile: { ...profile, ...change } });
  const { directory, loading, cards } = useAgreementData();
  const startAt = Date.parse(agreementInstant(draft.effectiveStartsAt, timeZone) ?? '');
  const endAt = Date.parse(agreementInstant(draft.effectiveEndsAt, timeZone) ?? '');
  const selectedAt = Number.isFinite(startAt) ? startAt : now;
  const { companies, suppliers, relations } = agreementChoices(
    directory ?? { entities: [], parties: [], relations: [] },
    selectedAt,
    now,
    draft.legalEntity,
  );
  const supplier = suppliers.find((p) => p.partyId === draft.supplier);
  const buyer = companies.find((c) => c.legalEntityId === draft.legalEntity);
  const knownAnswer = useLoaded(everySupplierAgreement, { fresh: true });
  const records = knownAnswer?.kind === 'outcome' ? knownAnswer.body : [];
  const loadedScopes = useLoaded(listScopeNames);
  const names = loadedScopes?.kind === 'outcome' ? loadedScopes.body.scopes : [];
  const autoRef = draft.deferPricing && cards && knownAnswer?.kind === 'outcome' ? deferredPlan(draft.objectId, records, cards) : '';
  if (draft.deferPricing) Object.assign(draft, withPurchasePlans([autoRef]));
  const [allServices, setAll] = useState(false);
  const services = suggestedServices(supplier?.serviceCategories ?? [], profile.services);
  const expand = allServices || (!!supplier && !services.length);
  const visibleServices = expand ? partyServiceCategoryCodes : [...new Set([...services, ...profile.services])];
  const changeParties = (entity: string, partner: string) => {
    if (entity === draft.legalEntity && partner === draft.supplier) return;
    setAll(false);
    const suggestion = scopeCandidates(names, records, entity, partner, profile.services, '');
    patch({ legalEntity: entity, supplier: partner, scope: suggestion.recommended, ...withPurchasePlans([]) });
  };
  const plans = purchasePlansOf(draft).map((p) => p.trim());
  const planIssues = plans.map((ref) => checkPlan(ref, draft.scope, Math.max(now, selectedAt), cards));

  const known = knownAnswer?.kind === 'outcome' ? agreementKnownVersions({ agreements: knownAnswer.body }) : null;
  const planUsers = useMemo(() => (knownAnswer?.kind === 'outcome' ? planUsersOf(knownAnswer.body) : noPlanUsers), [knownAnswer]);
  const profilePath = 'supplierAgreement.profile';
  const checks = supplierAgreementLocalProblems(draft, timeZone);
  const errors: Record<string, string[]> = {};
  const requireField = (path: string, condition: unknown, message: string) => {
    if (!condition && !errors[path]) errors[path] = [message];
  };
  if (!automatic && !initial.objectId && !rule?.allowManual) errors.objectId = ['当前规则仅支持自动编号'];
  requireField('objectId', draft.objectId.trim(), automatic ? '未取得编号规则，请刷新或改为手动编号。' : '请输入协议编号');
  if (!automatic && !initial.objectId && knownAnswer?.kind === 'outcome' && knownAnswer.body.some((r) => r.objectId === draft.objectId.trim()))
    errors.objectId = ['已有该编号，请在原协议上续签。'];
  requireField(profilePath, profile.name.trim(), '请填写协议名称');
  requireField(profilePath + '.services', profile.services.length, '请至少选择一项采购服务');
  requireField('supplierAgreement.legalEntity', buyer, '请选择有效的签约主体');
  requireField('supplierAgreement.supplier', supplier, '请选择该主体的有效供应商或承运代理');
  requireField('scope', draft.scope.trim(), '请选择或登记适用范围');
  if (mode === 'renew' && source) {
    const reason = renewalIssue(source, records, new Set(), now);
    if (reason) errors.objectId = [reason];
    const boundary = source.agreementEffectiveEndsAt ?? source.effectiveEndsAt;
    if (boundary && startAt < Date.parse(boundary)) errors.effectiveStartsAt = ['续签日期与原协议重叠。如需提前调整，请使用条款变更。'];
  }
  if (
    mode === 'amend' &&
    source &&
    (!source.contentRegistered ||
      agreementState(source, now) !== '已生效' ||
      records.some((o) => o.objectId === source.objectId && Date.parse(o.publishedAt) > Date.parse(source.publishedAt)))
  )
    errors.objectId = ['请从最新的生效版本变更条款'];
  if (mode === 'amend' && source && startAt <= Date.parse(source.agreementEffectiveStartsAt ?? source.effectiveStartsAt))
    errors.effectiveStartsAt = ['变更需晚于原版本的生效时刻。'];
  requireField('effectiveStartsAt', Number.isFinite(startAt), '请填写生效时间');
  if (draft.effectiveEndsAt) requireField('effectiveEndsAt', endAt > Math.max(now, selectedAt), '截止时间须晚于生效时间和当前时间');
  requireField(
    'reminder',
    Number.isInteger(profile.reminderDays) && profile.reminderDays >= 0 && profile.reminderDays <= 365,
    '请填写 0 到 365 的整数',
  );
  const refs = new Set<string>();
  plans.forEach((ref, i) => {
    const id = ref.split('@')[0];
    if (!ref)
      errors[purchasePlanPath(i)] = [
        draft.deferPricing ? '无法生成方案编号，请核对协议编号及价格表读取权限' : '请选择已有价格表、填写编号或选择稍后配置',
      ];
    else if (refs.has(id)) errors[purchasePlanPath(i)] = ['该价格方案已约定，请删除重复行'];
    else if (!['', '待配置价格表', '待核对'].includes(planIssues[i])) errors[purchasePlanPath(i)] = [planIssues[i]];
    refs.add(id);
  });
  if (customsSharesSeveralPlans(draft.chargeConditions, plans.length))
    errors['supplierAgreement.chargeConditions'] = ['报关计费只支持一张价格表，请移除多余价格表或拆分协议。'];
  if (draft.deferPricing && !autoRef) errors[purchasePlanPath(0)] = ['请确认编号规则、协议和价格表均已读取。'];
  const indices = (profile.documents ?? []).map((d) => d.libraryIndex.trim());
  if (indices.some((v) => !v) || new Set(indices).size !== indices.length) errors.documents = ['附件须填写唯一的档案索引'];
  const issues = { ...errors, ...checks };
  const blockers = Object.keys(issues).length;
  const checkForm = () => {
    setAttempt(true);
    requestAnimationFrame(() => {
      const first = document.querySelector<HTMLElement>('[data-agreement-form] [data-field-path="' + Object.keys(issues)[0] + '"]');
      first?.closest('details')?.setAttribute('open', '');
      first?.scrollIntoView({ block: 'center' });
      first?.querySelector<HTMLElement>('input,select,button')?.focus({ preventScroll: true });
    });
  };
  const beforeSubmit = async () => {
    if (!automatic || session.assigned) return true;
    if (!rule) return false;
    const result = await assignMasterCode(rule, session.requestId);
    if (result.kind !== 'outcome' || result.body.outcome !== 'ASSIGNED' || !result.body.code) {
      setIssue(result.kind === 'outcome' ? masterIssue(result.body) || '编号分配失败，请刷新规则。' : '取号结果待核对，请重试。');
      rules.retry();
      return false;
    }
    local.save({ ...session, assigned: result.body.code });
    if (result.body.code !== draft.objectId) {
      setIssue('编号已更新，请核对新编号并重新预览。');
      return false;
    }
    setIssue('');
    return true;
  };
  const payload = supplierAgreementPayloadOf(draft, timeZone);
  const pricingNote = planIssues.find(Boolean);
  const activeRelation = relations.filter((r) => r.holderId === draft.supplier);
  const expires = activeRelation.every((r) => r.effectiveEndsAt && (!draft.effectiveEndsAt || Date.parse(r.effectiveEndsAt) < endAt));
  const fixed = mode === 'revise' ? initial.version : undefined;
  return (
    <PublicationDraftFlow
      kind="SUPPLIER_AGREEMENT"
      title="新增供应商协议"
      awaitingFile={reading}
      fixedVersion={fixed}
      autoNumbered={automatic}
      beforeSubmit={beforeSubmit}
      onSubmitted={local.clear}
      assemblePayload={() => payload}
      localProblems={attempt ? issues : {}}
      fieldPaths={[
        ...supplierAgreementFieldPaths,
        profilePath,
        profilePath + '.services',
        'documents',
        'reminder',
        ...additionalPurchasePlanPaths(draft),
        ...chargeConditionPaths(draft.chargeConditions),
        ...supplierLiabilityPaths(draft.liability),
      ]}
      onPublished={onPublished}
      completionLabel={completionLabel}
      prefilledFrom={start?.from}
      prefilledCaution={start?.caution}
      versionNote={initial.objectId ? <AgreementOverlap known={known} payload={payload} /> : null}
      onPreviewCheck={() => {
        if (blockers) {
          checkForm();
          return false;
        }
        return true;
      }}
      comparison={
        source && payload.supplierAgreement ? (
          <AgreementDiff
            renewal={mode === 'renew' || mode === 'amend'}
            previous={source}
            current={{
              ...source,
              ...payload.supplierAgreement,
              version: '',
              effectiveEndsAt: payload.effectiveEndsAt,
              agreementScope: draft.scope,
              agreementEffectiveStartsAt: payload.effectiveStartsAt,
              agreementEffectiveEndsAt: payload.effectiveEndsAt,
              additionalPurchasePlans: payload.supplierAgreement.additionalPurchasePlans,
              liability: payload.supplierAgreement.liability,
              chargeConditions: payload.supplierAgreement.chargeConditions,
            }}
          />
        ) : null
      }
      pricingNote={pricingNote}
      draftActions={
        <>
          <span className="mr-auto type-body text-idpxyz-textMuted" role="status">
            {local.notice}
          </span>
          {attempt && blockers ? (
            <button type="button" onClick={checkForm} className="type-body text-idpxyz-danger">
              请核对 {blockers} 项 · {Object.values(issues)[0]?.[0]}
            </button>
          ) : null}
          {issue ? (
            <span className="type-body text-idpxyz-danger" role="alert">
              {issue}
            </span>
          ) : null}
          <Button
            variant="ghost"
            onClick={() => {
              if (window.confirm('清除本标签页保存的草稿并重置表单？')) {
                setReading(false);
                local.discard();
                setAuto(!initial.objectId);
                setAttempt(false);
                setIssue('');
              }
            }}
          >
            清空草稿
          </Button>
          <Button variant="outline" onClick={() => local.save(session, true)}>
            保存草稿
          </Button>
        </>
      }
    >
      {({ problems, locked, versionNote }: PublicationFormContext) => (
        <div data-agreement-form className="sa-form">
          <div className="sa-fields">
            {!start && !locked ? (
              <div className="flex items-center gap-2 flex-wrap">
                <FieldLabel label="常用模板" help="模板预填服务和计费条件，干线默认为空运。请按实际协议核对后提交。" />
                {agreementTemplates.map((t) => (
                  <Button
                    size="sm"
                    variant="outline"
                    key={t.service}
                    onClick={() => {
                      if (
                        (profile.services.length || Object.values(draft.chargeConditions).some(Boolean)) &&
                        !window.confirm('用模板替换当前采购服务和计费条件？')
                      )
                        return;
                      patch(applyTemplate(t, profile));
                    }}
                  >
                    {t.name}
                  </Button>
                ))}
              </div>
            ) : null}
            <section className="flex flex-col gap-3">
              <h3 className="type-value font-medium">签约信息</h3>
              <div className="grid gap-3 md:grid-cols-2">
                <Field label="签约主体 *" path="supplierAgreement.legalEntity" problems={problems} as="div">
                  <SearchableSelect
                    ariaLabel="签约主体"
                    emptyLabel="请选择我方公司"
                    value={draft.legalEntity}
                    options={companies.map((e) => ({ value: e.legalEntityId, label: (e.partyName ?? e.partyId) + ' · ' + e.legalEntityId }))}
                    disabled={locked || !directory || mode === 'renew' || mode === 'amend'}
                    onChange={(entity) =>
                      changeParties(
                        entity,
                        agreementChoices(directory!, selectedAt, now, entity).suppliers.some((p) => p.partyId === draft.supplier)
                          ? draft.supplier
                          : '',
                      )
                    }
                  />
                </Field>
                <Field label="供应商 *" path="supplierAgreement.supplier" problems={problems} as="div">
                  <SearchableSelect
                    ariaLabel="供应商"
                    emptyLabel={buyer ? '请选择有效供应商' : '请先选择签约主体'}
                    value={draft.supplier}
                    options={suppliers.map((p) => ({ value: p.partyId, label: p.partyName + ' · ' + p.partyId }))}
                    disabled={!buyer || locked || mode === 'renew' || mode === 'amend'}
                    unknownNote="请核对合作关系"
                    onChange={(id) => changeParties(draft.legalEntity, id)}
                  />
                </Field>
              </div>
              {!directory ? (
                <p className="type-body text-idpxyz-textMuted">
                  {loading ? '正在核对签约资格…' : '无法核对签约主体和供应关系，请刷新后重试。'}
                </p>
              ) : !locked ? (
                <div className="flex items-center justify-between gap-2 type-body text-idpxyz-textMuted">
                  <span>
                    {buyer
                      ? suppliers.length + ' 家符合条件' + (supplier && expires ? ' · 合作关系早于协议结束，请及时续期' : '')
                      : '仅显示签约主体的供应商和承运代理'}
                  </span>
                  <a className="text-idpxyz-breadcrumb" href={registerViewHash('#/business-parties', 'party-relationship')}>
                    新增合作关系 ↗
                  </a>
                </div>
              ) : null}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="协议名称 *" path={profilePath} problems={problems}>
                  <Input
                    value={profile.name}
                    maxLength={120}
                    disabled={locked}
                    placeholder="例如 上海至洛杉矶空运采购协议"
                    onChange={(e) => update({ name: e.target.value })}
                  />
                </Field>
                <Field label="外部合同号" help="使用双方签署文件上的合同编号，便于查找原件。" path="contractNumber" problems={problems}>
                  <Input
                    value={profile.contractNumber ?? ''}
                    maxLength={100}
                    disabled={locked}
                    placeholder="选填"
                    onChange={(e) => update({ contractNumber: e.target.value })}
                  />
                </Field>
                <Field label="协议编号 *" path="objectId" problems={problems} as="div">
                  <div className="flex gap-2">
                    <Input
                      aria-label="协议编号"
                      value={draft.objectId}
                      disabled={locked || automatic || !!initial.objectId}
                      className="font-mono type-value"
                      onChange={(e) => patch({ objectId: e.target.value })}
                    />
                    {!initial.objectId && !session.assigned && (rule?.allowManual || !automatic) ? (
                      <Button
                        variant="ghost"
                        className="shrink-0 whitespace-nowrap"
                        disabled={locked}
                        onClick={() => {
                          setAuto(!automatic);
                          patch({ objectId: '' });
                        }}
                      >
                        {automatic ? '手动输入' : '自动编号'}
                      </Button>
                    ) : null}
                  </div>
                </Field>
                {fixed ? (
                  <div className="type-body">
                    修订版本<p className="mt-1 font-mono">{fixed}</p>
                  </div>
                ) : (
                  <SystemVersionField compact />
                )}
              </div>
              <AgreementPeriodFields key={session.requestId} {...{ draft, patch, problems, locked }} />
              {draft.effectiveEndsAt ? (
                <Field label="到期前提醒（天）" path="reminder" help="提前 0 至 365 天在供应商与采购里提醒，0 表示关闭提醒。" problems={problems}>
                  <Input
                    className="max-w-40"
                    type="number"
                    min={0}
                    max={365}
                    value={profile.reminderDays}
                    disabled={locked}
                    onChange={(e) => update({ reminderDays: Number(e.target.value) })}
                  />
                </Field>
              ) : null}
              {versionNote}
            </section>
            <section className="flex flex-col gap-3">
              <h3 className="type-value font-medium">采购内容</h3>
              <Field label="采购服务 *" path={profilePath + '.services'} as="div" problems={problems}>
                <div className="flex flex-wrap gap-2">
                  {visibleServices.map((code) => (
                    <label
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-idpxyz-border px-2 py-1 type-body has-[:checked]:border-idpxyz-accent has-[:checked]:text-idpxyz-accent"
                      key={code}
                    >
                      <input
                        type="checkbox"
                        disabled={locked}
                        checked={profile.services.includes(code)}
                        onChange={(e) =>
                          update({ services: e.target.checked ? [...profile.services, code] : profile.services.filter((s) => s !== code) })
                        }
                      />
                      {serviceNames([code])}
                    </label>
                  ))}
                  {!supplier ? <span className="type-body text-idpxyz-textMuted">选择供应商后显示推荐服务</span> : null}
                  {services.length && services.length < partyServiceCategoryCodes.length ? (
                    <Button size="sm" variant="ghost" disabled={locked} onClick={() => setAll(!allServices)}>
                      {allServices ? '仅看推荐和已选' : '更多服务'}
                    </Button>
                  ) : null}
                </div>
              </Field>
              <ScopePicker
                key={draft.legalEntity + '|' + draft.supplier}
                suggest={(options) => scopeCandidates(options, records, draft.legalEntity, draft.supplier, profile.services, draft.scope)}
                note={supplier ? '按签约主体筛选，优先推荐该供应商已有的业务范围。' : undefined}
                automatic
                label="适用范围 *"
                path="scope"
                alsoPaths={['supplierAgreement.scope']}
                problems={problems}
                value={draft.scope}
                locked={locked || !supplier}
                onChange={(scope) => patch({ scope })}
              />
            </section>
            <PurchasePlanFields
              draft={draft}
              patch={patch}
              problems={problems}
              locked={locked}
              users={planUsers}
              cards={cards}
              at={Math.max(now, selectedAt)}
            />
            <ChargeConditionFields draft={draft} patch={patch} problems={problems} locked={locked} />
            <details className="sa-optional" open={Object.keys(problems).some((k) => k.startsWith('supplierAgreement.liability')) || undefined}>
              <summary>
                责任与索赔条款{' '}
                <span>
                  索赔期限 {draft.liability.claimLimits.length} 项 · 赔偿标准 {draft.liability.compensations.length} 项
                </span>
              </summary>
              {!draft.liability.claimLimits.length ? (
                <div className="flex flex-wrap items-center gap-2 type-body">
                  可选模板 · 从承运或办理之日起，按发出日计算
                  {[
                    [30, 7],
                    [60, 14],
                  ].map(([days, notice]) => (
                    <Button
                      key={days}
                      variant="outline"
                      disabled={locked}
                      size="sm"
                      onClick={() => patch({ liability: { ...draft.liability, claimLimits: [templateTerms(days, notice)] } })}
                    >
                      {notice} 天通知 · {days} 天索赔
                    </Button>
                  ))}
                </div>
              ) : null}
              <SupplierLiabilityFields
                liability={draft.liability}
                problems={problems}
                locked={locked}
                onChange={(liability) => patch({ liability })}
              />
            </details>
            <div data-field-path="documents">
              <AgreementDocuments
                key={session.requestId}
                archived={records.flatMap((r) => r.profile?.documents ?? [])}
                documents={profile.documents ?? []}
                locked={locked}
                onChange={local.updateDocuments}
                reading={reading}
                onReading={setReading}
              />
              {problems.documents ? <span className="type-body text-idpxyz-danger">{problems.documents[0]}</span> : null}
            </div>
          </div>
          <aside className="flex min-w-0 flex-col gap-3 rounded-md border border-idpxyz-border p-4 type-body xl:sticky xl:top-4">
            <h3 className="type-value font-medium">协议摘要</h3>
            {Object.entries({
              签约主体: shortName(directory?.parties.find((p) => p.partyId === buyer?.partyId)) ?? buyer?.partyName,
              供应商: shortName(supplier),
              采购服务: serviceNames(profile.services),
              有效期: draftPeriodText(draft.effectiveStartsAt, draft.effectiveEndsAt),
              价格方式: draft.deferPricing ? '稍后配置' : planBrief(plans),
              计费条件: !supplier ? '待选择供应商' : chargeSummary({ profile, chargeConditions: payload.supplierAgreement?.chargeConditions }),
            }).map(([k, v]) => (
              <div key={k} className="break-words">
                <p className="mb-1 type-caption text-idpxyz-textMuted">{k}</p>
                {v || '待填写'}
              </div>
            ))}
            {plans.some(Boolean) && !!pricingNote ? (
              <p className="border-t border-idpxyz-border pt-3 text-idpxyz-breadcrumb">
                {pricingNote}。
                {profile.services.length === 1 && profile.services[0] === 'WAREHOUSING' ? '仓储费用按清单核对。' : '价格条件齐备后才能计价。'}
              </p>
            ) : null}
            {automatic && !session.assigned ? <p className="type-caption text-idpxyz-textMuted">编号为预览值，提交审批时分配。</p> : null}
          </aside>
        </div>
      )}
    </PublicationDraftFlow>
  );
}
interface SectionProps {
  draft: SupplierAgreementDraft;
  patch: (change: Partial<SupplierAgreementDraft>) => void;
  problems: Record<string, string[]>;
  locked: boolean;
}

function PurchasePlanFields({
  draft,
  patch,
  problems,
  locked,
  users,
  cards,
  at,
}: SectionProps & { users: PlanUsers; cards: PriceCardRecord[] | null; at: number }) {
  const plans = purchasePlansOf(draft);
  const names = useCommercialNameDirectory();
  const options = purchasePlanOptionsOf(cards ?? [], {
    scope: draft.scope,
    now: new Date(at),
    supplier: draft.supplier,
    users,
    supplierName: (s) => names.parties.get(s) ?? s,
  });
  const set = (i: number, value: string) => patch(withPurchasePlans(plans.map((old, n) => (n === i ? value : old))));
  return (
    <section className="flex flex-col gap-3">
      <h3 className="type-value font-medium">采购价格</h3>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant={draft.deferPricing ? 'outline' : 'default'}
          aria-pressed={!draft.deferPricing}
          size="sm"
          disabled={locked}
          onClick={() => patch({ deferPricing: false })}
        >
          选择或指定价格表
        </Button>
        <Button
          variant={draft.deferPricing ? 'default' : 'outline'}
          aria-pressed={!!draft.deferPricing}
          size="sm"
          disabled={locked}
          onClick={() => patch({ deferPricing: true })}
        >
          稍后配置
        </Button>
      </div>
      {draft.deferPricing ? (
        <Field label="拟用采购方案编号" as="div" path={purchasePlanPath(0)} problems={problems}>
          <p className="type-body">
            <strong>{draft.purchasePlan || '等待编号'}</strong> · 随价调整，此处仅记录方案引用，后续须按编号与业务范围配置价格表。
          </p>
        </Field>
      ) : (
        <>
          {plans.map((ref, i) => {
            const [id, pin] = ref.split('@');
            const note = ref ? checkPlan(ref.trim(), draft.scope, at, cards) : '';
            return (
              <div key={i} className="flex flex-col gap-1">
                <Field
                  as="div"
                  label={plans.length === 1 ? '采购价格表 *' : '采购价格表 ' + (i + 1) + ' *'}
                  path={purchasePlanPath(i)}
                  problems={problems}
                >
                  <div className="grid items-start gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_auto]">
                    <div className="flex min-w-0 flex-col gap-1">
                      {options.length ? (
                        <SearchableSelect
                          ariaLabel="选择采购价格表"
                          options={options}
                          value={options.some((o) => o.value === ref) ? ref : ''}
                          onChange={(v) => set(i, v)}
                          disabled={locked}
                          emptyLabel="选择价格表或在下方填写编号"
                        />
                      ) : null}
                      <Input
                        aria-label={'价格表编号 ' + (i + 1)}
                        placeholder="填写采购价格表编号"
                        disabled={locked}
                        value={id}
                        onChange={(e) => set(i, e.target.value + (pin !== undefined ? '@' + pin : ''))}
                      />
                    </div>
                    <select
                      className={selectClass}
                      aria-label={'价格方式 ' + (i + 1)}
                      value={pin === undefined ? 'follow' : 'lock'}
                      disabled={locked}
                      onChange={(e) => set(i, id + (e.target.value === 'lock' ? '@' : ''))}
                    >
                      <option value="follow">随价调整</option>
                      <option value="lock">锁定版本</option>
                    </select>
                    {plans.length > 1 ? (
                      <Button variant="ghost" disabled={locked} onClick={() => patch(withPurchasePlans(plans.filter((_, n) => n !== i)))}>
                        移除
                      </Button>
                    ) : null}
                    {pin !== undefined ? (
                      <Input
                        aria-label={'锁定版本 ' + (i + 1)}
                        placeholder="价格表版本，如 v1"
                        value={ref.slice(ref.indexOf('@') + 1)}
                        disabled={locked}
                        onChange={(e) => set(i, id + '@' + e.target.value)}
                      />
                    ) : null}
                  </div>
                </Field>
                {note ? (
                  <span className="type-body text-idpxyz-breadcrumb">
                    {note === '待配置价格表' ? '待配置价格表，可先签约。后续须按此编号、范围和版本发布采购价卡。' : note}
                  </span>
                ) : null}
                {users.get(id)?.some((s) => s !== draft.supplier) ? (
                  <span className="type-body text-idpxyz-breadcrumb">其他供应商也在使用该价格表，请核对适用对象。</span>
                ) : null}
              </div>
            );
          })}
          <div>
            <Button
              variant="outline"
              disabled={locked || customsSharesSeveralPlans(draft.chargeConditions, 2)}
              onClick={() => patch(withPurchasePlans([...plans, '']))}
            >
              添加价格表引用
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
function ChargeConditionFields({ draft, patch, problems, locked }: SectionProps) {
  const customsChoice = draft.chargeConditions[customsChargeReason] ?? '';
  const nothingWritten = !Object.values(draft.chargeConditions).some(Boolean);
  const services = draft.profile?.services ?? [];
  const [all, showAll] = useState(false);
  const showTransport =
    all ||
    services.some((s) => !['CUSTOMS_BROKERAGE', 'WAREHOUSING', 'INSURANCE'].includes(s)) ||
    transportChargeReasons.some((c) => draft.chargeConditions[c]);
  const showCustoms = all || services.some((s) => s === 'CUSTOMS_BROKERAGE' || s === 'END_TO_END') || !!customsChoice;
  const choiceOf = (reason: string) => (
    <label key={reason} className="flex flex-col gap-1">
      <span className="type-body text-idpxyz-text">{chargeEvents[reason] ?? chargeReasonLabels[reason]}</span>
      <select
        className={selectClass}
        value={draft.chargeConditions[reason] ?? ''}
        disabled={locked}
        onChange={(event) => patch({ chargeConditions: { ...draft.chargeConditions, [reason]: event.target.value } })}
      >
        {chargeConditionOptions(reason).map((option) => (
          <option key={option.value} value={option.value}>
            {option.value === '' ? '未约定' : option.value === 'NOT_CHARGED' ? '不计费' : option.label}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h3 className="type-value font-medium text-idpxyz-text">计费条件</h3>
        <p className="mt-1 type-caption text-idpxyz-textMuted">
          {services.includes('WAREHOUSING')
            ? '仓储费用按清单核对，在供应商账单中登记。'
            : !services.length
              ? '选择采购服务后显示适用的计费项目。'
              : '未约定的项目不会自动计费。'}
        </p>
      </div>
      <Field
        label="计费依据"
        path="supplierAgreement.chargeConditions"
        alsoPaths={chargeConditionPaths(draft.chargeConditions).slice(1)}
        problems={problems}
        as="div"
      >
        <div className="flex flex-col gap-4">
          {showTransport ? (
            <div className="flex flex-col gap-2">
              <p className="type-caption text-idpxyz-textMuted">运输</p>
              <div className="grid sm:grid-cols-2 gap-3">{transportChargeReasons.map(choiceOf)}</div>
            </div>
          ) : null}
          {showCustoms ? (
            <div className="flex flex-col gap-2">
              <p className="type-caption text-idpxyz-textMuted">报关</p>
              <div className="grid sm:grid-cols-2 gap-3">
                {choiceOf(customsChargeReason)}
                {customsChoice === 'PER_DECLARATION' ? (
                  <p className="self-end type-body text-idpxyz-breadcrumb">请配套选择按票计价的采购价格表。</p>
                ) : null}
              </div>
              {customsSharesSeveralPlans(draft.chargeConditions, purchasePlansOf(draft).length) ? (
                <p className={`type-body ${statusToneText.warning}`}>报关计费须唯一确定采购价格表，请拆分协议或移除多余价格表。</p>
              ) : null}
            </div>
          ) : null}
          {(!showTransport || !showCustoms) && !locked ? (
            <Button variant="ghost" onClick={() => showAll(true)}>
              查看全部计费项目
            </Button>
          ) : null}
          {nothingWritten && (showTransport || showCustoms) ? (
            <p className={`type-body ${statusToneText.warning}`}>尚未约定自动计费条件。</p>
          ) : null}
        </div>
      </Field>
    </section>
  );
}
