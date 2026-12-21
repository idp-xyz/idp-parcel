import { companyHelp } from './legal-entity-help';
import { useId, useRef, useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { listGroupLegalEntities } from './api';
import { logoAccept, logoDataUrl, logoFromFile, logoSizeText } from './company-logo';
import type { LegalEntityProfileDraft } from './legal-entity-profile';
import { localDateOf } from './license-validity';
import { Field, Problems, SearchableSelect, useLoaded } from './PublicationFormFields';
import { FormGroup } from './party-registration-fields';
import { enableCurrenciesHint, enabledCurrencyOptions, notEnabledNote } from '../reference-data/enabled-codes';
import type { RefdataNames } from '../refdata-names';

/** 法律形式的常见写法，一点即选；别的照样能手填——各国的叫法列不完，这一格只记登记证照上写的那个词。 */
const legalFormSuggestions = [
  '有限责任公司',
  '股份有限公司',
  '个人独资企业',
  '合伙企业',
  '分公司',
  '外商独资企业',
  'Private Limited Company (Pte. Ltd.)',
  'Limited Company (Ltd.)',
  'Limited Liability Company (LLC)',
  'Corporation (Inc.)',
  'GmbH',
  '株式会社',
] as const;

const selectClass = 'h-9 w-full rounded-md border border-idpxyz-border bg-idpxyz-inputBg px-3 type-value text-idpxyz-text';

/**
 * 「公司概况」一组格：法律形式、成立日期、注册资本、上级公司与公司标志。都可以不填。上级公司的候选是本租户登记着、没停用
 * 的其他公司主体；挂上去之后会不会绕成环由服务端登记时判，这里只把自己从候选里拿掉。
 */
export function LegalEntityCompanyFields({
  draft,
  patch,
  problems,
  locked,
  titleHidden,
  enabledCurrencies,
  refdataNames,
}: {
  draft: LegalEntityProfileDraft;
  patch: (change: Partial<LegalEntityProfileDraft>) => void;
  problems: Record<string, string[]>;
  locked: boolean;
  titleHidden: boolean;
  /** 本公司启用着的币种码；null 是还在读或读不到。 */
  enabledCurrencies: readonly string[] | null;
  refdataNames: RefdataNames;
}) {
  const formListId = useId();
  const entities = useLoaded(listGroupLegalEntities);
  const parents =
    entities?.kind === 'outcome'
      ? entities.body.entities
          .filter((row) => row.legalEntityId !== draft.legalEntityId && row.status !== 'DEACTIVATED')
          .map((row) => ({ value: row.legalEntityId, label: row.partyName ? `${row.partyName}（${row.legalEntityId}）` : row.legalEntityId }))
      : null;
  return (
    <FormGroup title="公司概况" titleHidden={titleHidden}>
      <datalist id={formListId}>
        {legalFormSuggestions.map((form) => (
          <option key={form} value={form} />
        ))}
      </datalist>
      <Field label="常用名" help={companyHelp.commonName} path="profiles[0].companyFacts.commonName" problems={problems}>
        <Input aria-label="常用名" value={draft.commonName} readOnly={locked} placeholder="公司简称或品牌名"
          onChange={event => patch({ commonName: event.target.value })} />
      </Field>
      <Field label="英文名称" help={companyHelp.englishName} path="profiles[0].companyFacts.englishName" problems={problems}>
        <Input aria-label="英文名称" value={draft.englishName} readOnly={locked} placeholder="公司英文全称"
          onChange={event => patch({ englishName: event.target.value })} />
      </Field>
      <Field label="法律形式" path="profiles[0].companyFacts.legalForm" problems={problems}>
        <Input
          aria-label="法律形式"
          list={formListId}
          placeholder="如 有限责任公司、Pte. Ltd."
          value={draft.legalForm}
          readOnly={locked}
          onChange={(event) => patch({ legalForm: event.target.value })}
        />
      </Field>
      <Field label="成立日期" path="profiles[0].companyFacts.incorporationDate" problems={problems}>
        <Input
          aria-label="成立日期"
          type="date"
          max={localDateOf(new Date())}
          value={draft.incorporationDate}
          readOnly={locked}
          onChange={(event) => patch({ incorporationDate: event.target.value })}
        />
      </Field>
      <Field
        label="注册资本"
        help={companyHelp.capital}
        path="profiles[0].companyFacts.registeredCapital"
        alsoPaths={['profiles[0].companyFacts.registeredCapital.currency']}
        problems={problems}
        as="div"
      >
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,11rem)] gap-2">
          <Input
            aria-label="注册资本金额"
            inputMode="decimal"
            placeholder="如 5,000,000"
            className="font-mono type-value"
            value={draft.capitalAmount}
            readOnly={locked}
            onChange={(event) => patch({ capitalAmount: event.target.value })}
          />
          {enabledCurrencies !== null ? (
            <SearchableSelect
              ariaLabel="注册资本币种"
              options={enabledCurrencyOptions(enabledCurrencies, refdataNames)}
              value={draft.capitalCurrency}
              disabled={locked}
              onChange={(capitalCurrency) => patch({ capitalCurrency })}
              unknownNote={notEnabledNote}
            />
          ) : (
            <Input
              aria-label="注册资本币种"
              placeholder="如 CNY"
              className="font-mono type-value"
              value={draft.capitalCurrency}
              readOnly={locked}
              onChange={(event) => patch({ capitalCurrency: event.target.value.toUpperCase() })}
            />
          )}
        </div>
        {enabledCurrencies === null && <p className="mt-1 type-body text-idpxyz-breadcrumb">币种读取失败，请输入三位币种代码。</p>}
        {enabledCurrencies?.length === 0 && <p className="mt-1 type-body text-idpxyz-breadcrumb">{enableCurrenciesHint}</p>}
      </Field>
      <Field label="上级公司" help={companyHelp.parent} path="profiles[0].companyFacts.parentLegalEntityId" problems={problems} as="div">
        {parents !== null ? (
          <SearchableSelect
            ariaLabel="上级公司"
            options={parents}
            value={draft.parentLegalEntityId}
            disabled={locked}
            onChange={(parentLegalEntityId) => patch({ parentLegalEntityId })}
            unknownNote="不在可选的公司主体里"
          />
        ) : (
          <Input
            aria-label="上级公司"
            placeholder="上级公司的公司主体编码"
            className="font-mono type-value"
            value={draft.parentLegalEntityId}
            readOnly={locked}
            onChange={(event) => patch({ parentLegalEntityId: event.target.value })}
          />
        )}
        {parents === null && <p className="mt-1 type-body text-idpxyz-breadcrumb">公司列表读取失败，请输入上级公司编码。</p>}
        {parents?.length === 0 && <p className="mt-1 type-body text-idpxyz-breadcrumb">暂无可选公司</p>}
      </Field>
      <div className="md:col-span-2">
        <LogoField draft={draft} patch={patch} problems={problems} locked={locked} />
      </div>
      <div className="md:col-span-2">
        <Problems lines={problems['profiles[0].companyFacts']} />
      </div>
    </FormGroup>
  );
}

/** 公司标志那一格：预览、选图、移除。选的图先在浏览器里缩小（company-logo.ts），缩不下来当场说，不送上去等服务端拒。 */
export function LogoField({
  draft,
  patch,
  problems,
  locked,
  label = '公司标志',
  onProcessing,
}: {
  draft: Pick<LegalEntityProfileDraft, 'logo'>;
  patch: (change: Pick<LegalEntityProfileDraft, 'logo'>) => void;
  problems: Record<string, string[]>;
  locked: boolean;
  label?: string;
  onProcessing?: (active: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const choose = async (file: File | undefined) => {
    if (!file) return;
    setWorking(true);
    onProcessing?.(true);
    setRefusal(null);
    const result = await logoFromFile(file);
    setWorking(false);
    onProcessing?.(false);
    if (result.kind === 'ok') patch({ logo: result.logo });
    else setRefusal(result.reason);
  };
  return (
    <Field label={label} help={companyHelp.logo} path="profiles[0].logo" problems={problems} as="div">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-16 w-32 shrink-0 items-center justify-center overflow-hidden rounded-md border border-idpxyz-border bg-white p-1.5">
          {draft.logo ? (
            <img src={logoDataUrl(draft.logo)} alt={label + '预览'} className="max-h-full max-w-full object-contain" />
          ) : (
            <span className="type-body text-idpxyz-breadcrumb">未登记</span>
          )}
        </div>
        <input
          ref={input}
          type="file"
          accept={logoAccept}
          aria-label={'选择' + label + '图片'}
          className="sr-only"
          disabled={locked}
          onChange={(event) => {
            void choose(event.target.files?.[0]);
            // 清掉选择：同一张图移除后再选一次也要触发。
            event.target.value = '';
          }}
        />
        <Button variant="outline" disabled={locked || working} onClick={() => input.current?.click()}>
          {working ? '正在处理…' : draft.logo ? '换一张' : '选择图片'}
        </Button>
        {draft.logo ? (
          <Button variant="ghost" disabled={locked} onClick={() => patch({ logo: null })}>
            移除
          </Button>
        ) : null}
        {draft.logo ? <span className="type-body text-idpxyz-breadcrumb">{logoSizeText(draft.logo)}</span> : null}
      </div>
      {refusal ? <Problems lines={[refusal]} /> : null}
    </Field>
  );
}
