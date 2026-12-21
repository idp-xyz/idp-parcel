import { FieldLabel } from '../../components/FieldHelp';
import { companyHelp } from './legal-entity-help';
import { useMemo, type ReactNode } from 'react';
import {
  listRegistrationNumberTypes,
  type GroupLegalEntityRecord,
  type LegalEntityContactRecord,
  type LegalEntityProfileResolutionResponseBody,
} from './api';
import { RefText } from './detail-primitives';
import { contactCardOf } from './legal-entity-contact-cards';
import { registrationNumberTypeNamesOf } from './legal-entity-identity';
import { currentProfileNotesOf } from './LegalEntityProfileContent';
import { referenceLineText, referenceRegisterHash, type ReferenceRowKind } from './legal-entity-references';
import type { LegalEntityReferences } from './LegalEntityReferencesSection';
import type { OverviewSectionState } from './party-overview';
import { policyKindLabels } from './presentation';
import { useLoaded } from './PublicationFormFields';

/** 右栏最多列几位联系人：这里只为「找谁」扫一眼，全部的人在「联系人」分区。 */
const asideContactLimit = 4;

/**
 * 公司主体对象页的右栏，只在宽屏上有（DetailPageTemplate 的 aside）：把要往下翻才看得到的三样提到首屏——哪些资料
 * 该补或快到期、找谁、这家公司用在哪几册上。三样在正文里都另有全文，窄屏上右栏不显也不缺东西；其中资料提示在宽屏上
 * 只留右栏这一份（LegalEntityProfileContent 的 notesInAside）。
 */
export function LegalEntityAside({
  row,
  profile,
  references,
}: {
  row: GroupLegalEntityRecord;
  /** 这家公司的当前资料；还没读到或读不到时不给，提示与联系人两块显占位。 */
  profile?: LegalEntityProfileResolutionResponseBody;
  references: LegalEntityReferences;
}) {
  const typeCatalogue = useLoaded(listRegistrationNumberTypes);
  const typeNameOf = useMemo(
    () => registrationNumberTypeNamesOf(typeCatalogue?.kind === 'outcome' ? typeCatalogue.body.registrationNumberTypes : []),
    [typeCatalogue],
  );
  const content = profile?.effectiveRevision;
  const notes = content ? currentProfileNotesOf(content, typeNameOf) : [];
  const { states } = references;
  const registers: { kind: ReferenceRowKind; text: string }[] = [
    { kind: 'supplier-agreement', text: lineOf('供应商协议', states.agreements, true) },
    { kind: 'settlement-policy', text: lineOf(policyKindLabels.SETTLEMENT_POLICY, states.settlement, false) },
    { kind: 'credit-policy', text: lineOf(policyKindLabels.CREDIT_POLICY, states.credit, false) },
    { kind: 'rule-package', text: lineOf(policyKindLabels.ACCEPTANCE_RULE_PACKAGE, states.rulePackages, false) },
  ];
  const quiet = 'text-idpxyz-breadcrumb';
  return (
    <>
      <AsideBlock title="资料完整性" help="列出缺失的资料和证照有效期提醒。开票状态请查看页首的「资料状态」。">
        {profile === undefined ? (
          <p className={quiet}>—</p>
        ) : content === undefined ? (
          <p className={quiet}>暂无生效资料</p>
        ) : notes.length ? (
          <ul className="list-disc space-y-1 pl-4">
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : (
          <p className={quiet}>暂无待补项</p>
        )}
      </AsideBlock>
      <AsideBlock title="联系人">
        <AsideContacts contacts={profile === undefined ? undefined : (content?.contacts ?? [])} />
      </AsideBlock>
      <AsideBlock title="关联业务" help={companyHelp.linked}>
        <ul className="space-y-1">
          {registers.map((register) => (
            <li key={register.kind}>
              <a className="text-idpxyz-text hover:text-idpxyz-accent hover:underline" href={referenceRegisterHash(register.kind, row.legalEntityId)}>
                {register.text}
              </a>
            </li>
          ))}
        </ul>
      </AsideBlock>
    </>
  );
}

/** 一册一行的字。行型各册不同，有没有状态也不同；与「关联」分区的段首取同一句（referenceLineText）。 */
function lineOf<Row>(title: string, state: OverviewSectionState<Row & { status?: string }>, withInUse: boolean): string {
  return referenceLineText(title, state, withInUse);
}

/** 右栏「联系人」一块的内容，公司主体与往来单位两张对象页共用：只列头几位、各带主要分工与电话邮箱。还没读到给 undefined。 */
export function AsideContacts({ contacts }: { contacts: readonly LegalEntityContactRecord[] | undefined }) {
  const quiet = 'text-idpxyz-breadcrumb';
  if (contacts === undefined) return <p className={quiet}>—</p>;
  if (contacts.length === 0) return <p className={quiet}>暂无联系人</p>;
  return (
    <ul className="space-y-2">
      {contacts.slice(0, asideContactLimit).map((contact, index) => {
        const card = contactCardOf(contact);
        const primary = card.purposes.filter((purpose) => purpose.primary).map((purpose) => purpose.label);
        return (
          <li key={index} className="min-w-0">
            <p className="break-words font-medium text-idpxyz-textBright">
              {card.name}
              {primary.length ? <span className={`ml-1.5 font-normal ${quiet}`}>{primary.join('、')}主要</span> : null}
            </p>
            {card.phone ? <p className="break-all"><RefText value={card.phone} name="联系人电话" /></p> : null}
            {card.email ? <p className="break-all"><RefText value={card.email} name="联系人邮箱" /></p> : null}
          </li>
        );
      })}
      {contacts.length > asideContactLimit ? <li className={quiet}>另有 {contacts.length - asideContactLimit} 位，见「联系人」签。</li> : null}
    </ul>
  );
}

/** 右栏里的一块：小标题加内容，白底细边，与正文分区同一层面。 */
export function AsideBlock({ title, help, children }: { title: string; help?: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-idpxyz-border bg-idpxyz-bg p-3">
      <h3 className="type-body font-semibold text-idpxyz-textBright"><FieldLabel label={title} help={help} /></h3>
      <div className="mt-2 type-body leading-5 text-idpxyz-text">{children}</div>
    </section>
  );
}
