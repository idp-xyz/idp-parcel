import { useState, type ReactNode } from 'react';
import { Building2, ChevronDown, Globe2, Plus, Trash2, type LucideIcon } from 'lucide-react';
import { Button, ConfirmDialog, Input } from '@idpxyz/ui-primitives';
import { FieldLabel } from '../../components/FieldHelp';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { enabledCountryOptions } from '../reference-data/enabled-codes';
import { useRefdataNames } from '../use-refdata-names';
import { Field, Problems, selectClass } from './PublicationFormFields';
import { RegistrationNumberHintLine } from './party-registration-fields';
import { identityNumberHintOf } from './legal-entity-form';
import { LogoField } from './LegalEntityCompanyFields';
import {
  externalReferencePurposeLabels,
  partyServiceCategoryCodes,
  partyServiceCategoryLabels,
  partyServiceCategoryHints,
} from './presentation';
import type { RegistrationNumberTypeRecord } from './api';
import { onboardingGapPaths, type PartyOnboardingDraft } from './business-party-onboarding';
import { partyPath, type FirstProfile, type Issues } from './party-create';

export function CreateSection({
  title,
  icon: Icon,
  action,
  children,
}: {
  title: string;
  icon: LucideIcon;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="create-section" aria-label={title}>
      <div className="flex min-h-11 flex-wrap items-center gap-2 border-b border-idpxyz-border px-4 py-2">
        <Icon size={16} className="text-idpxyz-breadcrumb" aria-hidden />
        <h2 className="type-section text-idpxyz-textBright">{title}</h2>
        <div className="ml-auto">{action}</div>
      </div>
      <div className="space-y-4 p-4">{children}</div>
    </section>
  );
}

export function MoreFields({ label, children, expanded = false }: { label: string; children: ReactNode; expanded?: boolean }) {
  return (
    <details className="create-more" open={expanded || undefined}>
      <summary className="flex cursor-pointer items-center gap-1.5 type-body text-idpxyz-accent">
        <ChevronDown size={15} aria-hidden />
        {label}
      </summary>
      <div className="mt-3 space-y-3">{children}</div>
    </details>
  );
}

function Remove({ name, click }: { name: string; click: () => void }) {
  return (
    <button type="button" className="create-remove" title={name} aria-label={name} onClick={click}>
      <Trash2 size={15} aria-hidden />
    </button>
  );
}

export interface FormProps {
  d: PartyOnboardingDraft;
  patch: (v: Partial<PartyOnboardingDraft>) => void;
  issues: Issues;
  locked: boolean;
}
export interface ProfileProps {
  profile: FirstProfile;
  changeProfile: (v: Partial<FirstProfile>) => void;
  profileLocked: boolean;
}

export function BasicFields({
  d,
  patch,
  issues,
  locked,
  profile,
  changeProfile,
  profileLocked,
  processing,
  preview,
  manual,
  zone,
  updateLogo,
}: FormProps &
  ProfileProps & {
    processing: boolean;
    preview: string;
    manual: boolean;
    zone: string;
    updateLogo: (active: boolean) => void;
  }) {
  const scheduled = d.specified;
  const langRows = profile.names;
  return (
    <CreateSection
      title="基本信息"
      icon={Building2}
      action={
        <span className="type-caption text-idpxyz-breadcrumb">单位编码 {d.partyId || (preview ? preview + '（预览）' : '待获取')}</span>
      }
    >
      <Field
        label="单位全称 *"
        help="填写注册文件上的完整名称。相同名称会提示核对已有单位。"
        path={onboardingGapPaths.name}
        problems={issues}
      >
        <Input
          autoComplete="off"
          aria-label="单位全称"
          placeholder="请输入单位全称"
          readOnly={locked}
          value={d.name}
          onChange={(e) => patch({ name: e.target.value })}
        />
      </Field>
      <div className="create-columns">
        <Field label="常用名" help="用于日常搜索和显示，例如品牌或简称。填写后会建立首版资料。" path="commonName" problems={issues}>
          <Input
            aria-label="常用名"
            readOnly={profileLocked}
            placeholder="简称或品牌名"
            value={profile.commonName}
            onChange={(e) => changeProfile({ commonName: e.target.value })}
          />
        </Field>
        <Field label="英文名称" path="english" problems={issues}>
          <Input
            aria-label="英文名称"
            readOnly={profileLocked}
            value={profile.english}
            onChange={(e) => changeProfile({ english: e.target.value })}
          />
        </Field>
      </div>
      <MoreFields label="单位标志与其他语言名称" expanded={!!profile.logo || !!langRows.length}>
        <LogoField
          label="单位标志"
          draft={{ logo: profile.logo ?? null }}
          patch={(v) => changeProfile({ logo: v.logo ?? undefined })}
          locked={profileLocked || processing}
          problems={issues}
          onProcessing={updateLogo}
        />
        {langRows.map((row, i) => (
          <fieldset disabled={profileLocked} key={i} data-field-path={'names.' + i}>
            <div className="create-numbers">
              <Field label="语言代码" help="例如日语填写 ja，简体中文填写 zh-Hans。" path={'lang-' + i} problems={issues}>
                <Input
                  aria-label={'语言代码 ' + (i + 1)}
                  value={row.language}
                  placeholder="如 ja"
                  onChange={(e) => changeProfile({ names: langRows.map((r, j) => (j === i ? { ...r, language: e.target.value } : r)) })}
                />
              </Field>
              <Field label="对应名称" path={'local-' + i} problems={issues}>
                <Input
                  aria-label={'对应名称 ' + (i + 1)}
                  value={row.name}
                  onChange={(e) => changeProfile({ names: langRows.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)) })}
                />
              </Field>
              <Remove name={'移除名称 ' + (i + 1)} click={() => changeProfile({ names: langRows.filter((_, j) => j !== i) })} />
            </div>
            <Problems lines={issues['names.' + i]} />
          </fieldset>
        ))}
        <Button
          size="sm"
          variant="outline"
          disabled={profileLocked}
          onClick={() => changeProfile({ names: [...langRows, { language: '', name: '' }] })}
        >
          <Plus size={14} aria-hidden />
          添加语言名称
        </Button>
      </MoreFields>
      <MoreFields label="编码与生效设置" expanded={!!d.partyId || !!d.effectiveFrom || !!d.basis}>
        <fieldset disabled={locked} className="create-columns">
          <Field
            label="单位编码"
            help="按首次建档的角色匹配规则，留空自动取号。预览不占号，登记后不可更改。"
            path={onboardingGapPaths.partyId}
            problems={issues}
          >
            <Input
              aria-label="单位编码"
              readOnly={!manual}
              className="font-mono"
              value={d.partyId}
              placeholder={preview || '自动生成'}
              onChange={(e) => patch({ partyId: e.target.value })}
            />
          </Field>
          <Field
            label="来源单据"
            help="可填写入驻申请、合同或邮件编号。留空记为「新增往来单位」。"
            path={partyPath + 'basis'}
            problems={issues}
          >
            <Input aria-label="来源单据" value={d.basis} placeholder="新增往来单位" onChange={(e) => patch({ basis: e.target.value })} />
          </Field>
          <Field label="生效方式" path="mode" problems={issues}>
            <select
              aria-label="生效方式"
              className={selectClass}
              value={scheduled ? 'specified' : 'now'}
              onChange={(e) => {
                patch({ specified: e.target.value === 'specified', effectiveFrom: '' });
              }}
            >
              <option value="now">保存时生效</option>
              <option value="specified">指定生效时间</option>
            </select>
          </Field>
          {scheduled && (
            <Field label="生效时间 *" help={'时区 ' + zone} path={onboardingGapPaths.effectiveFrom} problems={issues}>
              <Input
                type="datetime-local"
                aria-label="生效时间"
                step="1"
                value={d.effectiveFrom}
                onChange={(e) => patch({ effectiveFrom: e.target.value })}
              />
            </Field>
          )}
        </fieldset>
      </MoreFields>
    </CreateSection>
  );
}

export function ServiceFields({ profile, changeProfile, profileLocked }: ProfileProps) {
  const selected = profile.services;
  return (
    <fieldset disabled={profileLocked} className="min-w-0">
      <legend className="mb-2 type-body text-idpxyz-breadcrumb">
        <FieldLabel label="服务类型" help="选择向该单位单独采购的服务。一家负责全程时只选全程服务。服务类型不影响业务角色。" />
      </legend>
      <div className="flex flex-wrap gap-2">
        {partyServiceCategoryCodes.map((code) => (
          <label key={code} className="create-check" title={partyServiceCategoryHints[code]}>
            <input
              type="checkbox"
              checked={selected.includes(code)}
              onChange={(e) => changeProfile({ services: e.target.checked ? [...selected, code] : selected.filter((v) => v !== code) })}
            />
            {partyServiceCategoryLabels[code]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function IdentityFields({
  d,
  patch,
  issues,
  locked,
  countries,
  types,
  configure,
  reload,
}: FormProps & {
  countries: string[] | null;
  types: RegistrationNumberTypeRecord[] | null;
  configure: () => void;
  reload: () => void;
}) {
  const [switchTo, setSwitchTo] = useState<string | null>(null);
  const country = d.registrationCountry;
  const names = useRefdataNames();
  const numbers = d.lifetimeNumbers;
  const refs = d.externalReferences;
  const change = (next: string) => {
    if (numbers.some((r) => r.number !== '')) setSwitchTo(next);
    else patch({ registrationCountry: next, lifetimeNumbers: [] });
  };
  const skip = () => change('');
  const add = () => patch({ lifetimeNumbers: [...numbers, { typeCode: types?.length === 1 ? types[0].typeCode : '', number: '' }] });
  const countriesList = enabledCountryOptions(countries ?? [], names);
  return (
    <CreateSection
      icon={Globe2}
      title="注册信息"
      action={
        country && (
          <button type="button" className="create-link" disabled={locked} onClick={skip}>
            暂不登记注册信息
          </button>
        )
      }
    >
      <fieldset className="min-w-0 space-y-3" disabled={locked}>
        <Field
          label="注册国家 / 地区"
          help="只列已启用的国家和地区。登记注册地时至少需要一个有效的身份注册号。资料不全可整组暂不登记。"
          path={partyPath + 'registrationCountry'}
          problems={issues}
        >
          <select aria-label="注册国家 / 地区" className={selectClass} value={country} onChange={(e) => change(e.target.value)}>
            <option value="">暂不登记</option>
            {country && !countries?.includes(country) && <option value={country}>{country}（请核对）</option>}
            {countriesList.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
        {(!countries || (country && !types)) && (
          <p className="type-body text-idpxyz-breadcrumb">
            暂未读取到注册信息{' '}
            <button type="button" className="create-link" onClick={reload}>
              重新加载
            </button>
          </p>
        )}
        {country && types?.length === 0 && (
          <div role="status" className="create-notice">
            该注册地尚无可用的身份注册号类型。可先配置，或暂不登记注册信息。
            <button type="button" className="create-link ml-2" onClick={configure}>
              前往配置
            </button>
          </div>
        )}
        {country && !!types?.length && (
          <>
            {numbers.map((row, i) => {
              const edit = (v: Partial<typeof row>) => patch({ lifetimeNumbers: numbers.map((r, j) => (j === i ? { ...r, ...v } : r)) });
              const issue = issues['number.' + i];
              return (
                <div key={i} data-field-path={'number.' + i}>
                  <div className="create-numbers">
                    <Field label="注册号类型 *" path={'type-' + i} problems={issues}>
                      <select
                        className={selectClass}
                        aria-label={'注册号类型 ' + (i + 1)}
                        value={row.typeCode}
                        onChange={(e) => edit({ typeCode: e.target.value })}
                      >
                        <option value="">请选择</option>
                        {types.map((t) => (
                          <option
                            value={t.typeCode}
                            key={t.typeCode}
                            disabled={numbers.some((other, j) => j !== i && other.typeCode === t.typeCode)}
                          >
                            {t.typeName} · {t.typeCode}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field
                      label="注册号码 *"
                      help="填写证照上的完整号码。同一注册地、类型和号码只能对应一家在用单位。"
                      path={'id-' + i}
                      problems={issues}
                    >
                      <Input
                        aria-label={'注册号码 ' + (i + 1)}
                        className="font-mono"
                        value={row.number}
                        autoComplete="off"
                        onChange={(e) => edit({ number: e.target.value })}
                      />
                    </Field>
                    <Remove
                      name={'移除注册号 ' + (i + 1)}
                      click={() => (numbers.length === 1 ? skip() : patch({ lifetimeNumbers: numbers.filter((_, j) => j !== i) }))}
                    />
                  </div>
                  {issue ? <Problems lines={issue} /> : <RegistrationNumberHintLine hint={identityNumberHintOf(types, country, row)} />}
                </div>
              );
            })}
            {numbers.length < types.length && (
              <Button variant="outline" size="sm" onClick={add}>
                添加注册号
              </Button>
            )}
          </>
        )}
      </fieldset>
      <MoreFields label="外部系统编码" expanded={refs.length > 0}>
        <fieldset disabled={locked} className="space-y-3 min-w-0">
          {refs.map((row, i) => {
            const edit = (v: Partial<typeof row>) => patch({ externalReferences: refs.map((r, j) => (j === i ? { ...r, ...v } : r)) });
            return (
              <div key={i} data-field-path={'external.' + i}>
                <div className="create-refs">
                  <Field label="外部系统" help="用于关联 ERP、财务等外部系统中的单位档案。" path={'system-' + i} problems={issues}>
                    <Input
                      aria-label={'外部系统 ' + (i + 1)}
                      value={row.system}
                      placeholder="如 ERP"
                      onChange={(e) => edit({ system: e.target.value })}
                    />
                  </Field>
                  <Field label="编码用途" path={'purpose-' + i} problems={issues}>
                    <select
                      aria-label={'编码用途 ' + (i + 1)}
                      className={selectClass}
                      value={row.purpose}
                      onChange={(e) => edit({ purpose: e.target.value })}
                    >
                      <option value="">请选择</option>
                      {Object.entries(externalReferencePurposeLabels).map(([key, v]) => (
                        <option key={key} value={key}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="外部编码" path={'external-code-' + i} problems={issues}>
                    <Input
                      aria-label={'外部编码 ' + (i + 1)}
                      value={row.code}
                      className="font-mono"
                      onChange={(e) => edit({ code: e.target.value })}
                    />
                  </Field>
                  <Remove name={'移除外部编码 ' + (i + 1)} click={() => patch({ externalReferences: refs.filter((_, j) => j !== i) })} />
                </div>
                <Problems lines={issues['external.' + i]} />
              </div>
            );
          })}
          <Button
            variant="outline"
            size="sm"
            onClick={() => patch({ externalReferences: [...refs, { system: '', purpose: '', code: '' }] })}
          >
            添加外部编码
          </Button>
        </fieldset>
      </MoreFields>
      <ConfirmDialog
        open={switchTo !== null}
        title="清除原注册号码？"
        tone="warning"
        renderFooter={confirmDialogFooter}
        message="切换或移除注册地会清除当前填写的注册号类型和号码。外部系统编码将保留。"
        confirmLabel="确认清除"
        cancelLabel="保留原信息"
        onCancel={() => setSwitchTo(null)}
        onConfirm={() => {
          patch({ registrationCountry: switchTo ?? '', lifetimeNumbers: [] });
          setSwitchTo(null);
        }}
      />
    </CreateSection>
  );
}
