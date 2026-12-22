import { CodeIssue, useMasterCode } from '../document-numbering/MasterCodeField';
import { FieldLabel } from '../../components/FieldHelp';
import { companyHelp } from './legal-entity-help';
import { useEffect, useRef, useState } from 'react';
import { Button, Card, CardContent, ConfirmDialog, Input } from '@idpxyz/ui-primitives';
import { moduleInfoById } from '../../navigation';
import { currentOperatorId } from '../../auth/oidc';
import { primaryActionClass } from '../../components/primary-action';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { RegistrationAnswerNote, RegistrationPanel, type RegistrationPanelState } from '../../components/registration';
import {
  commercialRegistrationEndpoints,
  listRegistrationNumberTypeReferences,
  partyIdentityOutcomeLabels,
  registerCommercial,
  type GroupLegalEntityRecord,
} from './api';
import { problemNote, registrationSnapshotHints, registrationTitles } from './presentation';
import { samplesOfAdoptedType } from '../reference-data/registration-number-types';
import { Field, Problems, selectClass, rowLabel, useLoaded } from './PublicationFormFields';
import { FormGroup, RegistrationNumberHintLine, useRegistrationForm } from './party-registration-fields';
import { AddRegistrationType } from '../reference-data/RegistrationNumberTypesTab';
import { formatInstant } from '../moment';
import { businessPartyPayloadOf } from './business-party-form';
import { useRefdataNames } from '../use-refdata-names';
import { useBoundTenant } from '../use-operator-binding';
import { useMayWriteRegistry } from '../use-operator-grants';
import { enabledCountryOptions } from '../reference-data/enabled-codes';
import { countryLabel } from '../refdata-names';
import { identityLayerCellsOf, registrationNumberTypeNamesOf } from './legal-entity-identity';
import { objectHash } from './group-legal-entities-address';
import {
  companionPartyIdOf,
  defaultLegalEntityBasis,
  effectivePartyIdOf,
  emptyLegalEntityDraft,
  identityNumberHintOf,
  legalEntityDraftUnsaved,
  legalEntityLocalProblems,
  legalEntityPayloadOf,
  partyStepLanded,
  runPairedSave,
  type LegalEntityDraft,
  type LifetimeNumberDraft,
} from './legal-entity-form';
import { availableTypes, correctionDraft, effectiveAt, intakeProblems, type Mode } from './legal-entity-intake';
import {
  freshFacts,
  partySuggestions,
  readCompanies,
  readCountries,
  readParties,
  readTypes,
  useIntakeRead,
} from './legal-entity-intake-reads';

const info = moduleInfoById['group-legal-entities'];
const kind = 'legal-entity';
const base = 'legalEntities[0].';
const muted = 'type-body text-idpxyz-breadcrumb';
const action = 'type-body text-idpxyz-accent hover:underline disabled:opacity-50';
type Errors = Record<string, string[]>;

// 只记第一步已落册的编码。刷新后须显式复用并重读档案，不在浏览器持久化公司名称或证照。
function usePendingParty(enabled: boolean) {
  const tenant = useBoundTenant();
  const [key, setKey] = useState('');
  const [pending, setPending] = useState('');
  useEffect(() => {
    if (!tenant || !enabled) return;
    let active = true;
    void currentOperatorId().then((id) => {
      if (!id || !active) return;
      const name = 'parcel.pendingCompany.' + JSON.stringify([tenant, id]);
      setKey(name);
      try {
        setPending(sessionStorage.getItem(name) ?? '');
      } catch {
        /* 浏览器可能禁用存储。 */
      }
    });
    return () => {
      active = false;
    };
  }, [tenant, enabled]);
  function remember(id: string) {
    setPending(id);
    if (!key) return;
    try {
      if (id) sessionStorage.setItem(key, id);
      else sessionStorage.removeItem(key);
    } catch {
      /* 存储不可用时仍能在本次登记中重试。 */
    }
  }
  return { pending, remember };
}

export function LegalEntityRegistrationForm({
  original,
  onRegistered,
  onUnsavedChange,
  onCancel,
  onBusyChange,
  onConfiguringChange,
}: {
  original?: GroupLegalEntityRecord;
  onRegistered: (legalEntityId?: string) => void;
  onUnsavedChange?: (unsaved: boolean) => void;
  onCancel: () => void;
  onConfiguringChange?: (value: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const supplement = original && !original.identityLayerRegistered;
  const [partyState, setPartyState] = useState<RegistrationPanelState>({ kind: 'idle' });
  const [configuring, setConfiguring] = useState(false);
  const [mode, setMode] = useState<Mode>('now');
  const [search, setSearch] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [newCountry, setNewCountry] = useState<string | null>(null);
  const [checked, setChecked] = useState<Errors>({});
  const [manual, setManual] = useState(false);
  const [done, setDone] = useState(false);
  // 重新渲染时立即使用当前时间。尤其是第一笔刚保存后，不能用打开表单时的时间判档案尚未生效。
  const clock = new Date();
  const [, setClock] = useState(0);
  const [showErrors, setShowErrors] = useState(false);
  const { pending, remember } = usePendingParty(!original);
  const mayWrite = useMayWriteRegistry();
  const root = useRef<HTMLDivElement>(null);
  const saving = useRef(false);
  const form = useRegistrationForm<LegalEntityDraft>({
    kind,
    empty: () => (original ? correctionDraft(original) : emptyLegalEntityDraft()),
    suggestion: () => (original?.revision ?? 0) + 1,
    localProblems: legalEntityLocalProblems,
    payloadOf: legalEntityPayloadOf,
    landedOutcome: 'REGISTERED',
    guardUnsaved: false,
    onLanded: (sent) => {
      if (sent) {
        if (pending === effectivePartyIdOf(sent) || sent.companionRegisteredPartyId) remember('');
        setDone(true);
      }
      onRegistered(sent?.legalEntityId.trim() || undefined);
    },
  });
  const { draft, locked, timeZone } = form;
  const names = useRefdataNames();
  const reference = useLoaded(listRegistrationNumberTypeReferences);
  const companies = useIntakeRead(readCompanies, '', refresh);
  const countries = useIntakeRead(readCountries, '', refresh);
  const country = draft.registrationCountry;
  const types = useIntakeRead(readTypes, country, refresh);
  const pinned = !!draft.companionRegisteredPartyId;
  const existing = draft.partyMode === 'existing';
  const candidates = useIntakeRead(partySuggestions, search.trim(), refresh, 240, existing && !original);
  const code = useMasterCode(original || pinned ? null : 'LEGAL_ENTITY');
  const suggestion = code.preview;
  const input = { ...form.effectiveDraft, legalEntityId: manual || original || pinned ? draft.legalEntityId : suggestion };
  const partyId = effectivePartyIdOf(input);
  const parties = useIntakeRead(readParties, partyId, refresh, 200);
  const party = parties?.find((item) => item.partyId === partyId);
  const duplicate = companies?.find((row) => row.legalEntityId === input.legalEntityId.trim());
  const at = effectiveAt(draft, mode, timeZone, clock);
  const available = availableTypes(types ?? [], country, at);
  const identity = types?.filter((row) => row.layer === 'IDENTITY') ?? [];
  // 换了注册地，手上的类型就是另一国的了；原登记那一行还要叫得出原来的类型名。
  const originalTypes = useRef<typeof types>(null);
  if (original && types && country === original.registrationCountry) originalTypes.current = types;
  const registered = original && identityLayerCellsOf(original, registrationNumberTypeNamesOf(originalTypes.current ?? []));
  const hasTax = types?.some((row) => row.layer === 'PROFILE' && !row.deactivatedAt);
  const missing = !!country && !!types && available.length === 0;
  const unsaved = !done && (mode !== 'now' || manual || legalEntityDraftUnsaved(draft, original ? correctionDraft(original) : null));
  const loading = (!original && !pinned && code.pending) || [countries, companies, types, parties].includes(undefined);
  const failed = [countries, companies, types, parties].includes(null);
  const errors = {
    ...intakeProblems(
      input,
      {
        entities: companies ?? [],
        countries: countries ?? [],
        types: types ?? [],
        party,
      },
      mode,
      timeZone,
      clock,
      original,
    ),
    ...checked,
  };
  const manualDenied = !original && !pinned && manual && (!code.rule?.allowManual ||
    (!existing && !code.partyManual));
  const valid = !manualDenied && !failed && !loading && !Object.keys(errors).length && form.canSend;
  const visibleErrors = Object.fromEntries(
    Object.entries(errors).filter(
      ([path]) =>
        showErrors ||
        checked[path] ||
        (path.endsWith('legalEntityId') && input.legalEntityId) ||
        (path.endsWith('.partyId') && parties && partyId) ||
        (path.endsWith('effectiveFrom') && draft.effectiveFrom) ||
        (path.endsWith('registrationCountry') && country && countries) ||
        (path.includes('lifetimeRegistrationNumbers') &&
          (unsaved || path !== base + 'lifetimeRegistrationNumbers') &&
          types &&
          draft.lifetimeNumbers.some((n) => n.typeCode && n.number)),
    ),
  );
  const reload = () => {
    setRefresh((n) => n + 1);
    setChecked({});
    setClock(Date.now());
  };
  useEffect(() => {
    const tick = window.setInterval(() => setClock(Date.now()), 5000);
    window.addEventListener('focus', reload);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener('focus', reload);
    };
  }, []);
  useEffect(() => {
    onUnsavedChange?.(unsaved);
  }, [unsaved, onUnsavedChange]);
  useEffect(() => () => onUnsavedChange?.(false), [onUnsavedChange]);
  useEffect(() => {
    onBusyChange?.(locked);
    return () => onBusyChange?.(false);
  }, [onBusyChange, locked]);
  useEffect(() => {
    onConfiguringChange?.(configuring);
    return () => onConfiguringChange?.(false);
  }, [onConfiguringChange, configuring]);

  function patch(changes: Partial<LegalEntityDraft>) {
    setChecked({});
    form.patch(changes);
  }
  const chooseParty = (id: string) => patch({ partyMode: 'existing', partyId: id });
  const changeCountry = (registrationCountry: string) => {
    patch({ registrationCountry, lifetimeNumbers: [{ typeCode: '', number: '' }] });
    setNewCountry(null);
  };
  const updateNumber = (index: number, change: Partial<LifetimeNumberDraft>) =>
    patch({ lifetimeNumbers: draft.lifetimeNumbers.map((item, i) => (index === i ? { ...item, ...change } : item)) });
  // 这个注册地此刻只有一种公司注册号时直接选好，不让人在只有一项的框里再点一下。
  const onlyType = available.length === 1 ? available[0].typeCode : '';
  useEffect(() => {
    if (onlyType && !locked && draft.lifetimeNumbers.length === 1 && !draft.lifetimeNumbers[0].typeCode) updateNumber(0, { typeCode: onlyType });
  }, [onlyType, country]);
  const focusProblem = () => {
    setShowErrors(true);
    requestAnimationFrame(() => {
      const first = root.current?.querySelector<HTMLElement>('[aria-invalid="true"]:not(:disabled), [data-issue] button');
      first?.focus();
      first?.scrollIntoView({ block: 'center' });
    });
  };
  const save = () => {
    if (locked || saving.current || !valid || !mayWrite) return;
    saving.current = true;
    form.sendVia(async (_, submitDraft) => {
      try {
        // 预览可被另一位操作者抢先用掉。取号后按实际编码重查两册，再用它生成所有关联载荷。
        const codeToSave = original || pinned || manual ? input.legalEntityId : await code.take();
        if (!codeToSave) return null;
        const finalInput = { ...input, legalEntityId: codeToSave };
        const facts = await freshFacts(finalInput);
        if (!facts) {
          setChecked({ read: ['未能完整核对登记资料，请重新检查后再保存。'] });
          return null;
        }
        const now = new Date();
        const issues = intakeProblems(finalInput, facts, mode, timeZone, now, original);
        if (Object.keys(issues).length) {
          setRefresh((n) => n + 1);
          setChecked(issues);
          focusProblem();
          return null;
        }
        // 两笔写入共用同一时刻，避免跨秒或夏令时重复时段导致关联档案晚于主体生效。
        const instant = new Date(effectiveAt(finalInput, mode, timeZone, now)).toISOString();
        const result = await runPairedSave(finalInput, {
          party: async (companion) => {
            setPartyState({ kind: 'submitting' });
            const payload = businessPartyPayloadOf(companion, timeZone);
            payload.businessParties[0].effectiveFrom = instant;
            const answer = await registerCommercial('business-party', payload);
            setPartyState({ kind: 'answered', answer });
            if (partyStepLanded(answer)) {
              remember(companion.partyId);
              patch({ companionRegisteredPartyId: companion.partyId, legalEntityId: finalInput.legalEntityId });
              setRefresh((n) => n + 1);
            }
            return answer;
          },
          entity: (sent) => {
            const payload = legalEntityPayloadOf(sent, timeZone);
            payload.legalEntities[0].effectiveFrom = instant;
            if (original?.identityLayerRegistered) payload.legalEntities[0].basis = sent.identityCorrectionBasis.trim();
            return submitDraft(payload, sent);
          },
        });
        return result.entity;
      } catch {
        setChecked({ read: ['无法确认保存结果，请重新检查后再试。'] });
        return null;
      } finally {
        saving.current = false;
      }
    });
  };

  const numberPath = base + 'lifetimeRegistrationNumbers';
  const partyPath = existing || pinned ? base + 'partyId' : 'businessParties[0].partyId';
  const invalid = (path: string) => !!visibleErrors[path];
  if (configuring && mayWrite) {
    return (
      <AddRegistrationType
        initialCountry={country}
        correcting={null}
        onLanded={reload}
        onBack={() => {
          setConfiguring(false);
          reload();
          requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[data-numbers]')?.focus());
        }}
      />
    );
  }
  return (
    <div ref={root} className="min-h-0 flex-1 overflow-auto p-4">
      <div className="mx-auto flex max-w-[900px] flex-col gap-3">
        <Card>
          <CardContent className="flex flex-col gap-5 pt-5">
            {original ? (
              <div className="rounded border border-idpxyz-border p-3 type-body">
                <strong>
                  {original.partyName || original.partyId} · {original.legalEntityId}
                </strong>
                <p>原登记　{registered ? `${countryLabel(registered.country, names)} · ${registered.numbers}` : '注册地与注册号未登记'}</p>
                <p className={muted}>更换法人请新增主体。补登或更正会保留原记录。</p>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-3 border-b border-idpxyz-border pb-3 type-value" aria-label="登记进度">
                  <strong className="text-idpxyz-accent" aria-current="step">
                    1　登记公司主体
                  </strong>
                  <span className={muted}>→　2　完善开票资料</span>
                </div>
                {pending && !pinned && draft.partyId !== pending && (
                  <div className={muted}>
                    上次已保存往来单位 {pending}，如需继续可复用档案。　
                    <button className={action} disabled={locked} onClick={() => chooseParty(pending)}>
                      复用该档案
                    </button>
                    　
                    <button className={action} onClick={() => remember('')}>
                      忽略
                    </button>
                  </div>
                )}
                <fieldset className="flex flex-wrap gap-5 type-value" disabled={locked || pinned}>
                  <legend className="mb-2 font-semibold"><FieldLabel label="档案来源" help={companyHelp.archive} /></legend>
                  <label>
                    <input type="radio" name="company-source" checked={!existing} onChange={() => patch({ partyMode: 'together' })} />{' '}
                    新建档案
                  </label>
                  <label>
                    <input type="radio" name="company-source" checked={existing} onChange={() => chooseParty(draft.partyId)} />{' '}
                    使用已有档案
                  </label>
                </fieldset>
              </>
            )}
            <FormGroup
              title={supplement ? '补登注册信息' : original ? '更正登记' : '公司基本信息'}
            >
              {!original &&
                (existing ? (
                  <Field label="选择往来单位 *" path={partyPath} problems={visibleErrors} as="div">
                    <Input
                      aria-label="搜索往来单位"
                      placeholder="按名称或编码搜索"
                      value={search}
                      disabled={locked}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                    <select
                      className={selectClass + ' mt-1'}
                      aria-label="选择往来单位"
                      value={draft.partyId}
                      aria-invalid={invalid(partyPath)}
                      disabled={locked}
                      onChange={(e) => chooseParty(e.target.value)}
                    >
                      <option value="">请选择已有档案</option>
                      {draft.partyId && !candidates?.parties.some((row) => row.partyId === draft.partyId) && (
                        <option value={draft.partyId}>
                          {party?.partyName} · {draft.partyId}
                        </option>
                      )}
                      {candidates?.parties.map((row) => (
                        <option key={row.partyId} value={row.partyId}>
                          {row.partyName} · {row.partyId}
                        </option>
                      ))}
                    </select>
                    {candidates?.page.next && <p className={muted}>仅显示前 50 家，请输入更完整的名称或编码。</p>}
                    {candidates === null && (
                      <button className={action} onClick={reload}>
                        档案读取失败，重试
                      </button>
                    )}
                  </Field>
                ) : (
                  <Field label="公司法定名称 *" path="businessParties[0].name" problems={visibleErrors}>
                    <Input
                      aria-label="公司法定名称"
                      value={draft.partyName}
                      disabled={locked || pinned}
                      placeholder="公司注册文件上的全称"
                      aria-invalid={invalid('businessParties[0].name')}
                      onChange={(e) => patch({ partyName: e.target.value })}
                    />
                  </Field>
                ))}
              {!original && (
                <div>
                  <Field label="公司编码 *" help={companyHelp.code} path={base + 'legalEntityId'} problems={visibleErrors}>
                    <Input
                      aria-label="公司编码"
                      value={input.legalEntityId}
                      className="font-mono"
                      disabled={locked || pinned || !code.rule?.allowManual || (!existing && !code.partyManual)}
                      aria-invalid={invalid(base + 'legalEntityId')}
                      onChange={(e) => {
                        setManual(true);
                        patch({ legalEntityId: e.target.value });
                      }}
                    />
                  </Field>
                  <CodeIssue code={code} />
                  {!pinned && !manual && !code.issue && <p className={muted}>{code.reserved ? '已取号，重试时沿用。' : '保存时自动取号，以实际分配为准。'}</p>}
                  {manual && !pinned && <button type="button" className={action} disabled={locked} onClick={() => setManual(false)}>恢复自动取号</button>}
                  {manualDenied && <p role="alert" className="text-idpxyz-danger">当前规则要求自动取号，请恢复自动取号。</p>}
                  {duplicate ? (
                    <a className={action} href={objectHash(duplicate.legalEntityId)} target="_blank" rel="noopener">
                      查看已有主体 ↗
                    </a>
                  ) : null}
                </div>
              )}
              {original && (
                <div className="md:col-span-2">
                  <Problems lines={errors[base + 'legalEntityId']} />
                  <Problems lines={errors[partyPath]} />
                </div>
              )}
              {!existing && party && !pinned && (
                <div className="md:col-span-2" data-issue="">
                  <span className={muted}>
                    已有往来单位「{party.partyName}」占用编码 {partyId}。
                  </span>
                  　
                  <button className={action} disabled={locked} onClick={() => chooseParty(partyId)}>
                    复用已有档案
                  </button>
                </div>
              )}
              <Field label="注册国家/地区 *" help={companyHelp.country} path={base + 'registrationCountry'} problems={visibleErrors}>
                <select
                  className={selectClass}
                  aria-label="注册地"
                  disabled={locked || !countries?.length}
                  aria-invalid={invalid(base + 'registrationCountry')}
                  value={country}
                  onChange={(e) =>
                    // 系统替人选好的类型不算填过，换注册地时不用问。
                    draft.lifetimeNumbers.some((n) => n.number.trim() || (n.typeCode && n.typeCode !== onlyType))
                      ? setNewCountry(e.target.value)
                      : changeCountry(e.target.value)
                  }
                >
                  <option value="">请选择注册地</option>
                  {country && !countries?.includes(country) && (
                    <option value={country} disabled>
                      {country}（不可用）
                    </option>
                  )}
                  {enabledCountryOptions(countries ?? [], names).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                {countries?.length === 0 && <span className={muted}>请先在基础数据中启用注册地。</span>}
              </Field>
              <Field label="生效方式 *" help={companyHelp.timing} path={base + 'effectiveFrom'} problems={visibleErrors} as="div">
                <select
                  className={selectClass}
                  aria-label="生效方式"
                  value={mode}
                  disabled={locked}
                  onChange={(e) => {
                    setMode(e.target.value as Mode);
                    patch({ effectiveFrom: '' });
                  }}
                >
                  <option value="now">立即生效</option>
                  <option value="future">指定未来时间</option>
                  <option value="history">历史业务补录</option>
                </select>
                {mode !== 'now' && (
                  <Input
                    type="datetime-local"
                    lang="zh-CN"
                    aria-label="生效时间"
                    className="mt-1"
                    disabled={locked}
                    value={draft.effectiveFrom}
                    aria-invalid={invalid(base + 'effectiveFrom')}
                    onChange={(e) => patch({ effectiveFrom: e.target.value })}
                  />
                )}
                {mode !== 'now' && <p className={muted}>时区 · {timeZone}</p>}
              </Field>
            </FormGroup>
            <div tabIndex={-1} data-numbers="" className="outline-none">
              <FormGroup title="公司注册信息">
                {!country ? (
                  <p className={muted}>选择注册地后显示可用类型。</p>
                ) : types === undefined ? (
                  <p className={muted}>正在核对注册号类型…</p>
                ) : types === null ? null : missing ? (
                  <div className="md:col-span-2 rounded border border-idpxyz-border bg-idpxyz-editor p-3 type-body" data-issue="">
                    <p className="font-medium text-idpxyz-text" role="status">
                      {!Number.isFinite(at)
                        ? '请先填写生效时间。'
                        : identity.length
                          ? '所选生效时点没有可用的公司注册号类型。'
                          : hasTax
                            ? '当前只有税号等监管登记号，需另行配置公司注册号类型。'
                            : '该注册地尚未配置公司注册号类型。'}
                    </p>
                    {identity.map((t) => (
                      <p key={t.typeCode} className={muted}>
                        {t.typeName}　{formatInstant(t.effectiveFrom)} 起生效
                        {t.deactivatedAt && '，' + formatInstant(t.deactivatedAt) + ' 停用'}
                      </p>
                    ))}
                    <div className="mt-2 flex flex-wrap items-center gap-3">
                      {mayWrite ? (
                        <Button size="sm" variant="outline" disabled={locked} onClick={() => setConfiguring(true)}>
                          前往配置注册号类型
                        </Button>
                      ) : (
                        <span>请联系配置员添加公司注册号类型。</span>
                      )}
                      <button className={action} disabled={locked} onClick={reload}>
                        重新检查
                      </button>
                    </div>
                  </div>
                ) : null}
                {country && (available.length > 0 || draft.lifetimeNumbers.some((n) => n.typeCode || n.number)) && (
                  <div className="flex flex-col gap-3 md:col-span-2">
                    {draft.lifetimeNumbers.map((row, i) => {
                      const path = numberPath + '[' + i + '].';
                      const hint = identityNumberHintOf(available, country, row);
                      const format = identityNumberHintOf(available, country, { ...row, number: '' });
                      const selected = available.find((t) => t.typeCode === row.typeCode);
                      const example =
                        selected && reference?.kind === 'outcome'
                          ? samplesOfAdoptedType(reference.body.references, selected.basis, selected.typeCode)[0]
                          : undefined;
                      return (
                        <div key={i} className="grid items-start gap-3 md:grid-cols-[1fr_1fr_auto]">
                          <Field
                            label={rowLabel('注册号类型 *', i, draft.lifetimeNumbers.length)}
                            help={companyHelp.numberType}
                            path={path + 'typeCode'}
                            problems={visibleErrors}
                          >
                            <select
                              className={selectClass}
                              disabled={locked || !available.length}
                              aria-label={rowLabel('注册号类型', i, draft.lifetimeNumbers.length)}
                              value={row.typeCode}
                              aria-invalid={invalid(path + 'typeCode')}
                              onChange={(e) => updateNumber(i, { typeCode: e.target.value })}
                            >
                              <option value="">请选择类型</option>
                              {row.typeCode && !available.some((t) => t.typeCode === row.typeCode) && (
                                <option value={row.typeCode} disabled>
                                  {row.typeCode}（不可用）
                                </option>
                              )}
                              {available.map((t) => (
                                <option
                                  key={t.typeCode}
                                  value={t.typeCode}
                                  title={t.typeCode}
                                  disabled={draft.lifetimeNumbers.some((other, j) => j !== i && other.typeCode === t.typeCode)}
                                >
                                  {t.typeName}
                                </option>
                              ))}
                            </select>
                          </Field>
                          <Field
                            label={rowLabel('注册号码 *', i, draft.lifetimeNumbers.length)}
                            help={format?.text}
                            path={path + 'number'}
                            problems={visibleErrors}
                          >
                            <Input
                              aria-label={rowLabel('注册号码', i, draft.lifetimeNumbers.length)}
                              value={row.number}
                              disabled={locked}
                              placeholder={example ? '格式示例 ' + example : '按注册文件原样填写'}
                              aria-invalid={invalid(path + 'number')}
                              onChange={(e) => updateNumber(i, { number: e.target.value })}
                            />
                            {hint?.tone !== 'muted' && !invalid(path + 'number') && <RegistrationNumberHintLine hint={hint} />}
                          </Field>
                          {draft.lifetimeNumbers.length > 1 && (
                            <Button
                              className="md:mt-5"
                              variant="ghost"
                              disabled={locked}
                              onClick={() => patch({ lifetimeNumbers: draft.lifetimeNumbers.filter((_, j) => j !== i) })}
                            >
                              移除
                            </Button>
                          )}
                        </div>
                      );
                    })}
                    <Problems lines={visibleErrors[numberPath]} />
                    <div className="flex flex-wrap gap-4">
                      {available.length > draft.lifetimeNumbers.length && (
                        <button
                          className={action}
                          disabled={locked}
                          onClick={() => patch({ lifetimeNumbers: [...draft.lifetimeNumbers, { typeCode: '', number: '' }] })}
                        >
                          ＋ 添加其他注册号
                        </button>
                      )}
                      {!missing && mayWrite && (
                        <button className={action} disabled={locked} onClick={() => setConfiguring(true)}>
                          配置其他类型
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </FormGroup>
            </div>
            {supplement ? (
              <Field label="补登依据 *" help={companyHelp.basis} path={base + 'basis'} problems={visibleErrors}>
                <Input
                  value={draft.basis}
                  aria-label="补登依据"
                  disabled={locked}
                  aria-invalid={invalid(base + 'basis')}
                  placeholder="公司注册文件或审批单号"
                  onChange={(e) => patch({ basis: e.target.value })}
                />
              </Field>
            ) : original ? (
              <Field label="更正依据 *" help={companyHelp.correction} path={base + 'identityCorrectionBasis'} problems={visibleErrors}>
                <Input
                  value={draft.identityCorrectionBasis}
                  aria-label="更正依据"
                  disabled={locked}
                  aria-invalid={invalid(base + 'identityCorrectionBasis')}
                  placeholder="说明录入错误及核对的文件"
                  onChange={(e) => patch({ identityCorrectionBasis: e.target.value })}
                />
              </Field>
            ) : (
              <details className="rounded border border-idpxyz-border p-3">
                <summary className="cursor-pointer type-body text-idpxyz-breadcrumb">
                  更多设置 · 来源单据{!existing && '、往来单位编码'}
                </summary>
                <div className="mt-3 grid gap-3 md:grid-cols-2">
                  <Field label="来源单据" help={companyHelp.basis} path={base + 'basis'} problems={visibleErrors}>
                    <Input
                      value={draft.basis}
                      disabled={locked || pinned}
                      placeholder={defaultLegalEntityBasis}
                      onChange={(e) => patch({ basis: e.target.value })}
                    />
                  </Field>
                  {!existing && (
                    <Field label="往来单位编码" help={companyHelp.partyCode} path="businessParties[0].partyId" problems={visibleErrors}>
                      <Input
                        value={draft.companionPartyId}
                        disabled={locked || pinned || !code.partyManual}
                        placeholder={companionPartyIdOf(input)}
                        onChange={(e) => patch({ companionPartyId: e.target.value })}
                      />
                    </Field>
                  )}
                </div>
              </details>
            )}
            {(failed || checked.read) && (
              <div role="alert" className={muted}>
                {checked.read?.[0] ?? '未能完整核对登记资料，暂时无法保存。'}　
                <button className={action} disabled={locked} onClick={reload}>
                  重新检查
                </button>
              </div>
            )}
            {pinned && (
              <div role="status" className="type-body">
                往来单位 {partyId} 已保存，重试仅登记公司主体。
                <Problems lines={errors[partyPath]} />
              </div>
            )}
            {!pinned && (
              <RegistrationAnswerNote
                state={partyState}
                owner={info.owner}
                outcomeLabels={partyIdentityOutcomeLabels}
                problemNote={problemNote}
              />
            )}
            <RegistrationAnswerNote
              state={form.state}
              owner={info.owner}
              outcomeLabels={partyIdentityOutcomeLabels}
              problemNote={problemNote}
            />
            <div className="flex flex-wrap items-center gap-3 border-t border-idpxyz-border pt-4">
              <div className={'mr-auto ' + muted} aria-live="polite">
                {valid
                  ? original
                    ? '保存后将保留原登记和本次依据。'
                    : (existing || pinned ? '使用已有档案 ' : '同时建立往来单位 ') + partyId
                  : loading
                    ? '正在核对登记信息…'
                    : !failed &&
                      !checked.read && (
                        <button className={action} onClick={focusProblem}>
                          查看待完善项
                        </button>
                      )}
              </div>
              <Button variant="outline" disabled={locked} onClick={onCancel}>
                取消
              </Button>
              <Button className={primaryActionClass} variant="default" disabled={locked || !valid || !mayWrite} onClick={save}>
                {locked ? '核对并保存中…' : supplement ? '保存补登' : original ? '保存更正' : '登记并完善资料'}
              </Button>
            </div>
          </CardContent>
        </Card>
        {!original && (
          <details className={'rounded border border-idpxyz-border px-4 py-2 ' + muted}>
            <summary className="cursor-pointer">批量导入</summary>
            <RegistrationPanel
              moduleId="group-legal-entities"
              title={registrationTitles[kind]}
              endpoint={'POST ' + commercialRegistrationEndpoints[kind]}
              snapshotHint={registrationSnapshotHints[kind]}
              submit={form.submit}
              outcomeLabels={partyIdentityOutcomeLabels}
              problemNote={problemNote}
            />
          </details>
        )}
      </div>
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={newCountry !== null}
        tone="warning"
        title="切换注册地？"
        message="切换后将清空原注册号类型和号码。取消可保留当前注册地和号码。"
        confirmLabel="切换并清空"
        cancelLabel="取消"
        onCancel={() => setNewCountry(null)}
        onConfirm={() => changeCountry(newCountry ?? '')}
      />
    </div>
  );
}
