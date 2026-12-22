import { FieldLabel } from '../../components/FieldHelp';
import { companyHelp } from './legal-entity-help';
import { useId, useState, type ReactNode } from 'react';
import { Button, Input, Textarea } from '@idpxyz/ui-primitives';
import type { ContactPurpose } from './api';
import { policiesHash } from './commercial-policies-address';
import { useRegistrationNumberTypeCandidates } from './registration-number-type-candidates';
import { useRefdataNames } from '../use-refdata-names';
import { countryLabel, currencyLabel, type RefdataNames } from '../refdata-names';
import { registrationNumberHintOf } from './registration-number-hint';
import {
  contactPurposeLabels,
  emptyBankAccountDraft,
  emptyTaxNumberDraft,
  invoiceTitleLanguageOptions,
  profileTaxTypeOptions,
  type BankAccountDraft,
  type ContactDraft,
  type LegalEntityProfileDraft,
} from './legal-entity-profile';
import { Field, Problems, SearchableSelect, selectClass, useLoaded } from './PublicationFormFields';
import { listCountryEnablements, listCurrencyEnablements } from '../reference-data/api';
import {
  enableCountriesHint,
  enableCurrenciesHint,
  enabledCodesFromAnswer,
  enabledCountryOptions,
  enabledCurrencyOptions,
  notEnabledNote,
} from '../reference-data/enabled-codes';
import type { ProfileFieldGroupId } from './legal-entity-profile-sections';
import { FormGroup, RegistrationNumberHintLine } from './party-registration-fields';
import { accountNumberHintOf, swiftCodeHintOf } from './bank-account-hints';
import { LegalEntityCompanyFields } from './LegalEntityCompanyFields';
import { AddRowButton, ProfileFormRow, RemoveIconButton, rowHasProblems, useOpenRows } from './ProfileFormRow';
import { localDateOf, validityNote, validityStateOf } from './license-validity';
import { useAddressRules } from '../use-address-rules';
import { addressReminders, subdivisionOptionLabel } from '../reference-data/country-rules';

/** 结算政策册在商业规则页里的位置：开票币种在那里按公司主体、相对方与合同解析，这里只指路。 */
export const settlementPolicyHash = policiesHash('#/commercial-policies', { tab: 'registers', register: 'SETTLEMENT_POLICY' });

/**
 * 必填格外面的锚：点保存时把第一个缺项滚进视野靠它找格（LegalEntityProfileSection 的 scrollToField）。路径与格认领问题
 * 的 JSON 路径同一个串，缺项清单（legalEntityProfileMissingFields）与锚不必各记一份名字。
 */
export function FieldAnchor({ path, children }: { path: string; children: ReactNode }) {
  return <div data-field-path={path}>{children}</div>;
}

export function LegalEntityProfileFields({
  draft,
  patch,
  problems,
  locked,
  onLeave,
  groups,
  initialOpenRow,
  initialOpenAddress,
  hideTitleOf,
  registeredAddressOptional = false,
  taxNumberCountry,
  companyName,
  registrationCountry,
}: {
  draft: LegalEntityProfileDraft;
  patch: (change: Partial<LegalEntityProfileDraft>) => void;
  problems: Record<string, string[]>;
  locked: boolean;
  /** 表单里的站内链接要离开本页时交给调用方：有没提交的输入时先确认再走，不让一个链接把表单静默关掉。 */
  onLeave: (href: string) => void;
  /** 只渲染这几组（分区抽屉，票 company-subject-section-edit/01）；不给渲染全部。 */
  groups?: readonly ProfileFieldGroupId[];
  /** 打开时就展开的那一行；一次只摆一组逐行的格，所以不分是哪一组的。 */
  initialOpenRow?: number;
  /** 打开时就展开的那种选填地址，还空着也展开。 */
  initialOpenAddress?: 'officeAddress' | 'correspondenceAddress';
  /** 这几组不画自己的标题：调用方已经把同一个标题摆成了卡头（往来单位的编辑态），再画一遍就是上下两行同一个词。 */
  hideTitleOf?: readonly ProfileFieldGroupId[];
  /**
   * 往来单位资料（ADR-0369）给它：各项都可缺，注册地址不标必填，地址组的说明换一句；收款账户说的是对方的账户、不是印在
   * 我方单据上的，那一句说明也换。法人资料不给。
   */
  registeredAddressOptional?: boolean;
  /** 监管登记号的类型候选按哪个国家 / 地区取；不给按注册地址国家。往来单位带注册国家时由调用方交它。 */
  taxNumberCountry?: string;
  companyName?: string;
  registrationCountry?: string;
}) {
  const show = (group: ProfileFieldGroupId) => groups === undefined || groups.includes(group);
  const titleHidden = (group: ProfileFieldGroupId) => hideTitleOf?.includes(group) ?? false;
  const platformListId = useId();
  // 语言标签用 datalist 而不是选单：常用的四种一点即选，别的 BCP 47 标签照样能手填（ADR-0359 决定四只锁形状）。
  const languageListId = useId();
  // 国家与币种的选项显名字：订阅名表，读回时重绘。
  const refdataNames = useRefdataNames();
  // 三种地址的国家与收款账户的币种只列本公司启用着的（启用范围管住新登记）。每次打开都现问：人常是刚去基础数据启用了再回来。
  // null 是还在读或读不到——那时退回手填，由服务端去答，不把读不到当成一个都没启用。
  const enabledCountries = enabledCodesFromAnswer(useLoaded(listCountryEnablements, { fresh: true }));
  const enabledCurrencies = enabledCodesFromAnswer(useLoaded(listCurrencyEnablements, { fresh: true }));
  const setInvoiceTitle = (index: number, change: Partial<LegalEntityProfileDraft['invoiceTitles'][number]>) =>
    patch({ invoiceTitles: draft.invoiceTitles.map((row, at) => (at === index ? { ...row, ...change } : row)) });
  const setContact = (index: number, change: Partial<ContactDraft>) =>
    patch({ contacts: draft.contacts.map((row, at) => (at === index ? { ...row, ...change } : row)) });
  const setBankAccount = (index: number, change: Partial<BankAccountDraft>) =>
    patch({ bankAccounts: draft.bankAccounts.map((row, at) => (at === index ? { ...row, ...change } : row)) });
  // 办公与通信地址多数公司不登：没填的收成一个「添加」按钮，点开才出那五格；填了的一直展开。
  const [openedAddresses, setOpenedAddresses] = useState<ReadonlySet<string>>(() => new Set(initialOpenAddress ? [initialOpenAddress] : []));
  // 中间行只有跨境收款才用得上：同样没填就收着，按账户行记点开了哪几个。
  const [openedIntermediaries, setOpenedIntermediaries] = useState<ReadonlySet<number>>(() => new Set());
  // 收款账户与联系人平时每行收成一行摘要（ProfileFormRow）；缺必填或被点了问题的行一直开着。新添的行先点开——
  // 它多半也缺必填、本来就开着，记这一笔是为了填完必填之后不在人手底下自己收起来。
  const openBankRows = useOpenRows(initialOpenRow);
  const openContactRows = useOpenRows(initialOpenRow);
  const openTaxRows = useOpenRows(initialOpenRow);
  const setTaxNumber = (index: number, change: Partial<LegalEntityProfileDraft['taxNumbers'][number]>) =>
    patch({ taxNumbers: draft.taxNumbers.map((item, at) => (at === index ? { ...item, ...change } : item)) });
  return (
    <>
      <datalist id={platformListId}>
        {['微信', '企业微信', 'WhatsApp', 'Telegram', 'LINE', 'QQ', 'LinkedIn', 'Skype'].map((platform) => <option key={platform} value={platform} />)}
      </datalist>
      <datalist id={languageListId}>
        {invoiceTitleLanguageOptions.map((option) => <option key={option.value} value={option.value} label={option.label} />)}
      </datalist>
      {show('company') ? (
        <LegalEntityCompanyFields
          draft={draft}
          patch={patch}
          problems={problems}
          locked={locked}
          titleHidden={titleHidden('company')}
          enabledCurrencies={enabledCurrencies}
          refdataNames={refdataNames}
        />
      ) : null}
      {show('representative') ? (
      <FormGroup title="代表人 / 负责人" titleHidden={titleHidden('representative')}>
        <Field label="身份类型" path="profiles[0].representative" problems={problems}>
          <select
            aria-label="代表人身份类型"
            value={draft.representativeKind}
            disabled={locked}
            onChange={(event) =>
              patch({ representativeKind: event.target.value as LegalEntityProfileDraft['representativeKind'] })
            }
            className={selectClass}
          >
            <option value="">未选</option>
            <option value="LEGAL_REPRESENTATIVE">法定代表人</option>
            <option value="RESPONSIBLE_PERSON">登记负责人</option>
          </select>
        </Field>
        <Field label="姓名" path="profiles[0].representative" problems={problems}>
          <Input
            aria-label="代表人姓名"
            value={draft.representativeName}
            readOnly={locked}
            onChange={(event) => patch({ representativeName: event.target.value })}
          />
        </Field>
      </FormGroup>
      ) : null}
      {show('addresses') ? (
      <FormGroup
        title="地址"
        titleHidden={titleHidden('addresses')}
      >
        {(
          [
            ['registeredAddress', '注册地址', 'addressCountry', 'addressLines', 'address'],
            ['officeAddress', '办公地址', 'officeCountry', 'officeLines', 'office'],
            ['correspondenceAddress', '通信地址', 'correspondenceCountry', 'correspondenceLines', 'correspondence'],
          ] as const
        ).map(([path, label, country, lines, part]) => {
          const optional = path !== 'registeredAddress';
          const filled = [draft[country], draft[lines], draft[`${part}City`], draft[`${part}Subdivision`], draft[`${part}PostalCode`]].some((value) => value.trim() !== '');
          // 收着的两种地址不在这里各画一行：它们的「添加」并排摆在这一组的末尾，说明只说一遍。
          if (optional && !filled && !openedAddresses.has(path)) return null;
          return (
          <div key={path} className="md:col-span-2 grid gap-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
            <FieldAnchor path={`profiles[0].${path}`}>
              <Field
                label={`${label}国家 / 地区${path === 'registeredAddress' && !registeredAddressOptional ? ' *' : ''}`}
                path={`profiles[0].${path}`}
                problems={problems}
              >
                {enabledCountries === null ? (
                  <Input
                    aria-label={`${label}国家 / 地区`}
                    placeholder="如 CN、SG"
                    value={draft[country]}
                    readOnly={locked}
                    onChange={(event) => patch({ [country]: event.target.value })}
                  />
                ) : (
                  <SearchableSelect
                    options={enabledCountryOptions(registrationCountry && path === 'registeredAddress' ? enabledCountries.filter(c => c === registrationCountry) : enabledCountries, refdataNames)}
                    value={draft[country]}
                    disabled={locked}
                    onChange={(value) => patch({ [country]: value })}
                    unknownNote={notEnabledNote}
                  />
                )}
                {path === 'registeredAddress' ? (
                  <span className="mt-1 block type-body text-idpxyz-breadcrumb">
                    {enabledCountries === null
                      ? '国家和地区读取失败，请输入两位国家代码。'
                      : enabledCountries.length === 0
                        ? `本公司还没有启用任何国家 / 地区：${enableCountriesHint}。`
                        : null}
                  </span>
                ) : null}
              </Field>
            </FieldAnchor>
            <FieldAnchor path={`profiles[0].${path}.lines`}>
              <Field
                help={path === 'registeredAddress' ? companyHelp.address : '与注册地址不同时填写。'}
                label={`${label}${path === 'registeredAddress' && !registeredAddressOptional ? ' *' : '（选填）'}`}
                path={`profiles[0].${path}.lines`}
                problems={problems}
              >
                <Textarea
                  aria-label={label}
                  rows={2}
                  placeholder="街道、门牌、楼层，一行一段"
                  value={draft[lines]}
                  readOnly={locked}
                  onChange={(event) => patch({ [lines]: event.target.value })}
                />
              </Field>
            </FieldAnchor>
            <AddressPartsFields
              path={`profiles[0].${path}`}
              label={label}
              country={draft[country]}
              linesFilled={draft[lines].trim() !== ''}
              city={draft[`${part}City`]}
              subdivision={draft[`${part}Subdivision`]}
              postalCode={draft[`${part}PostalCode`]}
              locked={locked}
              problems={problems}
              onChange={(change) =>
                patch({
                  ...(change.city === undefined ? {} : { [`${part}City`]: change.city }),
                  ...(change.subdivision === undefined ? {} : { [`${part}Subdivision`]: change.subdivision }),
                  ...(change.postalCode === undefined ? {} : { [`${part}PostalCode`]: change.postalCode }),
                })
              }
            />
            {optional ? (
              <div className="sm:col-start-2">
                <Button
                  variant="ghost"
                  disabled={locked}
                  onClick={() => {
                    patch({ [country]: '', [lines]: '', [`${part}City`]: '', [`${part}Subdivision`]: '', [`${part}PostalCode`]: '' });
                    setOpenedAddresses(new Set([...openedAddresses].filter((opened) => opened !== path)));
                  }}
                >
                  不登{label}
                </Button>
              </div>
            ) : null}
          </div>
          );
        })}
        {(() => {
          const collapsed = (
            [
              ['officeAddress', '办公地址', [draft.officeCountry, draft.officeLines, draft.officeCity, draft.officeSubdivision, draft.officePostalCode]],
              ['correspondenceAddress', '通信地址', [draft.correspondenceCountry, draft.correspondenceLines, draft.correspondenceCity, draft.correspondenceSubdivision, draft.correspondencePostalCode]],
            ] as const
          ).filter(([path, , values]) => !openedAddresses.has(path) && values.every((value) => value.trim() === ''));
          return collapsed.length > 0 ? (
            <div className="md:col-span-2 flex flex-wrap items-center gap-2">
              {collapsed.map(([path, label]) => (
                <AddRowButton key={path} disabled={locked} onClick={() => setOpenedAddresses(new Set([...openedAddresses, path]))}>添加{label}</AddRowButton>
              ))}
            </div>
          ) : null;
        })()}
      </FormGroup>
      ) : null}
      {show('addresses') ? (
      <FormGroup
        title="公司联系方式"
        titleHidden={titleHidden('addresses')}

      >
        <Field label="电话" path="profiles[0].channels.phone" problems={problems}>
          <Input
            aria-label="公司电话"
            placeholder="带国家区号，如 +86 755 0000 0000"
            value={draft.companyPhone}
            readOnly={locked}
            onChange={(event) => patch({ companyPhone: event.target.value })}
          />
        </Field>
        <Field label="邮箱" path="profiles[0].channels.email" problems={problems}>
          <Input
            aria-label="公司邮箱"
            type="email"
            value={draft.companyEmail}
            readOnly={locked}
            onChange={(event) => patch({ companyEmail: event.target.value })}
          />
        </Field>
        <Field label="网址" path="profiles[0].channels.website" problems={problems}>
          <Input
            aria-label="公司网址"
            value={draft.companyWebsite}
            readOnly={locked}
            onChange={(event) => patch({ companyWebsite: event.target.value })}
          />
        </Field>
      </FormGroup>
      ) : null}
      {show('invoicing') ? (
      <FormGroup
        title="税务与开票"
        titleHidden={titleHidden('invoicing')}
      >
        <div>
          <Field label="开票抬头" help={companyHelp.title} path="profiles[0].invoiceTitle" problems={problems}>
            <Input
              aria-label="开票抬头"
              value={draft.invoiceTitle}
              readOnly={locked}
              onChange={(event) => patch({ invoiceTitle: event.target.value })}
            />
          </Field>
          {!registeredAddressOptional && !draft.invoiceTitle.trim() && (
            <p className="mt-1 type-body text-idpxyz-breadcrumb">未填写主抬头，可保存资料，但无法开票。</p>
          )}
          {companyName && draft.invoiceTitle !== companyName && <button type="button" disabled={locked}
            className="mt-1 type-body text-idpxyz-accent hover:underline" onClick={() => patch({ invoiceTitle: companyName })}>
            使用公司法定名称
          </button>}
        </div>
        <Field label="主抬头语言" help={companyHelp.language} path="profiles[0].invoiceTitleLanguage" problems={problems}>
          <Input
            list={languageListId}
            aria-label="主抬头语言"
            placeholder="如 zh-Hans、en（选填）"
            className="font-mono type-value"
            value={draft.invoiceTitleLanguage}
            readOnly={locked}
            onChange={(event) => patch({ invoiceTitleLanguage: event.target.value })}
          />
        </Field>
        <div className="md:col-span-2 space-y-2">
          <p className="type-body font-medium text-idpxyz-text">其他语言的抬头（选填）</p>
          {draft.invoiceTitles.map((row, index) => (
            <div key={index} className="space-y-1">
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] items-start gap-2">
                <Input
                  list={languageListId}
                  aria-label={`其他语言的抬头 ${index + 1} 语言`}
                  placeholder="语言，如 en"
                  className="font-mono type-value"
                  value={row.language}
                  readOnly={locked}
                  onChange={(event) => setInvoiceTitle(index, { language: event.target.value })}
                />
                <FieldAnchor path={`profiles[0].invoiceTitles[${index}].title`}>
                  <Input
                    aria-label={`其他语言的抬头 ${index + 1} 抬头`}
                    placeholder="该语言的抬头"
                    value={row.title}
                    readOnly={locked}
                    onChange={(event) => setInvoiceTitle(index, { title: event.target.value })}
                  />
                </FieldAnchor>
                <RemoveIconButton
                  aria-label={`移除其他语言的抬头 ${index + 1}`}
                  disabled={locked}
                  onClick={() => patch({ invoiceTitles: draft.invoiceTitles.filter((_, at) => at !== index) })} />
              </div>
              <Problems lines={problems[`profiles[0].invoiceTitles[${index}]`]} />
            </div>
          ))}
          <AddRowButton
            disabled={locked}
            onClick={() => patch({ invoiceTitles: [...draft.invoiceTitles, { language: '', title: '' }] })}
          >添加其他语言的抬头</AddRowButton>
        </div>
        {/* 币种不在本表单：结算政策按公司主体、相对方与合同解析，这里只指路（票 company-subject-ux/04 第 7 项）。 */}
        <p className="md:col-span-2 type-body leading-5 text-idpxyz-breadcrumb">
          开票币种由
          <a
            href={settlementPolicyHash}
            className="text-idpxyz-accent underline-offset-2 hover:underline"
            onClick={(event) => {
              event.preventDefault();
              onLeave(settlementPolicyHash);
            }}
          >
            结算政策
          </a>
          确定。
        </p>
        <div className="md:col-span-2">
          <p className="mb-2 type-body font-medium text-idpxyz-text"><FieldLabel label="监管登记号（税务/海关）" help={companyHelp.tax} /></p>
          <div className="mb-2 space-y-2">
            {draft.taxNumbers.map((row, index) => (
              <TaxNumberRow
                key={index}
                index={index}
                row={row}
                registeredCountry={taxNumberCountry ?? draft.addressCountry}
                enabledCountries={enabledCountries}
                refdataNames={refdataNames}
                locked={locked}
                problems={problems}
                open={openTaxRows.has(index)}
                onToggle={() => openTaxRows.toggle(index)}
                onStick={() => openTaxRows.add(index)}
                onChange={(change) => setTaxNumber(index, change)}
                onRemove={() => {
                  openTaxRows.removed(index);
                  patch({ taxNumbers: draft.taxNumbers.filter((_, at) => at !== index) });
                }}
              />
            ))}
          </div>
          <Problems lines={problems['profiles[0].taxRegistrationNumbers']} />
          <AddRowButton
            disabled={locked}
            onClick={() => {
              openTaxRows.add(draft.taxNumbers.length);
              patch({ taxNumbers: [...draft.taxNumbers, { ...emptyTaxNumberDraft }] });
            }}
          >添加监管登记号</AddRowButton>

        </div>
      </FormGroup>
      ) : null}
      {show('bankAccounts') ? (
      <FormGroup
        title="收款账户"
        titleHidden={titleHidden('bankAccounts')}
      >
        <div className="md:col-span-2 space-y-2">
          {draft.bankAccounts.map((row, index) => (
            <ProfileFormRow
              key={index}
              title={row.label.trim() || `收款账户 ${index + 1}`}
              summary={bankAccountSummary(row, refdataNames)}
              open={openBankRows.has(index)}
              forcedOpen={bankAccountRequiredKeys.some((key) => row[key].trim() === '') || rowHasProblems(problems, `profiles[0].bankAccounts[${index}]`)}
              onToggle={() => openBankRows.toggle(index)}
              onStick={() => openBankRows.add(index)}
              onRemove={() => {
                openBankRows.removed(index);
                patch({ bankAccounts: draft.bankAccounts.filter((_, at) => at !== index) });
              }}
              removeLabel={`移除收款账户 ${index + 1}`}
              locked={locked}
            >
              <div className="grid gap-3 sm:grid-cols-2">
                {bankAccountLeadFields.map((field) => (
                  <BankAccountTextField key={field[0]} field={field} index={index} row={row} locked={locked} problems={problems} onChange={(change) => setBankAccount(index, change)} />
                ))}
                <BankAccountCurrencyField
                  index={index}
                  value={row.currency}
                  locked={locked}
                  problems={problems}
                  names={refdataNames}
                  enabled={enabledCurrencies}
                  onChange={(currency) => setBankAccount(index, { currency })}
                />
                {row.intermediaryBankName.trim() !== '' || row.intermediarySwiftCode.trim() !== '' || openedIntermediaries.has(index) ? (
                  bankAccountTailFields.map((field) => (
                    <BankAccountTextField key={field[0]} field={field} index={index} row={row} locked={locked} problems={problems} onChange={(change) => setBankAccount(index, change)} />
                  ))
                ) : (
                  <div className="sm:col-span-2">
                    <AddRowButton
                      disabled={locked}
                      title="跨境汇款经中间行转账时填写"
                      onClick={() => setOpenedIntermediaries(new Set([...openedIntermediaries, index]))}
                    >添加中间行</AddRowButton>
                  </div>
                )}
                <Field label="备注" path={`profiles[0].bankAccounts[${index}].note`} problems={problems}>
                  <Input
                    aria-label={`收款账户 ${index + 1} 备注`}
                    value={row.note}
                    readOnly={locked}
                    onChange={(event) => setBankAccount(index, { note: event.target.value })}
                  />
                </Field>
              </div>
              <label className="mt-3 flex items-start gap-2 type-value text-idpxyz-text" data-field-path={`profiles[0].bankAccounts[${index}].defaultForCurrency`}>
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={row.defaultForCurrency}
                  disabled={locked}
                  // 一个币种只有一个默认：勾上这一个，同币种的其余几个一并取消。
                  onChange={(event) =>
                    patch({
                      bankAccounts: draft.bankAccounts.map((other, at) =>
                        at === index
                          ? { ...other, defaultForCurrency: event.target.checked }
                          : event.target.checked && other.currency.trim() !== '' && other.currency.trim() === row.currency.trim()
                            ? { ...other, defaultForCurrency: false }
                            : other,
                      ),
                    })
                  }
                />
                <span>设为该币种的默认收款账户</span>
              </label>
              <Problems lines={problems[`profiles[0].bankAccounts[${index}].defaultForCurrency`]} />
              <Problems lines={problems[`profiles[0].bankAccounts[${index}]`]} />
            </ProfileFormRow>
          ))}
          {draft.bankAccounts.length === 0 ? <p className="type-body text-idpxyz-breadcrumb">暂无收款账户</p> : null}
          <AddRowButton
            disabled={locked}
            onClick={() => {
              openBankRows.add(draft.bankAccounts.length);
              patch({
                bankAccounts: [
                  ...draft.bankAccounts,
                  { ...emptyBankAccountDraft },
                ],
              });
            }}
          >添加收款账户</AddRowButton>
        </div>
      </FormGroup>
      ) : null}
      {show('contacts') ? (
      <FormGroup title="联系人" titleHidden={titleHidden('contacts')}>
        <div className="md:col-span-2 space-y-2">
          {draft.contacts.map((row, index) => (
            <ProfileFormRow
              key={index}
              title={row.name.trim() || `联系人 ${index + 1}`}
              summary={contactSummary(row)}
              open={openContactRows.has(index)}
              forcedOpen={row.name.trim() === '' || rowHasProblems(problems, `profiles[0].contacts[${index}]`)}
              onToggle={() => openContactRows.toggle(index)}
              onStick={() => openContactRows.add(index)}
              onRemove={() => {
                openContactRows.removed(index);
                patch({ contacts: draft.contacts.filter((_, at) => at !== index) });
              }}
              removeLabel={`移除联系人 ${index + 1}`}
              locked={locked}
            >
              <div className="grid gap-3 sm:grid-cols-2">
                {(
                  [
                    ['name', '姓名 *'],
                    ['department', '部门'],
                    ['position', '职务'],
                    ['email', '邮箱'],
                    ['phone', '电话'],
                  ] as const
                ).map(([key, label]) => {
                  const path = `profiles[0].contacts[${index}]${key === 'name' ? '' : '.' + key}`;
                  const field = (
                    <Field label={label} path={path} problems={problems}>
                      <Input
                        aria-label={`联系人 ${index + 1} ${label}`}
                        value={row[key] ?? ''}
                        readOnly={locked}
                        onChange={(event) => setContact(index, { [key]: event.target.value })}
                      />
                    </Field>
                  );
                  return key === 'name' ? (
                    <FieldAnchor key={key} path={path}>
                      {field}
                    </FieldAnchor>
                  ) : (
                    <div key={key}>{field}</div>
                  );
                })}
              </div>
              <div className="mt-4 space-y-2">
                <p className="type-body font-medium text-idpxyz-text">社交账号（选填）</p>
                {(row.socialAccounts ?? []).map((social, accountIndex) => (
                  <div key={accountIndex} className="space-y-1">
                    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] items-start gap-2">
                      <Input
                        list={platformListId}
                        aria-label={`联系人 ${index + 1} 社交账号 ${accountIndex + 1} 平台`}
                        placeholder="选择或填写平台"
                        value={social.platform}
                        onChange={(event) => setContact(index, { socialAccounts: row.socialAccounts!.map((item, at) => at === accountIndex ? { ...item, platform: event.target.value } : item) })}
                      />
                      <Input
                        aria-label={`联系人 ${index + 1} 社交账号 ${accountIndex + 1} 账号`}
                        placeholder="账号或资料链接"
                        value={social.account}
                        onChange={(event) => setContact(index, { socialAccounts: row.socialAccounts!.map((item, at) => at === accountIndex ? { ...item, account: event.target.value } : item) })}
                      />
                      <RemoveIconButton aria-label={`移除联系人 ${index + 1} 社交账号 ${accountIndex + 1}`} onClick={() => setContact(index, { socialAccounts: row.socialAccounts!.filter((_, at) => at !== accountIndex) })} />
                    </div>
                    <Problems lines={problems[`profiles[0].contacts[${index}].socialAccounts[${accountIndex}]`]} />
                  </div>
                ))}
                <AddRowButton aria-label={`为联系人 ${index + 1} 添加社交账号`} onClick={() => setContact(index, { socialAccounts: [...(row.socialAccounts ?? []), { platform: '', account: '' }] })}>添加社交账号</AddRowButton>
              </div>
              <FieldLabel className="mt-3 type-body font-medium" label="联系人用途" help={companyHelp.contact} helpLabel={`联系人 ${index + 1} 用途`} />
              <div className="mt-1 flex flex-wrap gap-x-5 gap-y-2">
                {(Object.entries(contactPurposeLabels) as [ContactPurpose, string][]).map(([purpose, label]) => {
                  const selected = row.purposes?.includes(purpose) ?? false;
                  return (
                    <div key={purpose} className="flex flex-wrap items-center gap-2 type-body text-idpxyz-text">
                      <label className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={(event) =>
                            setContact(index, {
                              purposes: event.target.checked
                                ? [...(row.purposes ?? []), purpose]
                                : (row.purposes ?? []).filter((value) => value !== purpose),
                              primaryFor: (row.primaryFor ?? []).filter((value) => value !== purpose),
                            })
                          }
                        />
                        {label}
                      </label>
                      {selected ? (
                        <label
                          className="flex items-center gap-1 text-idpxyz-breadcrumb"
                          data-field-path={`profiles[0].contacts[${index}].primaryFor.${purpose}`}
                        >
                          <input
                            type="checkbox"
                            aria-label={`联系人 ${index + 1} ${label}主要联系人`}
                            checked={row.primaryFor?.includes(purpose) ?? false}
                            onChange={(event) =>
                              patch({
                                contacts: draft.contacts.map((contact, at) => ({
                                  ...contact,
                                  primaryFor:
                                    at === index && event.target.checked
                                      ? [...(contact.primaryFor ?? []).filter((value) => value !== purpose), purpose]
                                      : (contact.primaryFor ?? []).filter((value) => value !== purpose),
                                })),
                              })
                            }
                          />
                          主要
                        </label>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </ProfileFormRow>
          ))}
          {draft.contacts.length === 0 ? <p className="type-body text-idpxyz-breadcrumb">暂无联系人</p> : null}
          <AddRowButton
            disabled={locked}
            onClick={() => {
              openContactRows.add(draft.contacts.length);
              patch({
                contacts: [
                  ...draft.contacts,
                  { name: '', email: '', phone: '', department: '', position: '', purposes: [], primaryFor: [] },
                ],
              });
            }}
          >添加联系人</AddRowButton>
        </div>
      </FormGroup>
      ) : null}
    </>
  );
}

/** 收款账户的必填四格：缺任何一格的行不许收起（与 legalEntityProfileMissingFields 点名的是同四格）。 */
const bankAccountRequiredKeys = ['holderName', 'bankName', 'accountNumber', 'currency'] as const;

/** 收着的收款账户行的摘要：币种、户名、开户行、账号，末尾标默认。够人认出是哪一个，不必点开。 */
function bankAccountSummary(row: BankAccountDraft, names: RefdataNames): string {
  const parts = [row.currency.trim() === '' ? '' : currencyLabel(row.currency.trim(), names), row.holderName.trim(), row.bankName.trim(), row.accountNumber.trim()];
  return [...parts.filter((part) => part !== ''), ...(row.defaultForCurrency ? ['默认'] : [])].join(' · ');
}

/** 收着的联系人行的摘要：部门职务、用途（主要的标出来）、电话、邮箱。 */
function contactSummary(row: ContactDraft): string {
  const primary = new Set<string>(row.primaryFor ?? []);
  const purposes = (row.purposes ?? []).map((purpose) => `${contactPurposeLabels[purpose] ?? purpose}${primary.has(purpose) ? '（主要）' : ''}`).join('、');
  return [[row.department, row.position].map((part) => (part ?? '').trim()).filter((part) => part !== '').join(' '), purposes, (row.phone ?? '').trim(), (row.email ?? '').trim()]
    .filter((part) => part !== '')
    .join(' · ');
}

type BankAccountTextKey = Exclude<keyof BankAccountDraft, 'defaultForCurrency' | 'currency' | 'note'>;
type BankAccountTextFieldSpec = readonly [key: BankAccountTextKey, label: string, placeholder: string];

/** 币种格之前的几格：先说是谁的哪个账户，再说境内外各凭什么找到这家行。 */
const bankAccountLeadFields: readonly BankAccountTextFieldSpec[] = [
  ['label', '用途标签', '如 人民币对公、美元收款'],
  ['holderName', '户名 *', ''],
  ['bankName', '开户行 *', ''],
  ['accountNumber', '账号 / IBAN *', '账号原样填'],
  ['swiftCode', 'SWIFT / BIC', ''],
  ['clearingCode', '境内清算行号', '联行号（CNAPS）、ABA、Sort Code、BSB 等'],
  ['bankAddress', '开户行地址', ''],
];

/** 币种格之后的几格：跨境汇款要经代理行时才用得上的中间行。 */
const bankAccountTailFields: readonly BankAccountTextFieldSpec[] = [
  ['intermediaryBankName', '中间行名称', '跨境汇款要经代理行时填'],
  ['intermediarySwiftCode', '中间行 SWIFT / BIC', ''],
];

const bankAccountMonoKeys: readonly BankAccountTextKey[] = ['accountNumber', 'swiftCode', 'clearingCode', 'intermediarySwiftCode'];

/** 收款账户的一格文本；账号与两格 SWIFT 底下当场说格式像不像（bank-account-hints.ts）。 */
function BankAccountTextField({
  field: [key, label, placeholder],
  index,
  row,
  locked,
  problems,
  onChange,
}: {
  field: BankAccountTextFieldSpec;
  index: number;
  row: BankAccountDraft;
  locked: boolean;
  problems: Record<string, string[]>;
  onChange: (change: Partial<BankAccountDraft>) => void;
}) {
  const path = `profiles[0].bankAccounts[${index}].${key}`;
  return (
    <FieldAnchor path={path}>
      <Field label={label} path={path} problems={problems}>
        <Input
          aria-label={`收款账户 ${index + 1} ${label.replace(' *', '')}`}
          placeholder={placeholder || undefined}
          className={bankAccountMonoKeys.includes(key) ? 'font-mono type-value' : undefined}
          value={row[key]}
          readOnly={locked}
          onChange={(event) => onChange({ [key]: event.target.value })}
        />
        {key === 'accountNumber' ? <RegistrationNumberHintLine hint={accountNumberHintOf(row.accountNumber)} /> : null}
        {key === 'swiftCode' ? <RegistrationNumberHintLine hint={swiftCodeHintOf(row.swiftCode)} /> : null}
        {key === 'intermediarySwiftCode' ? <RegistrationNumberHintLine hint={swiftCodeHintOf(row.intermediarySwiftCode)} /> : null}
      </Field>
    </FieldAnchor>
  );
}

/**
 * 收款账户的币种格：候选是本公司启用着的币种（基础数据 › 币种），显「人民币（CNY）」、值是码。启用范围读不回时退回手填并
 * 提示填 ISO 4217——收不收由服务端判（码要在产品内置目录里、本公司此刻启用着），表单不替目录造码，也不在本地判形状。
 */
function BankAccountCurrencyField({
  index,
  value,
  locked,
  problems,
  names,
  enabled,
  onChange,
}: {
  index: number;
  value: string;
  locked: boolean;
  problems: Record<string, string[]>;
  names: RefdataNames;
  /** 本公司启用着的币种码；null 是还在读或读不到。 */
  enabled: readonly string[] | null;
  onChange: (currency: string) => void;
}) {
  const path = `profiles[0].bankAccounts[${index}].currency`;
  return (
    <FieldAnchor path={path}>
      <Field label="币种 *" help={companyHelp.bank} helpLabel={`收款账户 ${index + 1} 币种`} path={path} problems={problems}>
        {enabled !== null ? (
          <>
            <SearchableSelect
              ariaLabel={`收款账户 ${index + 1} 币种`}
              options={enabledCurrencyOptions(enabled, names)}
              value={value}
              disabled={locked}
              onChange={onChange}
              unknownNote={notEnabledNote}
            />
            {enabled.length === 0 ? (
              <span className="mt-1 block type-body text-idpxyz-breadcrumb">本公司还没有启用任何币种：{enableCurrenciesHint}。</span>
            ) : null}
          </>
        ) : (
          <>
            <Input
              aria-label={`收款账户 ${index + 1} 币种`}
              placeholder="如 CNY、USD"
              className="font-mono type-value"
              value={value}
              readOnly={locked}
              onChange={(event) => onChange(event.target.value)}
            />
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">币种读取失败，请输入三位币种代码。</span>
          </>
        )}
      </Field>
    </FieldAnchor>
  );
}

/**
 * 监管登记号的一行：发号国家 / 地区、类型、号。类型候选是目录里资料层、国家 = 发号国家 / 地区的类型，由读口按这两格收窄
 * （registration-number-type-candidates.ts），显目录译名，码进载荷；发号国家 / 地区不改就是公司自己的注册国家 / 地区。
 * 目录里这一国家没有资料层类型、或目录读不到时退回手填类型码并指路——要加类型得先到基础数据配置，表单不替目录造码。
 * 号底下那一行当场说这一类号该长什么样、填的对不对得上；合不合目录仍由服务端登记时判。
 */
function TaxNumberRow({
  index,
  row,
  registeredCountry,
  enabledCountries,
  refdataNames,
  locked,
  problems,
  open,
  onToggle,
  onStick,
  onChange,
  onRemove,
}: {
  open: boolean;
  onToggle: () => void;
  onStick: () => void;
  index: number;
  row: LegalEntityProfileDraft['taxNumbers'][number];
  registeredCountry: string;
  enabledCountries: readonly string[] | null;
  refdataNames: RefdataNames;
  locked: boolean;
  problems: Record<string, string[]>;
  onChange: (change: Partial<LegalEntityProfileDraft['taxNumbers'][number]>) => void;
  onRemove: () => void;
}) {
  const registered = registeredCountry.trim();
  const issuing = row.country.trim() === '' ? registered : row.country.trim();
  const candidates = useRegistrationNumberTypeCandidates('PROFILE', issuing);
  const types = candidates?.kind === 'outcome' ? candidates.body.registrationNumberTypes : [];
  const options = profileTaxTypeOptions(types, issuing);
  const selectedType = types.find((type) => type.layer === 'PROFILE' && type.countryCode === issuing && type.typeCode === row.typeCode.trim());
  const hint = registrationNumberHintOf(selectedType, row.number);
  const typePath = `profiles[0].taxRegistrationNumbers[${index}].typeCode`;
  // 别国候选：本公司启用着的、不是注册地的那些；这一行已经点名的国家即使后来停用了也照列，不让它从选单里消失。
  const others = [...new Set([...(enabledCountries ?? []), ...(row.country.trim() === '' ? [] : [row.country.trim()])])]
    .filter((code) => code !== registered)
    .sort();
  const countryName = (code: string) => countryLabel(code, refdataNames);
  const reason =
    issuing === ''
      ? '请先选择注册地址所在国家或地区。'
      : candidates === null
        ? '正在读取注册号类型…'
        : candidates.kind === 'outcome'
          ? `${issuing} 暂无可用的监管登记号类型。`
          : '注册号类型读取失败，可手动输入类型代码。';
  // 收着时的一行：类型叫什么（目录里有名字用名字，没有按码）、号码、别国发的点出是哪国、有到期日的带上。
  const typeName = options.find((option) => option.value === row.typeCode.trim())?.label ?? row.typeCode.trim();
  const summary = [row.number.trim(), row.country.trim() !== '' && row.country.trim() !== registered ? countryName(row.country.trim()) : '', row.validUntil ? `有效期至 ${row.validUntil}` : '']
    .filter((part) => part !== '')
    .join(' · ');
  return (
    <ProfileFormRow
      title={typeName || `监管登记号 ${index + 1}`}
      summary={<span className="font-mono">{summary}</span>}
      open={open}
      // 格式对不上的也不许收：那句提醒只在点开的行里有，收起来人就看不见了。
      forcedOpen={row.typeCode.trim() === '' || row.number.trim() === '' || hint?.tone === 'bad' || hint?.tone === 'warn' || rowHasProblems(problems, `profiles[0].taxRegistrationNumbers[${index}]`)}
      onToggle={onToggle}
      onStick={onStick}
      onRemove={onRemove}
      removeLabel={`移除监管登记号 ${index + 1}`}
      locked={locked}
    >
    <div className="grid grid-cols-2 items-start gap-x-3 gap-y-2">
      <Field label="发号国家 / 地区" help={companyHelp.issuer} helpLabel={`监管登记号 ${index + 1} 发号国家或地区`} path={`profiles[0].taxRegistrationNumbers[${index}].countryCode`} problems={problems}>
        {enabledCountries === null && row.country.trim() === '' ? (
          <Input
            aria-label={`监管登记号 ${index + 1} 发号国家 / 地区`}
            placeholder="默认使用注册地，可输入两位国家代码"
            value={row.country}
            readOnly={locked}
            onChange={(event) => onChange({ country: event.target.value.toUpperCase(), typeCode: '' })}
          />
        ) : (
          <select
            aria-label={`监管登记号 ${index + 1} 发号国家 / 地区`}
            value={row.country.trim() === registered ? '' : row.country.trim()}
            disabled={locked}
            // 换了国家，原来选的类型是另一国目录里的码，清掉重选。
            onChange={(event) => onChange({ country: event.target.value, typeCode: '' })}
            className={selectClass}
          >
            <option value="">{registered === '' ? '注册地' : `注册地 · ${countryName(registered)}`}</option>
            {others.map((code) => (
              <option key={code} value={code}>
                {countryName(code)}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="类型" path={typePath} problems={problems}>
        {options.length > 0 ? (
          <SearchableSelect options={options} value={row.typeCode} disabled={locked} onChange={(typeCode) => onChange({ typeCode })} unknownNote="手填，不在目录上" />
        ) : (
          <>
            <Input
              aria-label={`监管登记号 ${index + 1} 类型`}
              placeholder="类型码"
              className="font-mono type-value"
              value={row.typeCode}
              readOnly={locked}
              onChange={(event) => onChange({ typeCode: event.target.value })}
            />
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">{reason}{issuing && candidates?.kind === 'outcome' && '请在「基础数据 › 注册号类型」中配置。'}</span>
          </>
        )}
      </Field>
      <div className="col-span-2">
        <Field label="号码" help={registrationNumberHintOf(selectedType, '')?.text} helpLabel={`监管登记号 ${index + 1} 号码`} path={`profiles[0].taxRegistrationNumbers[${index}].number`} problems={problems}>
          <Input
            aria-label={`监管登记号 ${index + 1} 号码`}
            placeholder="按证照填写登记号"
            className="font-mono type-value"
            value={row.number}
            readOnly={locked}
            onChange={(event) => onChange({ number: event.target.value })}
          />
          {hint?.tone !== 'muted' && <RegistrationNumberHintLine hint={hint} />}
        </Field>
      </div>
      <div className="col-span-2 sm:max-w-[16rem]">
        <Field label="有效期至（选填）" help={companyHelp.validUntil} helpLabel={`监管登记号 ${index + 1} 有效期至`} path={`profiles[0].taxRegistrationNumbers[${index}].validUntil`} problems={problems}>
          <Input
            aria-label={`监管登记号 ${index + 1} 有效期至`}
            type="date"
            value={row.validUntil}
            readOnly={locked}
            onChange={(event) => onChange({ validUntil: event.target.value })}
          />
          {validityNote(validityStateOf(row.validUntil, localDateOf(new Date()))) ? (
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">{validityNote(validityStateOf(row.validUntil, localDateOf(new Date())))}</span>
          ) : null}
        </Field>
      </div>
    </div>
    </ProfileFormRow>
  );
}

/**
 * 一个地址上单列的三格：城市、省州、邮编。街道门牌仍按行填在上面那一格；这三格单列出来，单据与对接系统才能各取各的。
 * 省州的候选与叫法、邮编的格式都取自基础数据里这个国家 / 地区的作业属性，只提醒不拦（reference-data/country-rules.ts）。
 */
function AddressPartsFields({
  path,
  label,
  country,
  linesFilled,
  city,
  subdivision,
  postalCode,
  locked,
  problems,
  onChange,
}: {
  path: string;
  label: string;
  country: string;
  /** 街道行填了没有：没填的地址不催邮编。 */
  linesFilled: boolean;
  city: string;
  subdivision: string;
  postalCode: string;
  locked: boolean;
  problems: Record<string, string[]>;
  onChange: (change: { city?: string; subdivision?: string; postalCode?: string }) => void;
}) {
  const rules = useAddressRules(country);
  const reminders = addressReminders({ countryCode: country, postalCode, region: subdivision }, rules, { blankIsUnchanged: !linesFilled });
  const listId = useId();
  const regionWord = reminders.regionWord ?? '省 / 州';
  const note = (text: string | null) => (text ? <span className="mt-1 block type-body text-idpxyz-breadcrumb">{text}</span> : null);
  return (
    <div className="grid gap-3 sm:col-start-2 sm:grid-cols-3">
      <Field label="城市" path={`${path}.city`} problems={problems}>
        <Input aria-label={`${label}城市`} value={city} readOnly={locked} onChange={(event) => onChange({ city: event.target.value })} />
      </Field>
      <Field label={regionWord} path={`${path}.subdivision`} problems={problems}>
        <Input
          aria-label={`${label}${regionWord}`}
          list={rules.subdivisions.length > 0 ? listId : undefined}
          value={subdivision}
          readOnly={locked}
          onChange={(event) => onChange({ subdivision: event.target.value })}
        />
        {rules.subdivisions.length > 0 ? (
          <datalist id={listId}>
            {rules.subdivisions.map((row) => (
              <option key={row.key} value={row.key} label={subdivisionOptionLabel(row)} />
            ))}
          </datalist>
        ) : null}
        {note(reminders.region)}
      </Field>
      <Field label="邮编" path={`${path}.postalCode`} problems={problems}>
        <Input
          aria-label={`${label}邮编`}
          className="font-mono type-value"
          value={postalCode}
          readOnly={locked}
          onChange={(event) => onChange({ postalCode: event.target.value })}
        />
        {note(reminders.postal)}
      </Field>
    </div>
  );
}
