import type { WorkspaceTabId } from '../../templates';
import { StatusPill } from '../../components/StatusPill';
import type { LegalEntityContactRecord } from './api';
import { AsideBlock, AsideContacts } from './LegalEntityAside';
import type { OverviewSectionState, PartyRelationshipView } from './party-overview';
import { PartyRoleTag } from './party-role-visuals';

/** 右栏最多列几段合作关系：这里只为「它和我们是什么关系」扫一眼，全部的在「关联」签。 */
const asideRelationshipLimit = 4;

/**
 * 往来单位对象页的右栏，只在宽屏上有（DetailPageTemplate 的 aside），与公司主体对象页的右栏同一种东西（LegalEntityAside）：把要
 * 切签才看得到的两样提到首屏——找谁、它和我们有哪些合作关系。两样在各自的签里都另有全文，窄屏上右栏不显也不缺东西。
 */
export function BusinessPartyAside({
  ours,
  contacts,
  relationships,
  activeTab,
  onShowTab,
}: {
  /** 我方公司的往来单位：联系人登在公司主体的资料上，这里不摆那一块。 */
  ours: boolean;
  /** 此刻有效那一版资料里的联系人；还没读到给 undefined。 */
  contacts: readonly LegalEntityContactRecord[] | undefined;
  relationships: OverviewSectionState<PartyRelationshipView>;
  /** 人此刻停在哪一签：已经在「关联」上时不再摆去那里的链接。 */
  activeTab: WorkspaceTabId;
  onShowTab: (tab: WorkspaceTabId) => void;
}) {
  const quiet = 'text-idpxyz-breadcrumb';
  const link = 'text-idpxyz-accent underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-idpxyz-accent';
  return (
    <>
      {ours ? null : (
        <AsideBlock title="联系人">
          <AsideContacts contacts={contacts} />
        </AsideBlock>
      )}
      <AsideBlock title="合作关系">
        {relationships.kind === 'loading' ? (
          <p className={quiet}>—</p>
        ) : relationships.kind !== 'answered' ? (
          <p className={quiet}>
            暂时读不到，
            <button type="button" className={link} onClick={() => onShowTab('related')}>
              到「关联」签看
            </button>
          </p>
        ) : relationships.rows.length === 0 ? (
          <p className={quiet}>还没有合作关系</p>
        ) : (
          <ul className="space-y-2">
            {relationships.rows.slice(0, asideRelationshipLimit).map((view) => {
              const other = view.otherPartyNameKnown && view.otherPartyName ? view.otherPartyName : null;
              const name = other ? (
                <span className="font-medium text-idpxyz-textBright">{other}</span>
              ) : (
                <span className="font-mono text-idpxyz-text">{view.otherPartyId}</span>
              );
              return (
                <li key={view.relationshipId} className="min-w-0">
                  {/* 一句话顺着排，与名录右栏的合作关系行同一种说法：谁对谁担任什么角色。 */}
                  <p className={`break-words ${quiet}`}>{view.side === 'HOLDER' ? <>对 {name} 担任</> : <>{name} 对它担任</>}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-1.5">
                    <PartyRoleTag role={view.role} />
                    <StatusPill code={view.status} />
                  </p>
                </li>
              );
            })}
            {activeTab === 'related' ? null : (
              <li>
                <button type="button" className={link} onClick={() => onShowTab('related')}>
                  {relationships.rows.length > asideRelationshipLimit ? `全部 ${relationships.rows.length} 段，见「关联」签` : '在「关联」签里看详情'}
                </button>
              </li>
            )}
          </ul>
        )}
      </AsideBlock>
    </>
  );
}
