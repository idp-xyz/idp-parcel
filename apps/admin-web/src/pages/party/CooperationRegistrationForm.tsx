import { primaryActionClass } from '../../components/primary-action';
import { registrationGroup, useUnsavedGuard } from './unsaved-guard';
import { heldRelationships } from './party-relationships-of';
import { useEffect, useRef, useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { useAnswer } from '../../query/answers';
import { currentDisplayTimeZone } from '../moment';
import { useSettledKeyword } from '../use-catalogue-cursor';
import { listBusinessParties, registerCommercial, type BusinessPartyRecord } from './api';
import { listOurCompanies } from './company-parties';
import { useRegisterList } from './register-list';
import { companyCaption, PartyCreateRelationships } from './PartyCreateRelationships';
import {
  emptyPartyOnboardingDraft,
  onboardingRelationshipDrafts,
  onboardingStepLanded,
  type PartyOnboardingDraft,
} from './business-party-onboarding';
import { partyRelationshipPayloadOf, type PartyRelationshipDraft } from './party-relationship-form';
import { partyAnswersDomain } from './party-writes';
import { relationshipIssues, submissionTime, instant } from './party-create';
import { refusal } from './party-create-save';
import { existingCooperation, sameRoleCooperations } from './cooperation';
import { labelOf, partyRoleLabels, customerSideRoles } from './presentation';
import type { PartyRelationshipRegistrationFormProps } from './PartyRelationshipRegistrationForm';
import './business-party-create.css';

export function UnitPicker({
  row,
  onChange,
  exclude,
  disabled,
}: {
  row: BusinessPartyRecord | null;
  onChange: (value: BusinessPartyRecord | null) => void;
  exclude?: string;
  disabled: boolean;
}) {
  const [word, setWord] = useState('');
  const q = useSettledKeyword(word.trim());
  const { answer, retry } = useAnswer(
    [partyAnswersDomain, 'cooperation-unit', q],
    () => listBusinessParties({ q, pageSize: 50, filters: { status: ['EFFECTIVE'] } }),
    { enabled: !row },
  );
  if (row)
    return (
      <div className="flex flex-wrap items-center gap-3">
        <span className="type-section">
          {row.partyName} · {row.partyId}
        </span>
        <button type="button" className="create-link" disabled={disabled} onClick={() => onChange(null)}>
          重新选择
        </button>
      </div>
    );
  const available = answer?.kind === 'outcome' ? answer.body.parties.filter((p) => p.partyId !== exclude) : [];
  return (
    <div className="space-y-2">
      <Input
        aria-label="搜索往来单位"
        placeholder="输入单位名称、编码或注册号查找"
        value={word}
        onChange={(e) => setWord(e.target.value)}
      />
      {q !== word.trim() || !answer ? (
        <p>正在查找单位…</p>
      ) : answer.kind !== 'outcome' ? (
        <button type="button" className="create-link" onClick={retry}>
          读取失败，重新加载
        </button>
      ) : (
        <div className="max-h-44 overflow-auto rounded-md border border-idpxyz-border">
          {available.map((item) => (
            <button
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-idpxyz-activeItem"
              type="button"
              key={item.partyId}
              onClick={() => onChange(item)}
            >
              <span>
                {item.directory?.companyIds.length ? '我方公司 · ' : ''}
                {item.partyName}
              </span>
              <span className="font-mono text-idpxyz-breadcrumb">{item.partyId}</span>
            </button>
          ))}
          {!available.length && <p className="p-3">未找到可选的生效单位，请更换关键词。</p>}
          {answer.body.page.next && <p className="p-2">仅显示前 50 家，请输入更完整的名称或编码。</p>}
        </div>
      )}
    </div>
  );
}

export function CooperationRegistrationForm({
  self,
  onUnsavedChange,
  onRegistered,
  onPartiesChange,
  onCancel,
  preset,
}: PartyRelationshipRegistrationFormProps) {
  const [zone] = useState(currentDisplayTimeZone);
  const [initial] = useState(() => ({
    ...emptyPartyOnboardingDraft(submissionTime(Date.now(), zone)),
    ...(preset?.company ? { ourCompanies: [preset.company] } : {}),
    ...(preset?.role ? { roles: [preset.role] } : {}),
  }));
  const [draft, setDraft] = useState(initial);
  const [given] = useState(preset?.unit ?? null);
  const [selected, select] = useState<BusinessPartyRecord | null>(given);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<PartyRelationshipDraft[] | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const running = useRef(false);
  const companies = useRegisterList(listOurCompanies);
  const all = companies.answer?.kind === 'outcome' ? companies.answer.body.parties.filter((p) => p.status === 'EFFECTIVE') : null;
  const ownSelf = self?.company === true;
  const fixedUnit = self && !ownSelf ? self : null;
  const holder = fixedUnit?.partyId ?? selected?.partyId ?? '';
  const internal = !!all?.some((c) => c.partyId === holder);
  const choices = all?.filter((c) => c.partyId !== holder && (!ownSelf || c.partyId === self?.partyId)) ?? null;
  const held = useAnswer([partyAnswersDomain, 'held-cooperations', holder], () => heldRelationships(holder), { enabled: !!holder });
  const rows = held.answer?.kind === 'outcome' ? held.answer.body.relationships : null;
  const d = { ...draft, partyId: holder, ourCompanies: draft.ourCompanies ?? (choices?.length === 1 ? [choices[0].partyId] : []) };
  const generated = onboardingRelationshipDrafts(
    d,
    rows?.map((r) => r.relationshipId),
  );
  // 只允许修正明确被退回的未完成项。结果不明时用原编号和原内容核实。
  const done = draft.registeredRelationshipIds;
  const relations =
    pending?.map((r) => {
      if (uncertain || done.includes(r.relationshipId)) return r;
      const current = generated.find((g) => g.counterparty === r.counterparty && g.role === r.role);
      return current ? { ...current, relationshipId: r.relationshipId } : r;
    }) ?? generated;
  const now = Date.now();
  const locked = busy || uncertain;
  const fixed = locked || !!pending;
  const patch = (v: Partial<PartyOnboardingDraft>) => {
    setDraft((old) => ({ ...old, ...v }));
    setError('');
  };
  const issues = relationshipIssues(d, choices ?? [], relations, zone, now);
  const notes: Record<string, string> = {};
  const from = selected?.effectiveFrom ?? self?.effectiveFrom;
  for (const [i, r] of relations.entries()) {
    if (done.includes(r.relationshipId)) continue;
    const match = rows && existingCooperation(r, rows, zone);
    if (match && !uncertain)
      issues['relation.' + i] = [`已经有一段同样范围的（${match.relationshipId}），时间重叠。要改期限，去修改那一段`];
    const same = !match && rows ? sameRoleCooperations(r, rows) : [];
    if (same.length)
      notes['relation.' + i] = `已经是这家公司的${labelOf(partyRoleLabels, r.role)}，合作范围「${same.map((s) => s.scope).join('」「')}」。确实要再登一段，把合作范围写得和它分开`;
    if (from && instant(r.effectiveStartsAt, zone) < Date.parse(from)) issues['relation.' + i] = ['开始时间不能早于单位生效时间'];
  }
  if (ownSelf && self && !all?.some((c) => c.partyId === self.partyId) && all) issues.self = ['当前公司已不可用，请核对公司主体'];
  const first = relations[0];
  const dirty = draft !== initial || selected !== given || busy;
  useUnsavedGuard(registrationGroup('party-relationship'), dirty);
  useEffect(() => {
    onUnsavedChange?.(dirty);
  }, [onUnsavedChange, dirty]);
  useEffect(() => () => onUnsavedChange?.(false), [onUnsavedChange]);
  const other = first?.counterparty,
    role = first?.role;
  useEffect(() => {
    onPartiesChange?.(holder && other && role ? { holder, counterparty: other, role } : null);
    return () => onPartiesChange?.(null);
  }, [holder, other, role, onPartiesChange]);
  const canSave = !!d.effectiveFrom && !!first && !!holder && !!rows && !!choices && !!d.basis.trim() && !Object.keys(issues).length;
  async function save() {
    if (running.current || !canSave) return;
    running.current = true;
    setBusy(true);
    setError('');
    const completed = [...done];
    try {
      for (const r of relations) {
        if (completed.includes(r.relationshipId)) continue;
        setPending(relations);
        const answer = await registerCommercial('party-relationship', partyRelationshipPayloadOf(r, zone));
        if (!onboardingStepLanded(answer)) {
          const unknown = answer.kind === 'transport' || answer.kind === 'noAnswer';
          setUncertain(unknown);
          if (!unknown && !completed.length) setPending(null);
          setError(refusal(answer));
          return;
        }
        setUncertain(false);
        completed.push(r.relationshipId);
        setDraft((old) => ({ ...old, registeredRelationshipIds: [...completed] }));
      }
      onRegistered(first, relations);
    } catch {
      setUncertain(true);
      setError('登记结果待核实，请用原请求重试。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="business-party-create-body space-y-3 !p-0 type-body">
      <div className="space-y-2">
        <div className="type-caption text-idpxyz-breadcrumb">{internal ? '内部合作 · 担任角色的公司' : '往来单位 *'}</div>
        {fixedUnit ? (
          <div className="type-section">
            {fixedUnit.name} · {holder}
          </div>
        ) : (
          <UnitPicker
            row={selected}
            disabled={fixed}
            exclude={self?.partyId ?? preset?.company}
            onChange={(row) => {
              select(row);
              setDraft(initial);
              setError('');
            }}
          />
        )}
      </div>
      {holder && (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-3">
            <label>
              来源单据 *
              <Input
                aria-label="来源单据"
                value={d.basis}
                disabled={fixed}
                placeholder="合同、合作确认函或审批单号"
                onChange={(e) => patch({ basis: e.target.value })}
              />
            </label>
            <label>
              默认开始时间 *
              <Input
                type="datetime-local"
                step="1"
                aria-label="默认开始时间"
                value={d.effectiveFrom}
                disabled={fixed}
                onChange={(e) => patch({ effectiveFrom: e.target.value })}
              />
            </label>
          </div>
          <PartyCreateRelationships
            existing
            internal={internal}
            d={d}
            patch={patch}
            issues={issues}
            locked={locked}
            fixed={fixed}
            companies={choices}
            companyReadFailed={!!companies.answer && companies.answer.kind !== 'outcome'}
            retryCompanies={companies.retry}
            relations={relations}
            notes={notes}
            zone={zone}
            now={now}
            time={submissionTime(now, zone)}
          />
          {internal &&
            relations.map((r) => {
              const me = selected?.directory?.commonName || selected?.partyName || holder;
              const other = choices?.find((c) => c.partyId === r.counterparty);
              const them = other ? companyCaption(other) : r.counterparty;
              const client = customerSideRoles.includes(r.role);
              return (
                <p key={r.relationshipId} className="type-body text-idpxyz-breadcrumb">
                  内部合作 · {labelOf(partyRoleLabels, r.role)}　
                  {r.role === 'ACCOUNT_HOLDER'
                    ? me + ' 持有账号，' + them + ' 使用'
                    : (client ? me : them) + ' 向 ' + (client ? them : me) + ' 采购服务'}
                </p>
              );
            })}
          {held.answer && held.answer.kind !== 'outcome' && (
            <button className="create-link" onClick={held.retry}>
              现有关系读取失败，重新读取
            </button>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-idpxyz-danger">
          {error}
        </p>
      )}
      <div className="sticky bottom-0 z-[1] flex flex-wrap items-center gap-2 border-t border-idpxyz-border bg-idpxyz-bg py-3">
        <span role="status" className="min-w-0 flex-1 text-idpxyz-breadcrumb">
          {Object.values(issues)[0]?.[0] ??
            (pending
              ? '已完成 ' + done.length + ' / ' + relations.length + ' 条，已保存的关系会保留'
              : !relations.length
                ? '请选择往来单位、业务角色和合作公司'
                : `将登记 ${relations.length} 条关系，` + (d.basis.trim() ? relations.filter((r) => !r.approved).length + ' 条待确认' : '还没写来源单据'))}
        </span>
        <Button size="sm" variant="outline" className="type-body" disabled={busy} onClick={onCancel}>
          取消
        </Button>
        <Button size="sm" variant="default" className={`${primaryActionClass} type-body`} disabled={!canSave || busy} onClick={save}>
          {busy ? '保存中…' : uncertain ? '核实并继续' : pending ? '重试未完成项' : '保存'}
        </Button>
      </div>
    </div>
  );
}
