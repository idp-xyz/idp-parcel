import { cooperationCategory, cooperationCategories } from './cooperation';
import { readAuthorizedDeliveryScope } from './authorized-delivery-scope';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { registrantLabel } from './registrant';
import { X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import type { PartyRelationshipRecord } from './api';
import { labelOf, partyRoleLabels, updateOrdinalLabel } from './presentation';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { PartyRelationshipBanners, PartyRelationshipMoreMenu, RelationshipPill } from './BusinessPartyHeaderParts';
import { PartyRelationshipEndActions } from './PartyRelationshipEndActions';
import { DetailRow, Fact, Instant, Until, UnknownPartyName } from './detail-primitives';
import { PartyRoleTag, PartyTile, partyRoleTileKind } from './party-role-visuals';
import { useMayWriteRegistry } from '../use-operator-grants';
import { primaryActionClass } from '../../components/primary-action';
import { pastEnd } from './party-network';
import { candidateRelationshipStatus, partyRelationshipAmendable } from './party-relationship-form';

/**
 * 工作台右栏：一段合作（含代送授权与历史外部关系，票 business-parties-uiux/01；外框自票 business-party-redesign/04）：头区第一排是图标块 ·
 * 一句人话的标题（持有方 + 角色标签 + 状态徽章，下一行「是 乙 的客户」）· 「更多」菜单 + 关闭；下面一行事实，再下面是横幅与
 * 修改、结束两个动作；正文是各格与技术详情。没有生命周期条：关系状态是登记进来的事实（候选、生效、到期、撤销、替代），不是按
 * 时点导出的一条线，画成主线会把三种终局读成先后。
 *
 * 头区与往来单位右栏、「我方公司」右栏同一种排法（BusinessPartyDetailPanel.tsx）：三种右栏一眼看得出是同一页的东西。
 * 图标块按这段关系的角色取——一段关系说的就是「谁担任什么」，而持有方自己是什么类型要别的册才推得出，那几本册没读全时会推错。
 * 换的只是外框，栏里有哪几项与原来一样。
 *
 * 一个事实只出现一处（票 group-legal-entities-uiux/06）：更新次数、有效区间两端与登记时间归那一行事实，角色与状态归徽章，终止
 * 时点归横幅；标题用一句人话说这段关系（「甲 是 乙 的客户」），正文是登记时填的合作范围、来源单据与关系编号，两方的编码、后继与
 * 租户收进底部的「技术详情」。那一行
 * 事实里的时刻显到分，零点到期的写到前一天「（含）」；到秒带时区的完整时刻在悬停里：结束的边界要查得到，但不必每一眼都读秒。
 *
 * 结束动作（PartyRelationshipEndActions）在栏内、按写授予收起（ADR-0315）；答 `ENDED` 时页面重取关系册——重取保留旧答案
 * （register-list.ts），栏不关，这一行就地换成终止后的那一笔。
 */
export function PartyRelationshipDetailPanel({
  row,
  onClose,
  onEnded,
  onApprove,
  onAmend,
}: {
  row: PartyRelationshipRecord;
  onClose: () => void;
  onEnded: () => void;
  /** 待确认的一段点「确认」：页面把这一笔带进登记表单。有一方停用了的不给，那时改说一句为什么不用确认。 */
  onApprove?: (row: PartyRelationshipRecord) => void;
  /** 生效中的一段点「修改」：页面把这一笔带进登记表单，只放开结束时间、合作范围与来源单据。不给就不摆。 */
  onAmend?: (row: PartyRelationshipRecord) => void;
}) {
  // 没有登记册配置写授予的操作者不摆登记与发布入口（ADR-0315）；摆不摆只是呈现，写口照旧在服务端判授予。
  const mayWrite = useMayWriteRegistry();
  // 最近这一笔是谁登的按姓名说；姓名表读不到照旧示账号标识。
  const operatorNames = useOperatorNames();
  const category = cooperationCategory(row);
  const delivery = category === 'DELIVERY' ? readAuthorizedDeliveryScope(row.scope) : null;
  return (
    <div className="flex h-full w-full flex-col bg-idpxyz-bg" aria-label={`${category === 'DELIVERY' ? '代送授权' : category === 'LEGACY' ? '历史外部关系' : '合作'} ${row.relationshipId}`}>
      <div className="space-y-3 border-b border-idpxyz-border px-6 pb-3.5 pt-4">
        {/* 名称那一块要 280 才排得开；这一排放不下它与动作时动作整组折到下一行、靠右，不去挤名称。 */}
        <div className="flex flex-wrap items-start gap-x-3.5 gap-y-2.5">
          <PartyTile large kind={partyRoleTileKind(row.role)} />
          <div className="min-w-0 flex-[1_1_280px]">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h2
                className="line-clamp-2 min-w-0 break-words type-display font-semibold leading-7 text-idpxyz-textBright"
                title={row.holderNameKnown ? row.holderName : undefined}
              >
                {row.holderNameKnown ? row.holderName : <UnknownPartyName />}
              </h2>
              <PartyRoleTag role={row.role} />
              <RelationshipPill row={row} />
            </div>
            {/* 方向由「持有方对相对方持有该角色」表达（CONTEXT）；给人读就是一句「甲是乙的客户」，不另起方向格。 */}
            <p className="mt-0.5 type-value text-idpxyz-text">
              是 {row.counterpartyNameKnown ? row.counterpartyName : <UnknownPartyName />} 的{labelOf(partyRoleLabels, row.role)}
            </p>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <PartyRelationshipMoreMenu row={row} />
            <Button
              className="text-idpxyz-breadcrumb"
              variant="ghost"
              size="icon"
              onClick={onClose}
              aria-label="关闭详情"
              title="关闭（Esc）"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </div>

        {/* 一行事实，放不下才折行。无终点说「长期有效」：有效期间未声明终点即持续有效（CONTEXT 口径），不是「未知」。 */}
        <dl className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1">
          <Fact inline label="变更">
            {updateOrdinalLabel(row.revision)}
          </Fact>
          <Fact inline label="开始">
            <Instant value={row.effectiveStartsAt} precision="minute" />
          </Fact>
          <Fact inline label="结束">
            <Until value={row.effectiveEndsAt} />
          </Fact>
          <Fact inline label="登记时间">
            <Instant value={row.registeredAt} precision="minute" />
          </Fact>
          <Fact inline label="登记人">
            <span title={row.registeredBy}>{registrantLabel(row.registeredBy, operatorNames)}</span>
          </Fact>
        </dl>

        <PartyRelationshipBanners row={row} />
        {pastEnd(row, Date.now()) ? (
          <p className="type-body leading-5 text-idpxyz-text">约定的结束时间已经过了，还没登记到期。{category === 'LEGACY' ? '' : '还要继续，就改结束时间续期。'}</p>
        ) : null}
        {category === 'LEGACY' && <p className="type-body text-idpxyz-breadcrumb">历史外部关系仅供查询和结束，不计入我方合作统计。</p>}

        {/* 待确认的关系还不生效，下一步只有批准这一件：给一枚主动作，把册上这一笔带进登记表单，只差批准单据与批准时间。 */}
        {mayWrite && category !== 'LEGACY' && onApprove && row.status === candidateRelationshipStatus ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <Button variant="default" size="sm" className={`${primaryActionClass} type-body`} onClick={() => onApprove(row)}>
              {delivery ? '确认代送授权' : '确认合作关系'}
            </Button>
            <span className="type-body leading-5 text-idpxyz-breadcrumb">请核对资料并填写批准依据和时间。</span>
          </div>
        ) : null}
        {category !== 'LEGACY' && !onApprove && row.status === candidateRelationshipStatus ? <p className="type-body leading-5 text-idpxyz-text">有一方已经停用，这一段不用再确认。</p> : null}

        {/* 生效中的关系能改的是结束时间、合作范围的备注与来源单据；换单位、换角色是结束这一段另登一段，所以「修改」与「结束」并排。 */}
        {mayWrite && row.status === 'EFFECTIVE' ? (
          <PartyRelationshipEndActions key={row.relationshipId} row={row} onEnded={onEnded}>
            {onAmend && partyRelationshipAmendable(row) ? (
              <Button variant="outline" size="sm" className="type-body" onClick={() => onAmend(row)}>
                {delivery ? '修改授权…' : '修改合作…'}
              </Button>
            ) : null}
          </PartyRelationshipEndActions>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        <dl>
          {/* 谁对谁担任什么已经在标题那一句里，正文不再重说一遍；这里摆登这段关系时人填的另外三格。 */}
          {row.approvalReference && <DetailRow label="批准依据">{row.approvalReference}</DetailRow>}
          {row.approvedAt && (
            <DetailRow label="批准时间">
              <Instant value={row.approvedAt} precision="minute" />
            </DetailRow>
          )}
          <DetailRow label="关系类别">{cooperationCategories[category]}</DetailRow>
          {delivery ? (
            <>
              <DetailRow label="客户账户">{delivery.customerAccount}</DetailRow>
              <DetailRow label="送达网点">{delivery.node || '全部网点'}</DetailRow>
            </>
          ) : (
            <DetailRow label="合作范围">{row.scope}</DetailRow>
          )}
          <DetailRow label="来源单据">{row.basis}</DetailRow>
          <DetailRow label="关系编号" mono>
            {row.relationshipId}
          </DetailRow>
          {row.endBasis ? (
            <DetailRow label="终止的来源单据" mono>
              {row.endBasis}
            </DetailRow>
          ) : null}
        </dl>
        <TechnicalDetails
          className="mt-4"
          rows={[
            { label: '担任角色一方的编码', value: row.holderId },
            { label: '对方的编码', value: row.counterpartyId },
            { label: '后继关系', value: row.successorId ?? '' },
            { label: '租户', value: row.tenantId },
          ]}
        />
      </div>
    </div>
  );
}
