import { SystemVersionField } from './SystemVersionField';
import { useMemo, useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { statusToneText } from '../../components/status-tone';
import { currentDisplayTimeZone } from '../moment';

import { everySupplierAgreement } from './whole-register';
import { ExistingVersionsNote } from './ExistingVersionsNote';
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
import { WallTimeField } from './party-registration-fields';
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
import { useAgreementDraft } from './use-agreement-draft';
import { useAgreementData } from './use-agreement-data';
import { AgreementDocuments } from './AgreementDocuments';
import { FieldLabel } from '../../components/FieldHelp';
import { registerViewHash } from './business-parties-address';
import { partyServiceCategoryLabels, partyServiceCategoryCodes } from './presentation';
import {
  applyTemplate,
  agreementTemplates,
  agreementChoices,
  checkPlan,
  newProfile,
  serviceNames,
  type AgreementProfile,
} from './agreement-management';
import { wallMomentOf } from './publication-form-shared';
import { wallTimeOf } from '../moment';
import type { PriceCardRecord } from '../pricing/api';
import { AgreementDiff } from './AgreementDiff';
import type { SupplierAgreementRecord } from './api';

export interface SupplierAgreementPublicationFormProps {
  onPublished?: () => void;
  start?: NewVersionStart<SupplierAgreementDraft>;
  initialSupplier?: string;
  source?: SupplierAgreementRecord;
  mode?: 'copy' | 'renew' | 'revise';
}
import { useViewScope } from '../../shell/view-scope';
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
  start,
  initialSupplier = '',
  mode,
  source,
  scope,
}: SupplierAgreementPublicationFormProps & { scope: string | null }) {
  useRefdataNames();
  const timeZone = currentDisplayTimeZone();
  const [now] = useState(Date.now);
  const initial = start?.draft ?? {
    ...emptySupplierAgreementDraft(),
    supplier: initialSupplier,
    effectiveStartsAt: wallTimeOf(new Date(now), timeZone),
  };
  const local = useAgreementDraft(
    scope,
    initial,
    [mode ?? 'new', source?.objectId, source?.version, initialSupplier, start?.draft.version].map((v) => encodeURIComponent(v ?? '')).join('/'),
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
  const startAt = Date.parse(wallMomentOf(draft.effectiveStartsAt, timeZone));
  const endAt = Date.parse(wallMomentOf(draft.effectiveEndsAt, timeZone));
  const selectedAt = Number.isFinite(startAt) ? startAt : now;
  const { companies, suppliers, relations } = agreementChoices(
    directory ?? { entities: [], parties: [], relations: [] },
    selectedAt,
    now,
    draft.legalEntity,
  );
  const supplier = suppliers.find((p) => p.partyId === draft.supplier);
  const buyer = companies.find((c) => c.legalEntityId === draft.legalEntity);
  const plans = purchasePlansOf(draft).map((p) => p.trim());
  const planIssues = plans.map((ref) => checkPlan(ref, draft.scope, Math.max(now, selectedAt), cards));
  const knownAnswer = useLoaded(everySupplierAgreement);
  const known = knownAnswer?.kind === 'outcome' ? agreementKnownVersions({ agreements: knownAnswer.body }) : null;
  const planUsers = useMemo(() => (knownAnswer?.kind === 'outcome' ? planUsersOf(knownAnswer.body) : noPlanUsers), [knownAnswer]);
  const profilePath = 'supplierAgreement.profile';
  const checks = supplierAgreementLocalProblems(draft, timeZone);
  const errors: Record<string, string[]> = {};
  const requireField = (path: string, condition: unknown, message: string) => {
    if (!condition) errors[path] = [message];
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
    if (!ref) errors[purchasePlanPath(i)] = ['请选择或填写价格表编号'];
    else if (refs.has(id)) errors[purchasePlanPath(i)] = ['该价格方案已约定，请删除重复行'];
    else if (!['', '待配置价格表', '待核对'].includes(planIssues[i])) errors[purchasePlanPath(i)] = [planIssues[i]];
    refs.add(id);
  });
  if (customsSharesSeveralPlans(draft.chargeConditions, plans.length))
    errors['supplierAgreement.chargeConditions'] = ['报关计费只支持一张价格表，请移除多余价格表或拆分协议。'];
  const indices = (profile.documents ?? []).map((d) => d.libraryIndex.trim());
  if (indices.some((v) => !v) || new Set(indices).size !== indices.length) errors.documents = ['附件须填写唯一的档案索引'];
  const issues = { ...errors, ...checks };
  const blockers = Object.keys(issues).length;
  const checkForm = () => {
    setAttempt(true);
    requestAnimationFrame(() => {
      const first = document.querySelector<HTMLElement>('[data-agreement-form] [data-field-path="' + Object.keys(issues)[0] + '"]');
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
  const activeRelation = relations.filter((r) => r.holderId === draft.supplier);
  const expires = activeRelation.every((r) => r.effectiveEndsAt && (!draft.effectiveEndsAt || Date.parse(r.effectiveEndsAt) < endAt));
  const fixed = mode === 'revise' ? initial.version : undefined;
  return (
    <PublicationDraftFlow
      kind="SUPPLIER_AGREEMENT"
      title="新增供应商协议"
      awaitingFile={reading}
      fixedVersion={fixed}
      beforeSubmit={beforeSubmit}
      onSubmitted={local.clear}
      assemblePayload={() => payload}
      localProblems={attempt ? issues : checks}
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
      prefilledFrom={start?.from}
      prefilledCaution={start?.caution}
      versionNote={
        initial.objectId && !fixed ? (
          <ExistingVersionsNote
            known={known}
            objectId={draft.objectId}
            version={draft.version}
            startsAt={draft.effectiveStartsAt}
            endsAt={draft.effectiveEndsAt}
            timeZone={timeZone}
          />
        ) : null
      }
      onPreviewCheck={() => {
        if (blockers) {
          checkForm();
          return false;
        }
        return true;
      }}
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
        <div data-agreement-form className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_15rem]">
          <div className="flex min-w-0 flex-col gap-5 [&>section]:border-t [&>section]:border-idpxyz-border [&>section]:pt-4">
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
              <h3 className="type-value font-medium">基本信息</h3>
              <div className="grid gap-3 md:grid-cols-2">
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
                  <SystemVersionField />
                )}
                <WallTimeField
                  label="生效时间 *"
                  path="effectiveStartsAt"
                  alsoPaths={['supplierAgreement.effectiveStartsAt']}
                  problems={problems}
                  value={draft.effectiveStartsAt}
                  locked={locked}
                  timeZone={timeZone}
                  plain
                  onChange={(effectiveStartsAt) => patch({ effectiveStartsAt })}
                />
                <WallTimeField
                  label="截止时间"
                  path="effectiveEndsAt"
                  alsoPaths={['supplierAgreement.effectiveEndsAt']}
                  problems={problems}
                  value={draft.effectiveEndsAt}
                  locked={locked}
                  timeZone={timeZone}
                  help="截止时刻起不再适用。留空表示长期有效。"
                  plain
                  onChange={(effectiveEndsAt) => patch({ effectiveEndsAt })}
                />
                <Field label="签约主体 *" path="supplierAgreement.legalEntity" problems={problems} as="div">
                  <SearchableSelect
                    ariaLabel="签约主体"
                    emptyLabel="请选择我方公司"
                    value={draft.legalEntity}
                    options={companies.map((e) => ({ value: e.legalEntityId, label: (e.partyName ?? e.partyId) + ' · ' + e.legalEntityId }))}
                    disabled={locked || !directory || mode === 'renew'}
                    onChange={(legalEntity) =>
                      patch({
                        legalEntity,
                        supplier: agreementChoices(directory!, selectedAt, now, legalEntity).suppliers.some((p) => p.partyId === draft.supplier)
                          ? draft.supplier
                          : '',
                      })
                    }
                  />
                </Field>
                <Field label="供应商 *" path="supplierAgreement.supplier" problems={problems} as="div">
                  <SearchableSelect
                    ariaLabel="供应商"
                    emptyLabel={buyer ? '请选择有效供应商' : '请先选择签约主体'}
                    value={draft.supplier}
                    options={suppliers.map((p) => ({ value: p.partyId, label: p.partyName + ' · ' + p.partyId }))}
                    disabled={!buyer || locked || mode === 'renew'}
                    unknownNote="请核对合作关系"
                    onChange={(supplier) => patch({ supplier })}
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
              <Field label="采购服务 *" path={profilePath + '.services'} as="div" problems={problems}>
                <div className="flex flex-wrap gap-2">
                  {partyServiceCategoryCodes.map((code) => (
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
                      {partyServiceCategoryLabels[code]}
                    </label>
                  ))}
                </div>
              </Field>
              <ScopePicker
                automatic
                label="适用范围 *"
                path="scope"
                alsoPaths={['supplierAgreement.scope']}
                problems={problems}
                value={draft.scope}
                locked={locked}
                onChange={(scope) => patch({ scope })}
              />
              {draft.effectiveEndsAt ? (
                <Field label="到期前提醒（天）" path="reminder" help="提前 0 至 365 天在协议列表提醒，0 表示关闭提醒。" problems={problems}>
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
            <SupplierLiabilityFields
              liability={draft.liability}
              problems={problems}
              locked={locked}
              onChange={(liability) => patch({ liability })}
            />
            <div data-field-path="documents">
              <AgreementDocuments
                key={session.requestId}
                documents={profile.documents ?? []}
                locked={locked}
                onChange={local.updateDocuments}
                reading={reading}
                onReading={setReading}
              />
              {problems.documents ? <span className="type-body text-idpxyz-danger">{problems.documents[0]}</span> : null}
            </div>
            {source && payload.supplierAgreement ? (
              <AgreementDiff
                previous={source}
                current={{
                  ...source,
                  ...payload.supplierAgreement,
                  effectiveEndsAt: payload.effectiveEndsAt,
                  agreementScope: draft.scope,
                  agreementEffectiveStartsAt: payload.effectiveStartsAt,
                  agreementEffectiveEndsAt: payload.effectiveEndsAt,
                  additionalPurchasePlans: payload.supplierAgreement.additionalPurchasePlans,
                  liability: payload.supplierAgreement.liability,
                  chargeConditions: payload.supplierAgreement.chargeConditions,
                }}
              />
            ) : null}
          </div>
          <aside className="flex min-w-0 flex-col gap-3 rounded-md border border-idpxyz-border p-4 type-body xl:sticky xl:top-4">
            <h3 className="type-value font-medium">协议摘要</h3>
            {Object.entries({
              签约主体: buyer?.partyName,
              供应商: supplier?.partyName,
              采购服务: serviceNames(profile.services),
              有效期: draft.effectiveStartsAt
                ? draft.effectiveStartsAt.slice(0, 10) + ' 至 ' + (draft.effectiveEndsAt.slice(0, 10) || '长期')
                : '',
              价格方式: plans
                .filter(Boolean)
                .map((plan) => (plan.includes('@') ? '锁定版本' : '随价调整'))
                .join('、'),
              计费条件: Object.values(draft.chargeConditions).filter(Boolean).length + ' 项已约定',
            }).map(([k, v]) => (
              <div key={k} className="break-words">
                <p className="mb-1 type-caption text-idpxyz-textMuted">{k}</p>
                {v || '待填写'}
              </div>
            ))}
            {plans.some(Boolean) && planIssues.some(Boolean) ? (
              <p className="border-t border-idpxyz-border pt-3 text-idpxyz-breadcrumb">{planIssues.find(Boolean)}。价格条件齐备后才能计价。</p>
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
          新增价格表
        </Button>
      </div>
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
    !services.length ||
    services.some((s) => !['CUSTOMS_BROKERAGE', 'WAREHOUSING', 'INSURANCE'].includes(s)) ||
    transportChargeReasons.some((c) => draft.chargeConditions[c]);
  const showCustoms = all || !services.length || services.some((s) => s === 'CUSTOMS_BROKERAGE' || s === 'END_TO_END') || !!customsChoice;
  const choiceOf = (reason: string) => (
    <label key={reason} className="flex flex-col gap-1">
      <span className="type-body text-idpxyz-text">{chargeReasonLabels[reason]}</span>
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
        <p className="mt-1 type-caption text-idpxyz-textMuted">未约定的项目不会自动计费。仓储等非自动费用可在供应商账单中登记。</p>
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
          {nothingWritten ? <p className={`type-body ${statusToneText.warning}`}>尚未约定自动计费条件。</p> : null}
        </div>
      </Field>
    </section>
  );
}
