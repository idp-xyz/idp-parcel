import { LogoField } from './LegalEntityCompanyFields';
import { CompanyLogoMark } from './CompanyLogoMark';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { registrationLine } from './registrant';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { PanelCardEmpty } from './BusinessPartyPanelParts';
import { ChevronRight, Landmark, MapPin, Receipt, Truck } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { RegistrationAnswerNote } from '../../components/registration';
import { moduleInfoById } from '../../navigation';
import { useAnswer, type AnswerQuery } from '../../query/answers';
import { formatInstant } from '../catalogue-view';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { countryLabel } from '../refdata-names';
import {
  businessPartyProfileOutcomeLabels,
  listBusinessPartyProfileRevisions,
  listRegistrationNumberTypes,
  type BusinessPartyProfileRevisionListResponseBody,
  type BusinessPartyProfileRevisionRecord,
} from './api';
import { editSectionDomId, profileEditTabOf, type ProfileEditSectionId } from './business-party-edit-origin';
import {
  businessPartyProfileChanged,
  businessPartyProfileComparisonOf,
  businessPartyProfileContentOf,
  businessPartyProfileDraftBasedOn,
  businessPartyProfileLocalProblems,
  businessPartyProfileMissingFields,
  businessPartyProfileRevisionChangesOf,
  businessPartyProfileRevisionSummaryOf,
  profileChangesByGroup,
  businessPartyProfilePayloadOf,
  businessPartyProfileStateOf,
  businessPartyProfileUpdateBasisOf,
  effectiveBusinessPartyProfile,
  firstBusinessPartyProfileBasis,
  profileVersionsEmptyNoteOf,
  serviceCategoriesGroup,
  suggestedBusinessPartyProfileRevision,
  waitingBusinessPartyProfile,
  type BusinessPartyProfileDraft,
} from './business-party-profile';
import { FieldAnchor, LegalEntityProfileFields } from './LegalEntityProfileFields';
import { AddRowButton, RemoveIconButton } from './ProfileFormRow';
import {
  ProfileReadoutAddresses,
  TaxNumberValue,
  ProfileCardColumns,
  ProfileReadoutCard,
  ProfileReadoutField,
  ProfileReadoutGrid,
  ProfileReadoutPairs,
  ReadoutText,
  absentValueMark,
} from './LegalEntityProfileReadout';
import type { RegistrationNumberTypeNameOf } from './legal-entity-identity';
import { invoiceTitleRowsOf, languageTagLabel, problemsWithMissing } from './legal-entity-profile';
import { ChangePreview, ChangeRow, LiveChanges, changeLabelOf, scrollToField, useTypeNameOf } from './legal-entity-profile-form-parts';
import { CopyAside, RefText } from './detail-primitives';
import { FormGroup, WallTimeField, useRegistrationForm } from './party-registration-fields';
import { partyAnswersDomain } from './party-writes';
import { PartyServiceTag } from './party-role-visuals';
import {
  orderedServiceCategories,
  partyServiceCategoryCodes,
  partyServiceCategoryHints,
  partyServiceCategoryLabels,
  problemNote,
} from './presentation';
import { Field, Problems, fieldLabel, useLoaded } from './PublicationFormFields';

// 往来单位资料（ADR-0369）的几件：各张卡里的读出格（名录右栏与对象页共用，卡框在 BusinessPartyPanelSummary.tsx）、版本清单与
// 「更新资料」编辑态。资料的形状与法人资料相同，读出的小组件与字段组件都借法人资料那一套；这里只摆往来单位自己的：其他语言
// 名称并进地址卡，没有法定代表人。

const info = moduleInfoById['business-parties'];
const kind = 'business-party-profile';
// 编辑态里字段组件一段挂一次、各渲染一组：每一段是一张自己的卡。
const addressesGroup = ['addresses'] as const;
const invoicingGroup = ['invoicing'] as const;
const bankAccountsGroup = ['bankAccounts'] as const;
const contactsGroup = ['contacts'] as const;

/**
 * 一家往来单位的资料修订链。读写两处共用一个键：写口答到后参与方域整域作废（party-writes.ts），读出与编辑态下次都现问。
 */
export function useBusinessPartyProfiles(
  partyId: string,
  fresh = false,
  enabled = true,
): AnswerQuery<BusinessPartyProfileRevisionListResponseBody> {
  return useAnswer([partyAnswersDomain, 'business-party', partyId, 'profile-revisions'], () => listBusinessPartyProfileRevisions(partyId), {
    fresh,
    enabled,
  });
}

/** 资料修订链答复里此刻有效的那一笔；还在读、读不到或没有一笔生效都是 null。第二个值说的是有没有读到答复。 */
export function effectiveProfileOf(
  query: AnswerQuery<BusinessPartyProfileRevisionListResponseBody>,
  partyId: string,
): { record: BusinessPartyProfileRevisionRecord | null; body: BusinessPartyProfileRevisionListResponseBody | null } {
  const answer = query.answer;
  if (answer?.kind !== 'outcome' || answer.body.partyId !== partyId) return { record: null, body: null };
  return { record: effectiveBusinessPartyProfile(answer.body), body: answer.body };
}

/**
 * 我方公司的往来单位在资料位置上的那句话：它的资料登在公司主体上（ADR-0369 决定二）。概要的说明卡把它分成标题与正文。
 */
export const ourCompanyProfileNoteParts = {
  title: '这是我方公司的往来单位',
  line: '联系人、地址、税号与收款账户登在公司主体的资料上。',
};

/**
 * 资料空着时的那一块：说清空在哪、下一步去哪。有写授予的给「更新资料」——描边按钮：页头已有一枚实心的主动作，两枚实心会抢；
 * 查看者只看到话。登过停用的单位也只有话，而且那句话由调用方换过（business-party-profile.ts 的 profileClosedLine）。
 */
function ProfileEmptyState({ title, lines, onUpdate }: { title: string; lines: readonly string[]; onUpdate?: () => void }) {
  return (
    <PanelCardEmpty title={title} lines={lines}>
      {onUpdate ? (
        <Button size="sm" variant="outline" className="type-body" onClick={onUpdate}>
          更新资料
        </Button>
      ) : null}
    </PanelCardEmpty>
  );
}

/** 服务类型卡标题后的那句小字：读出与表单同一句，说清这一格登的是什么。 */
export const serviceCategoriesExtra = '我们向这家单位买什么';

/**
 * 读出里摆不摆「服务类型」卡：登了就摆；没登时只对供应方摆（它对别人担任客户以外的角色）——纯客户身上这张卡永远是空的，
 * 摆着只是噪声。要给一家还没有角色的单位登服务类型，进「更新资料」，表单里这张卡总在。
 */
export function showsServiceCategories(record: BusinessPartyProfileRevisionRecord, roles: readonly string[]): boolean {
  return (record.serviceCategories ?? []).length > 0 || roles.some((role) => role !== 'CUSTOMER');
}

/** 「服务类型」卡里的读出：一排标签；没登说一句。对象页的读出与工作台右栏共用。 */
export function BusinessPartyServiceCategories({ record }: { record: Pick<BusinessPartyProfileRevisionRecord, 'serviceCategories'> }) {
  const codes = orderedServiceCategories(record.serviceCategories ?? []);
  if (codes.length === 0) {
    return <p className="type-value leading-6 text-idpxyz-breadcrumb">还没有登记。登了之后，名录里可以按服务类型找到这家单位。</p>;
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {codes.map((code) => (
        <PartyServiceTag key={code} code={code} />
      ))}
    </div>
  );
}

/** 「名称与地址」卡里的格：其他语言名称与三个地址。对象页的读出与工作台右栏的概要各套各的卡框，格只在这里写一遍。 */
export function BusinessPartyNamesAndAddresses({ record }: { record: BusinessPartyProfileRevisionRecord }) {
  const names = record.names ?? [];
  const addresses = [
    ...(record.registeredAddress ? [{ key: 'registered', label: '注册地址', address: record.registeredAddress }] : []),
    ...(record.officeAddress ? [{ key: 'office', label: '办公地址', address: record.officeAddress }] : []),
    ...(record.correspondenceAddress ? [{ key: 'correspondence', label: '通信地址', address: record.correspondenceAddress }] : []),
  ];
  return (
    <>
      <ProfileReadoutGrid>
        <ProfileReadoutField
          label="常用名" value={record.commonName} />
        <ProfileReadoutField label="单位标志" value={record.logo && <CompanyLogoMark logo={record.logo} />} />
        <ProfileReadoutField
          label="其他语言名称"
          wide
          value={
            names.length ? (
              <ProfileReadoutPairs
                headNowrap
                rows={names.map((row) => ({
                  key: row.language,
                  head: languageTagLabel(row.language),
                  value: (
                    <CopyAside value={row.name} name="名称">
                      <ReadoutText text={row.name} />
                    </CopyAside>
                  ),
                }))}
              />
            ) : undefined
          }
        />
      </ProfileReadoutGrid>
      <div className="mt-3">
        {addresses.length ? (
          <ProfileReadoutAddresses items={addresses} />
        ) : (
          <ProfileReadoutGrid>
            <ProfileReadoutField label="地址" value={undefined} wide />
          </ProfileReadoutGrid>
        )}
      </div>
      {record.channels ? (
        <div className="mt-3">
          <ProfileReadoutGrid>
            {record.channels.phone ? <ProfileReadoutField label="公司电话" value={<RefText value={record.channels.phone} name="公司电话" />} /> : null}
            {record.channels.email ? <ProfileReadoutField label="公司邮箱" value={<RefText value={record.channels.email} name="公司邮箱" />} /> : null}
            {record.channels.website ? <ProfileReadoutField label="网址" wide value={<RefText value={record.channels.website} name="网址" />} /> : null}
          </ProfileReadoutGrid>
        </div>
      ) : null}
    </>
  );
}

/** 「税务与开票」卡里的格：开票抬头与监管登记号。用处同 BusinessPartyNamesAndAddresses。 */
export function BusinessPartyTaxAndInvoicing({
  record,
  registrationCountry,
}: {
  record: BusinessPartyProfileRevisionRecord;
  /** 往来单位登记的注册国家：监管登记号的类型名按它查，没有按注册地址国家。 */
  registrationCountry?: string;
}) {
  const typeCatalogue = useLoaded(listRegistrationNumberTypes);
  const typeNameOf = useTypeNameOf(typeCatalogue);
  const invoiceTitleRows = invoiceTitleRowsOf(record);
  const taxCountry = registrationCountry ?? record.registeredAddress?.country ?? '';
  return (
    <ProfileReadoutGrid>
      <ProfileReadoutField
        label="开票抬头"
        wide
        value={
          invoiceTitleRows.length ? (
            <ProfileReadoutPairs
              headNowrap
              rows={invoiceTitleRows.map((row, index) => ({
                key: `${row.language}-${index}`,
                head: row.language ? languageTagLabel(row.language) : absentValueMark,
                value: (
                  <CopyAside value={row.title} name="开票抬头">
                    <ReadoutText text={row.title} />
                  </CopyAside>
                ),
              }))}
            />
          ) : undefined
        }
      />
      <ProfileReadoutField
        label="监管登记号"
        title="税务 / 海关的监管登记号"
        wide
        value={
          record.taxRegistrationNumbers.length ? (
            <ProfileReadoutPairs
              mono
              rows={record.taxRegistrationNumbers.map((row, index) => {
                const typeName = typeNameOf(row.countryCode ?? taxCountry, row.typeCode, 'PROFILE') ?? row.typeCode;
                return {
                  key: `${row.countryCode ?? ''}-${row.typeCode}-${row.number}-${index}`,
                  head: row.countryCode ? `${countryLabel(row.countryCode)} · ${typeName}` : typeName,
                  headTitle: row.typeCode,
                  value: <TaxNumberValue number={row.number} typeName={typeName} validUntil={row.validUntil} />,
                };
              })}
            />
          ) : undefined
        }
      />
    </ProfileReadoutGrid>
  );
}

/**
 * 「资料版本」分区：全部已登记的版本，从新到旧；此刻有效的那一版标「当前」，未到生效时间的标「未生效」。每一行点开看这一版
 * 相对前一版改了什么（businessPartyProfileRevisionChangesOf），头一版点开是它登了的全部内容；缺省开着最新的一版——人来这一签
 * 多半是想知道最近一次改了什么。一次只开一版：两版同时开着，各自那张表说的「上一版」不是同一版，容易看串。
 */
export function BusinessPartyProfileVersions({
  partyId,
  query,
  takesRevisions,
  onUpdate,
  registrationCountry,
}: {
  partyId: string;
  query: AnswerQuery<BusinessPartyProfileRevisionListResponseBody>;
  /** 同 BusinessPartyProfileReadout 的那一格：不收新的一版资料时，空状态的去处换一句说明。 */
  takesRevisions: boolean;
  onUpdate?: () => void;
  /** 同 BusinessPartyTaxAndInvoicing 的那一格：监管登记号的类型名按它查。 */
  registrationCountry?: string;
}) {
  // undefined 即人还没点过，开着最新的一版；null 是人把它收起来了。
  const [opened, setOpened] = useState<number | null | undefined>(undefined);
  const [changedOnly, setChangedOnly] = useState(true);
  const catalogueTypeNameOf = useTypeNameOf(useLoaded(listRegistrationNumberTypes));
  const detailId = useId();
  // 每一版是谁登的按姓名说；姓名表读不到照旧示账号标识。
  const operatorNames = useOperatorNames();
  const state = businessPartyProfileStateOf(query.answer, partyId);
  if (state.kind === 'note') return <p className="type-value leading-6 text-idpxyz-breadcrumb">{state.text}</p>;
  const body = state.body;
  if (body.revisions.length === 0) return <ProfileEmptyState {...profileVersionsEmptyNoteOf(takesRevisions)} onUpdate={onUpdate} />;
  const typeNameOf: RegistrationNumberTypeNameOf = (country, ...rest) => catalogueTypeNameOf(registrationCountry ?? country, ...rest);
  const now = Date.now();
  const rows = [...body.revisions].sort((left, right) => right.revision - left.revision);
  const openRevision = opened === undefined ? rows[0].revision : opened;
  return (
    <ol className="flex flex-col divide-y divide-idpxyz-border rounded-md border border-idpxyz-border">
      {rows.map((row, index) => {
        const current = row.revision === body.effectiveRevision;
        const future = Date.parse(row.effectiveFrom) > now;
        const previous = rows[index + 1];
        const comparison = businessPartyProfileRevisionChangesOf(previous, row, typeNameOf);
        const open = openRevision === row.revision;
        const shown = previous && changedOnly ? comparison.fields.filter((field) => field.kind !== 'unchanged') : comparison.fields;
        return (
          <li key={row.revision} className="type-value">
            <button
              type="button"
              aria-expanded={open}
              aria-controls={`${detailId}-${row.revision}`}
              className="flex w-full flex-wrap items-baseline gap-x-4 gap-y-1 px-3 py-2 text-left hover:bg-idpxyz-hover focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-idpxyz-accent"
              onClick={() => setOpened(open ? null : row.revision)}
            >
              <ChevronRight className={`h-3.5 w-3.5 shrink-0 self-center text-idpxyz-breadcrumb transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
              <span className="font-medium text-idpxyz-textBright">第 {row.revision} 版</span>
              {current ? <span className="rounded bg-idpxyz-hover px-1.5 py-0.5 type-body text-idpxyz-text">当前</span> : null}
              {future ? <span className="rounded bg-idpxyz-hover px-1.5 py-0.5 type-body text-idpxyz-breadcrumb">未生效</span> : null}
              <span className="text-idpxyz-breadcrumb">{formatInstant(row.effectiveFrom, { precision: 'day' })} 起生效</span>
              <span className="type-body text-idpxyz-text">{businessPartyProfileRevisionSummaryOf(previous === undefined, comparison)}</span>
              <span className="font-mono type-body text-idpxyz-breadcrumb">来源单据 {row.basis}</span>
              <span className="ml-auto type-body text-idpxyz-breadcrumb" title={row.registeredBy}>
                {registrationLine(row.registeredBy, formatInstant(row.registeredAt, { precision: 'minute' }), operatorNames)}
              </span>
            </button>
            {open ? (
              <div id={`${detailId}-${row.revision}`} className="flex flex-col gap-2 border-t border-idpxyz-border bg-idpxyz-sidebar px-3 py-3">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 type-body text-idpxyz-breadcrumb">
                  <span>{previous ? `与第 ${previous.revision} 版相比` : '首次登记，下面是这一版登了的全部内容。'}</span>
                  {previous ? (
                    <label className="inline-flex items-center gap-1.5 text-idpxyz-text">
                      <input type="checkbox" checked={changedOnly} onChange={(event) => setChangedOnly(event.target.checked)} />
                      只看改动
                    </label>
                  ) : null}
                </div>
                {comparison.contactMatchingLimited ? (
                  <p role="note" className="type-body leading-5 text-idpxyz-breadcrumb">
                    资料里没有联系人的稳定标识：无法唯一对应的联系人按移除和新增列出，不推测为同一人。
                  </p>
                ) : null}
                {shown.length === 0 ? (
                  <p role="status" className="type-body leading-5 text-idpxyz-text">
                    {comparison.fields.length === 0
                      ? '这一版没有登任何内容。'
                      : '资料内容与上一版完全相同，这一版只换了来源单据或生效时间。去掉「只看改动」可以看全部内容。'}
                  </p>
                ) : (
                  <div className="overflow-x-auto rounded-md border border-idpxyz-border bg-idpxyz-bg">
                    <table className="w-full min-w-[32rem] text-left type-body">
                      <thead className="text-idpxyz-breadcrumb">
                        <tr>
                          <th className="w-[28%] px-3 py-2 font-medium">项目</th>
                          {previous ? <th className="w-[36%] px-3 py-2 font-medium">第 {previous.revision} 版</th> : null}
                          <th className="px-3 py-2 font-medium">{previous ? `第 ${row.revision} 版` : '内容'}</th>
                        </tr>
                      </thead>
                      {profileChangesByGroup(shown).map((entry) => (
                        <tbody key={entry.group}>
                          <tr className="border-t border-idpxyz-border bg-idpxyz-sidebar">
                            <th colSpan={previous ? 3 : 2} scope="rowgroup" className="px-3 py-1.5 text-left font-medium text-idpxyz-text">
                              {entry.group}
                            </th>
                          </tr>
                          {/* 头一版没有可比的上一版：只列内容，不摆一列空的「上一版」，也不在每一行前标「新增」。 */}
                          {entry.fields.map((field) =>
                            previous ? (
                              <ChangeRow key={field.id} field={field} />
                            ) : (
                              <tr key={field.id} className="border-t border-idpxyz-border align-top">
                                <td className="min-w-28 px-3 py-2 text-idpxyz-text">{changeLabelOf(field)}</td>
                                <td className="whitespace-pre-wrap px-3 py-2 text-idpxyz-text [overflow-wrap:anywhere]">{field.after}</td>
                              </tr>
                            ),
                          )}
                        </tbody>
                      ))}
                    </table>
                  </div>
                )}
              </div>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

/** 表单的一格住在对象页的哪一签：联系人那一组在联系人签，其余都在概要签。 */
export type BusinessPartyProfileFormTab = 'summary' | 'contacts';
const formTabOf = (path: string): BusinessPartyProfileFormTab => (path.startsWith('profiles[0].contacts') ? 'contacts' : 'summary');
// 「这次更新」的三格不在表单里、在保存前的核对框里：登记册答的问题落在它们身上时要把那个框重新打开。
const commitPaths = ['profiles[0].basis', 'profiles[0].effectiveFrom', 'profiles[0].revision'];

/**
 * 「更新资料」编辑态，与公司资料的编辑态同一副骨架（LegalEntityProfileSection.tsx 的 ProfileEditMode）：住在对象页里，概要签的
 * 卡换成可填的，联系人那一组落到联系人签，「保存 / 取消」钉在页脚，保存前的核对是一个对话框，右栏边改边列出本次修改。
 *
 * 先把修订链读回来（打开时现问，不拿缓存那份预填——缓存那份可能早于别人刚落的一版），基于此刻有效的一版预填，再挂表单。
 * 资料各项都可缺；登记一版就是整份内容，留空的项这一版就不带。
 */
export function BusinessPartyProfileEditMode({
  partyId,
  registrationCountry,
  footerSlot,
  contactsSlot,
  changesSlot = null,
  onShowTab,
  initialSection,
  onLanded,
  onUnsavedChange,
  onRequestLeave,
}: {
  partyId: string;
  registrationCountry?: string;
  /** 页脚动作条的槽位元素；null 即还没挂上，动作条暂摆在正文末尾。 */
  footerSlot: HTMLElement | null;
  /** 联系人签在编辑态让出来的槽位：表单的联系人那一组摆进去；null 即还没挂上，挂上之前那一组先不摆。 */
  contactsSlot: HTMLElement | null;
  /** 对象页右栏在编辑态让出来的槽位：表单把「本次修改」摆进去（LiveChanges）；不给就不摆。 */
  changesSlot?: HTMLElement | null;
  /** 要人看某一格时调（点保存还缺必填、登记册点了某一格的问题、进来时要落到某一段）：那一格可能在人没停着的那一签上。 */
  onShowTab: (tab: BusinessPartyProfileFormTab) => void;
  /** 进来时落到哪一段（名录右栏卡头的「编辑」）；不指定就在表单开头。 */
  initialSection: ProfileEditSectionId | null;
  onLanded: (sent: BusinessPartyProfileDraft | null) => void;
  onUnsavedChange: (unsaved: boolean) => void;
  /** 要离开编辑态：null 是取消，字符串是表单里的站内链接要去的地址；有没提交的输入由对象页先问一句。 */
  onRequestLeave: (href: string | null) => void;
}) {
  const query = useBusinessPartyProfiles(partyId, true);
  // 打开那一刻的版本定下来，表单开着就不换。同事中途登了新的一版时，保存会答版本号已经用过；版本号要是跟着重读往下顺延，就拿旧内容
  // 盖掉了对方那一版。
  const opened = useRef<BusinessPartyProfileRevisionListResponseBody | null>(null);
  opened.current ??= effectiveProfileOf(query, partyId).body;
  const body = opened.current;
  const renderFooter = (node: ReactNode) => (footerSlot ? createPortal(node, footerSlot) : node);
  if (body === null) {
    return (
      <>
        <p className="type-body text-idpxyz-breadcrumb">{query.answer === null ? '正在读取资料，表单会基于此刻有效的一版预填…' : '资料暂时读不到，稍后再试。'}</p>
        {renderFooter(
          <div className="flex justify-end">
            <Button variant="outline" onClick={() => onRequestLeave(null)}>
              取消
            </Button>
          </div>,
        )}
      </>
    );
  }
  // 没有生效版但已登过（都在未来生效）时，基于排着的那一版预填。两种情形都要说清：新的一版版本号更大，会取代排着的那一版。
  const waiting = waitingBusinessPartyProfile(body);
  return (
    <ProfileForm
      partyId={partyId}
      base={effectiveBusinessPartyProfile(body) ?? waiting}
      waiting={waiting}
      known={body.revisions}
      registrationCountry={registrationCountry}
      renderFooter={renderFooter}
      contactsSlot={contactsSlot}
      changesSlot={changesSlot}
      onShowTab={onShowTab}
      initialSection={initialSection}
      onLanded={onLanded}
      onUnsavedChange={onUnsavedChange}
      onRequestLeave={onRequestLeave}
    />
  );
}

/** 表单的一段：外面套一层带 id 的壳，从名录右栏卡头的「编辑」进来时按它滚到这一段。 */
function FormSection({ id, children }: { id: ProfileEditSectionId; children: ReactNode }) {
  return (
    <div id={editSectionDomId(id)} className="min-w-0 scroll-mt-4">
      {children}
    </div>
  );
}

/**
 * 登记新一版资料的表单。卡与读出同名同序、同样分左右两摞；「这次更新」的来源单据、生效时间与版本号不在表单里：点「保存」先到
 * 核对那一步——有基线时列出与它相比的新增 / 修改 / 移除，第一版没有可比的只说一句——那三格在这一步填，来源单据按改动自动写、
 * 生效时间预填打开表单的时刻，再点「确认保存」才发。
 */
function ProfileForm({
  partyId,
  base,
  waiting,
  known,
  registrationCountry,
  renderFooter,
  contactsSlot,
  changesSlot,
  onShowTab,
  initialSection,
  onLanded,
  onUnsavedChange,
  onRequestLeave,
}: {
  partyId: string;
  base: BusinessPartyProfileRevisionRecord | null;
  /** 排着还没生效的那一版（waitingBusinessPartyProfile）；没有生效版时预填用的就是它。 */
  waiting: BusinessPartyProfileRevisionRecord | null;
  known: BusinessPartyProfileRevisionRecord[];
  registrationCountry?: string;
  renderFooter: (node: ReactNode) => ReactNode;
  contactsSlot: HTMLElement | null;
  changesSlot: HTMLElement | null;
  onShowTab: (tab: BusinessPartyProfileFormTab) => void;
  initialSection: ProfileEditSectionId | null;
  onLanded: (sent: BusinessPartyProfileDraft | null) => void;
  onUnsavedChange: (unsaved: boolean) => void;
  onRequestLeave: (href: string | null) => void;
}) {
  // 未保存的基线就是打开时预填进去的那份：只有预填、人什么都没动，不算没提交。生效时间预填打开时的此刻，也算进基线。
  const openedAt = useMemo(() => wallTimeOf(new Date(), currentDisplayTimeZone()), []);
  const baseDraft = useMemo(() => ({ ...businessPartyProfileDraftBasedOn(partyId, base), effectiveFrom: openedAt }), [partyId, base, openedAt]);
  const form = useRegistrationForm<BusinessPartyProfileDraft>({
    kind,
    empty: () => baseDraft,
    suggestion: () => suggestedBusinessPartyProfileRevision(known),
    localProblems: businessPartyProfileLocalProblems,
    payloadOf: businessPartyProfilePayloadOf,
    landedOutcome: 'REGISTERED',
    onLanded,
  });
  const { draft, patch, locked, timeZone } = form;
  useEffect(() => {
    onUnsavedChange(form.unsaved);
  }, [onUnsavedChange, form.unsaved]);
  useEffect(() => () => onUnsavedChange(false), [onUnsavedChange]);

  // 内容没变就不登新版：只改来源单据或生效时间不算改动。第一版照旧可存。
  const changed = base === null || businessPartyProfileChanged(baseDraft, form.effectiveDraft, timeZone);
  // 与表单基于的那一版比：右栏的「本次修改」与保存前的核对表读同一份。比的是将要送上去的那一份；监管登记号的类型名按
  // 往来单位登记的注册国家查（读出也是这样查的），没有才按注册地址的国家。
  const catalogueTypeNameOf = useTypeNameOf(useLoaded(listRegistrationNumberTypes));
  const comparison = useMemo(() => {
    if (base === null) return null;
    const typeNameOf: RegistrationNumberTypeNameOf = (country, ...rest) => catalogueTypeNameOf(registrationCountry ?? country, ...rest);
    return businessPartyProfileComparisonOf(base, form.effectiveDraft, timeZone, typeNameOf);
  }, [base, form.effectiveDraft, timeZone, catalogueTypeNameOf, registrationCountry]);
  // 来源单据按这次改动自动写，人一改就按人的、可复位（做法同公司资料）。
  const [basisEdited, setBasisEdited] = useState(false);
  const autoBasis = comparison === null ? firstBusinessPartyProfileBasis : businessPartyProfileUpdateBasisOf(comparison);
  const sendingDraft = basisEdited ? form.effectiveDraft : { ...form.effectiveDraft, basis: autoBasis };

  // 必填未填分两摞：资料内容的在点「保存」时拦、带到那一格；「这次更新」那几格在核对框里点「确认保存」时拦。
  // 都只在点过之后才显在格下，之后随输入实时更新。
  const allMissing = businessPartyProfileMissingFields(sendingDraft);
  const missing = allMissing.filter((field) => !commitPaths.includes(field.path));
  const commitMissing = allMissing.filter((field) => commitPaths.includes(field.path));
  const [attempted, setAttempted] = useState(false);
  const [commitAttempted, setCommitAttempted] = useState(false);
  const problems = problemsWithMissing(form.problems, [...(attempted ? missing : []), ...(commitAttempted ? commitMissing : [])]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const [confirming, setConfirming] = useState(false);
  // 登记册答的问题落在「这次更新」那几格上（生效时间早于上一版、版本号对不上）：那几格只在核对框里，把它重新打开。
  const commitRefused = commitPaths.some((path) => (form.problems[path]?.length ?? 0) > 0);
  useEffect(() => {
    if (commitRefused) setConfirming(true);
  }, [commitRefused]);
  // 要人看的那一格可能在另一签上：先换签，晚一帧再滚——那一签要等这次重绘之后才显出来，藏着的格滚不到。
  const showField = (path: string) => {
    onShowTab(formTabOf(path));
    requestAnimationFrame(() => scrollToField(bodyRef.current, path));
  };
  // 登记册点了资料内容里某一格的问题：把人带到那一格所在的签。「这次更新」那几格的归核对框（commitRefused）。
  const refusedPath = Object.keys(form.problems).find((path) => (form.problems[path]?.length ?? 0) > 0 && !commitPaths.includes(path));
  useEffect(() => {
    if (refusedPath !== undefined) showField(refusedPath);
    // 只在被点的那一格换了的时候带一次：showField 每次渲染都是新函数。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refusedPath]);
  // 从名录右栏卡头的「编辑」进来的落到那一段，只做一次。联系人那一段要等联系人签的槽位挂上才有东西可滚。
  const landing = useRef(initialSection);
  const contactsReady = contactsSlot !== null;
  useEffect(() => {
    const section = landing.current;
    if (section === null) return;
    const tab = profileEditTabOf(section);
    if (tab === 'contacts' && !contactsReady) return;
    landing.current = null;
    onShowTab(tab);
    // 排在自己那一签最前面的两段不用滚：滚了反而把表单顶上交代「基于哪一版」的那一行顶出视野。
    if (section === 'names-addresses' || section === 'contacts') return;
    requestAnimationFrame(() => document.getElementById(editSectionDomId(section))?.scrollIntoView({ block: 'start' }));
    // 只认槽位挂上的那一下：onShowTab 每次渲染都可能是新函数。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contactsReady]);
  const save = () => {
    if (missing.length > 0) {
      setAttempted(true);
      showField(missing[0].path);
      return;
    }
    setConfirming(true);
  };
  const confirm = () => {
    if (commitMissing.length > 0) {
      setCommitAttempted(true);
      return;
    }
    setConfirming(false);
    void form.sendVia((sending, submitDraft) =>
      submitDraft(businessPartyProfilePayloadOf(basisEdited ? sending : { ...sending, basis: autoBasis }, timeZone), sending),
    );
  };

  const setName = (index: number, change: Partial<BusinessPartyProfileDraft['names'][number]>) =>
    patch({ names: draft.names.map((row, at) => (at === index ? { ...row, ...change } : row)) });
  const fields = { draft, patch, problems, locked, onLeave: onRequestLeave, registeredAddressOptional: true, taxNumberCountry: registrationCountry };

  return (
    <>
      <div ref={bodyRef} className="min-w-0">
        <div className="flex flex-col gap-3">
          <p className="type-body leading-6 text-idpxyz-breadcrumb">
            {waiting && base === waiting ? (
              <>
                还没有生效的资料：<span className="font-medium text-idpxyz-text">第 {waiting.revision} 版</span>定在{' '}
                {formatInstant(waiting.effectiveFrom, { precision: 'day' })} 起生效，表单基于它预填。保存后登记为版本号更大的新一版，从自己的生效时间起取代它。
              </>
            ) : base ? (
              <>
                基于 <span className="font-medium text-idpxyz-text">第 {base.revision} 版</span>（{formatInstant(base.effectiveFrom, { precision: 'day' })}{' '}
                起生效）修改，没动的内容原样带着
              </>
            ) : (
              '还没有登记过资料，从空白开始填'
            )}
          </p>
          {waiting && base !== waiting ? (
            <p role="note" className="type-body leading-6 text-[color:var(--ds-status-warning-fg)]">
              第 {waiting.revision} 版定在 {formatInstant(waiting.effectiveFrom, { precision: 'day' })} 起生效。这次保存的版本更新，会取代它；第 {waiting.revision} 版改过的内容还要用，就在这里一起改上。
            </p>
          ) : null}
          {/* 外层是读出的同名容器：卡按它的宽度排一栏或两栏（legal-entity-profile-readout.css），与读出同一个断点。 */}
          <div className="legal-entity-profile-readout">
            <ProfileCardColumns
              left={
                <FormSection id="names-addresses">
                  <ProfileReadoutCard icon={MapPin} title="名称与地址">
                    <div className="flex flex-col gap-5">
                      <FormGroup title="单位识别">
                        <Field label="常用名" path="profiles[0].commonName" problems={problems}>
                          <Input aria-label="常用名" value={draft.commonName} readOnly={locked}
                            onChange={e => patch({ commonName: e.target.value })} placeholder="简称或品牌名" />
                        </Field>
                        <LogoField {...fields} />
                      </FormGroup>
                      <FormGroup title="其他语言名称" description="对外单据与海外往来要用的写法，如英文名；身份上的名称不变。都可以不填。">
                        <div className="md:col-span-2 flex flex-col gap-2">
                          {draft.names.map((row, index) => (
                            <div key={index} className="grid grid-cols-[10rem_minmax(0,1fr)_auto] items-start gap-2">
                              <FieldAnchor path={`profiles[0].names[${index}]`}>
                                <Input
                                  aria-label={`其他语言名称 ${index + 1} 语言`}
                                  placeholder="语言，如 en"
                                  className="font-mono type-value"
                                  value={row.language}
                                  readOnly={locked}
                                  onChange={(event) => setName(index, { language: event.target.value })}
                                />
                              </FieldAnchor>
                              <Input
                                aria-label={`其他语言名称 ${index + 1} 名称`}
                                placeholder="该语言的名称"
                                className="type-value"
                                value={row.name}
                                readOnly={locked}
                                onChange={(event) => setName(index, { name: event.target.value })}
                              />
                              <RemoveIconButton
                                aria-label={`移除其他语言名称 ${index + 1}`}
                                disabled={locked}
                                onClick={() => patch({ names: draft.names.filter((_, at) => at !== index) })}
                              />
                              <div className="col-span-3">
                                <Problems lines={problems[`profiles[0].names[${index}]`]} />
                              </div>
                            </div>
                          ))}
                          <div>
                            <AddRowButton disabled={locked} onClick={() => patch({ names: [...draft.names, { language: '', name: '' }] })}>
                              添加一个名称
                            </AddRowButton>
                          </div>
                        </div>
                      </FormGroup>
                      <LegalEntityProfileFields {...fields} groups={addressesGroup} />
                    </div>
                  </ProfileReadoutCard>
                </FormSection>
              }
              right={
                <>
                  <FormSection id="service-categories">
                    <ProfileReadoutCard icon={Truck} title={serviceCategoriesGroup} extra={serviceCategoriesExtra}>
                      <FieldAnchor path="profiles[0].serviceCategories">
                        <fieldset className="min-w-0">
                          <legend className="mb-2 type-body leading-5 text-idpxyz-breadcrumb">
                            勾它单独卖给我们的服务，可多选；不是供应商就不用勾。一家负责到底的只勾「全程服务」，各段实际由谁承运在运单上另记。
                          </legend>
                          <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
                            {partyServiceCategoryCodes.map((code) => (
                              <label key={code} className="flex min-w-0 items-start gap-2 type-value leading-5 text-idpxyz-text">
                                <input
                                  type="checkbox"
                                  className="mt-1 shrink-0"
                                  checked={draft.serviceCategories.includes(code)}
                                  disabled={locked}
                                  onChange={(event) =>
                                    patch({
                                      serviceCategories: event.target.checked
                                        ? orderedServiceCategories([...draft.serviceCategories, code])
                                        : draft.serviceCategories.filter((value) => value !== code),
                                    })
                                  }
                                />
                                <span className="min-w-0">
                                  {partyServiceCategoryLabels[code]}
                                  <span className="block type-body leading-4 text-idpxyz-breadcrumb">{partyServiceCategoryHints[code]}</span>
                                </span>
                              </label>
                            ))}
                          </div>
                          <Problems lines={problems['profiles[0].serviceCategories']} />
                        </fieldset>
                      </FieldAnchor>
                    </ProfileReadoutCard>
                  </FormSection>
                  <FormSection id="invoicing">
                    <ProfileReadoutCard icon={Receipt} title="税务与开票">
                      <div className="flex flex-col gap-5">
                        <LegalEntityProfileFields {...fields} groups={invoicingGroup} hideTitleOf={invoicingGroup} />
                      </div>
                    </ProfileReadoutCard>
                  </FormSection>
                  <FormSection id="bank-accounts">
                    <ProfileReadoutCard icon={Landmark} title="收款账户">
                      <div className="flex flex-col gap-5">
                        <LegalEntityProfileFields {...fields} groups={bankAccountsGroup} hideTitleOf={bankAccountsGroup} />
                      </div>
                    </ProfileReadoutCard>
                  </FormSection>
                </>
              }
            />
          </div>
          <p className={fieldLabel}>对方的税号与收款账户在这里登记、供对账与付款指令使用；开票与付款仍由财务系统执行。</p>
        </div>
      </div>
      {contactsSlot
        ? createPortal(
            <FormSection id="contacts">
              <div className="flex flex-col gap-5">
                <LegalEntityProfileFields {...fields} groups={contactsGroup} hideTitleOf={contactsGroup} />
              </div>
            </FormSection>,
            contactsSlot,
          )
        : null}
      {/* 核对是一个框、不占哪一签：表单分住在概要与联系人两签，核对的是两签合起来的这一版。 */}
      <Dialog open={confirming} onOpenChange={(open) => (locked ? undefined : setConfirming(open))}>
        <DialogContent
          className="flex max-h-[90vh] max-w-3xl flex-col overflow-hidden"
          // 焦点落在「确认保存」上：默认会落进第一格（来源单据）并把自动写好的那句全选，像是在催人改它。
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            confirmButtonRef.current?.focus();
          }}
        >
          <DialogHeader>
            <div>
              <DialogTitle>保存前核对</DialogTitle>
              <DialogDescription className="mt-1">确认后登记为新的一版，历次版本都保留。</DialogDescription>
            </div>
          </DialogHeader>
          <DialogBody className="min-h-0 flex-1 overflow-y-auto">
            <div className="flex flex-col gap-5">
              {comparison !== null && base !== null ? (
                <ChangePreview
                  comparison={comparison}
                  current={businessPartyProfileContentOf(base)}
                  nextRevision={form.effectiveDraft.revision}
                  effectiveFrom={draft.effectiveFrom}
                  timeZone={timeZone}
                  baselineQualifier={base === waiting ? '尚未生效的' : undefined}
                />
              ) : (
                <div>
                  <h3 className="type-section font-semibold text-idpxyz-textBright">登记第一版资料</h3>
                  <p className="mt-1 type-body leading-5 text-idpxyz-breadcrumb">
                    这家单位还没有登记过资料，没有上一版可比；确认后登记为第 {form.effectiveDraft.revision.trim() || '?'} 版。
                  </p>
                </div>
              )}
              <FormGroup title="这次更新" description="每次保存都留一版。来源单据按这次改动自动写好，也可以改成合同、营业执照或对方来函的编号；生效时间默认是打开表单的时刻，可以改到未来。">
                <FieldAnchor path="profiles[0].basis">
                  <Field label="来源单据 *" path="profiles[0].basis" problems={problems}>
                    <div className="flex items-center gap-2">
                      <Input
                        value={basisEdited ? draft.basis : autoBasis}
                        readOnly={locked}
                        className="font-mono type-value"
                        aria-label="来源单据"
                        placeholder="合同、营业执照或对方来函编号"
                        onChange={(event) => {
                          setBasisEdited(true);
                          patch({ basis: event.target.value });
                        }}
                      />
                      {basisEdited ? (
                        <Button
                          variant="outline"
                          size="sm"
                          className="shrink-0 type-body text-idpxyz-breadcrumb"
                          disabled={locked}
                          onClick={() => {
                            setBasisEdited(false);
                            patch({ basis: '' });
                          }}
                        >
                          用自动写的
                        </Button>
                      ) : null}
                    </div>
                  </Field>
                </FieldAnchor>
                <FieldAnchor path="profiles[0].effectiveFrom">
                  <WallTimeField
                    label="生效时间 *"
                    path="profiles[0].effectiveFrom"
                    problems={problems}
                    value={draft.effectiveFrom}
                    locked={locked}
                    timeZone={timeZone}
                    onChange={(effectiveFrom) => patch({ effectiveFrom })}
                  />
                </FieldAnchor>
              </FormGroup>
            </div>
          </DialogBody>
          <DialogFooter>
            {commitAttempted && commitMissing.length > 0 ? (
              <p role="alert" className="mr-auto type-body text-idpxyz-danger">
                还差：{commitMissing.map((field) => field.label).join('、')}
              </p>
            ) : null}
            <Button variant="outline" disabled={locked} onClick={() => setConfirming(false)}>
              返回修改
            </Button>
            <Button ref={confirmButtonRef} variant="default" className={primaryActionClass} disabled={locked} onClick={confirm}>
              确认保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {changesSlot ? createPortal(<LiveChanges comparison={comparison} missing={missing} />, changesSlot) : null}
      {renderFooter(
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 type-body">
            {/* 还差哪几格必填一直说着：点过保存之前是平常的字，点过之后才标红——没动手就一片红是在催人。 */}
            {changed && missing.length > 0 ? (
              <p role={attempted ? 'alert' : undefined} className={attempted ? 'text-idpxyz-danger' : 'text-idpxyz-breadcrumb'}>
                还差 {missing.length} 项必填：{missing.map((field) => field.label).join('、')}
              </p>
            ) : null}
            <RegistrationAnswerNote state={form.state} owner={info.owner} outcomeLabels={businessPartyProfileOutcomeLabels} problemNote={problemNote} />
            {!changed && form.state.kind === 'idle' ? <p className="text-idpxyz-breadcrumb">资料没有改动，不用保存。</p> : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="outline" disabled={locked} onClick={() => onRequestLeave(null)}>
              取消
            </Button>
            <Button variant="default" className={primaryActionClass} onClick={save} disabled={locked || !form.canSend || !changed}>
              {locked ? '保存中…' : '保存'}
            </Button>
          </div>
        </div>,
      )}
    </>
  );
}
