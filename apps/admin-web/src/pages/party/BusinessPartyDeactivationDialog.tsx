import { deliveryRecordsHash } from './business-parties-address';
import { AlertTriangle, X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@idpxyz/ui-primitives';
import { statusToneBanner, statusToneText } from '../../components/status-tone';
import { useAnswer } from '../../query/answers';
import { ADDRESS_KEYWORD_PARAM, hashWithQueryValue } from '../../templates/address-query';
import type { ApiResult } from '../catalogue-api';
import { listCustomerAccounts, type BusinessPartyListResponseBody, type BusinessPartyRecord } from './api';
import { deactivationLiveRelationshipsNote } from './business-party-panel-first-screen';
import { panelLinkClass } from './BusinessPartyPanelParts';
import { focusDeactivationBasis, IdentityDeactivationForm } from './IdentityDeactivationForm';
import {
  deactivationLeftoversOf,
  leftoverCountText,
  liveCustomerAccountConditionsOf,
  nothingLeftBehind,
  type DeactivationLeftoverGroup,
} from './party-deactivation-leftovers';
import { partyContractsViewHash } from './party-contracts-address';
import { partyAnswersDomain } from './party-writes';
import { usePartyRelationships } from './use-party-relationships';

/**
 * 往来单位页的停用对话框（票 business-party-edit-mode/01，照 LegalEntityDeactivationDialog）：停用留在这家单位自己的页上，
 * 不再把人送去列表页登记视图的停用表单。表单还是 IdentityDeactivationForm 那一份（写口不变，仍是一个命令带种类），只是把种类
 * 与对象锁死——开在谁的页上就停谁，停错一个收不回。标题带单位名，让人在按下之前再认一眼。参与方册的答案由页面传进来：
 * 这一册的候选与版本号建议都从它取，表单不另读。
 *
 * 内容随对话框关闭卸载（Radix 默认），下次打开草稿从头起：停用不是会反复填的表单，留着上一次填了一半的时间只会误导。
 */
export function BusinessPartyDeactivationDialog({
  row,
  parties,
  liveRelationships = null,
  open,
  onOpenChange,
  onDeactivated,
}: {
  row: BusinessPartyRecord;
  /** 页面持有的参与方列表答案；首取回来之前为 null。 */
  parties: ApiResult<BusinessPartyListResponseBody> | null;
  /** 它名下在用的合作关系有几段（business-parties-workbench.ts 的 partyLiveRelationshipsOf）；不知道就是 null，说明里不提。 */
  liveRelationships?: number | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 登记册答 `DEACTIVATED` 后回调；对话框已先关掉，页面借它重取列表让「已停用」立刻可见。 */
  onDeactivated: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" className="max-h-[85vh] overflow-y-auto" onOpenAutoFocus={focusDeactivationBasis}>
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>停用往来单位 {row.partyName}</DialogTitle>
            <DialogDescription className="mt-1">
              从停用时间起，不再与它建立新的合作关系、合同与账户；已有记录保留，停用后不能撤回。
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={() => onOpenChange(false)}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody>
          <DeactivationLeftoversNote partyId={row.partyId} liveRelationships={liveRelationships} onLeave={() => onOpenChange(false)} />
          <IdentityDeactivationForm
            key={row.partyId}
            parties={parties}
            locked={{ kind: 'BUSINESS_PARTY', id: row.partyId }}
            subjectLabel="往来单位"
            onDeactivated={() => {
              onOpenChange(false);
              onDeactivated();
            }}
          />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function shownText(group: DeactivationLeftoverGroup): string {
  const rest = group.count - group.shown.length;
  return group.shown.join('、') + (rest > 0 || group.more ? ' 等' : '');
}

/**
 * 表单上方那一块：它名下还没停的客户账户与在用的合作关系（party-deactivation-leftovers.ts 文件头）。只在对话框开着时挂载
 * （内容随关闭卸载），所以账户那一问开一次读一次；键在参与方域下，停用账户、结束关系之后跟着重读。还在读时不摆——
 * 先摆一句「没有」再换成一张清单，比晚半秒出现更误导。
 */
function DeactivationLeftoversNote({
  partyId,
  liveRelationships,
  onLeave,
}: {
  partyId: string;
  liveRelationships: number | null;
  /** 点了去「客户与合同」的链接：壳层切标签不卸载这一页，对话框是浮层，不关就会盖在那一页上。 */
  onLeave: () => void;
}) {
  const accounts = useAnswer([partyAnswersDomain, 'live-accounts-of-party', partyId], () =>
    listCustomerAccounts(liveCustomerAccountConditionsOf(partyId)),
  );
  const relationships = usePartyRelationships(partyId);
  const leftovers = deactivationLeftoversOf(partyId, accounts.answer, relationships.answer);
  if (leftovers === null) return null;
  if (nothingLeftBehind(leftovers)) {
    return <p className="mb-4 type-body leading-5 text-idpxyz-breadcrumb">未发现需单独处理的客户账户、合作关系或代送授权。</p>;
  }
  // 落到「客户账户」那一签并按这家单位检索（账户册的检索认所属单位的编码），不落缺省的合同签。
  const accountsHash = hashWithQueryValue(partyContractsViewHash('#/party-contracts', 'accounts'), ADDRESS_KEYWORD_PARAM, partyId);
  return (
    <div className={`mb-4 rounded border px-3 py-2.5 type-body leading-5 ${statusToneBanner.warning}`}>
      <p className="flex items-center gap-2 font-medium text-idpxyz-text">
        <AlertTriangle className={`h-3.5 w-3.5 shrink-0 ${statusToneText.warning}`} aria-hidden="true" />
        停用只停这家单位，它名下已有的不会跟着停
      </p>
      <ul className="mt-1.5 list-disc space-y-1 pl-7 text-idpxyz-text">
        {leftovers.accounts === 'unknown' ? (
          <li>
            名下的客户账户这一刻读不到。没停用的账户照常能下新单，停用前请到{' '}
            <a href={accountsHash} onClick={onLeave} className={`${panelLinkClass} underline`}>
              客户与合同
            </a>{' '}
            核对。
          </li>
        ) : leftovers.accounts.count > 0 ? (
          <li>
            客户账户 {leftoverCountText(leftovers.accounts, '个')}照常能下新单：
            <span className="font-mono">{shownText(leftovers.accounts)}</span>。要让它不再下单，到{' '}
            <a href={accountsHash} onClick={onLeave} className={`${panelLinkClass} underline`}>
              客户与合同
            </a>{' '}
            把账户也停用。
          </li>
        ) : null}
        {leftovers.deliveries === 'unknown' || leftovers.deliveries.more || leftovers.deliveries.count > 0 ? (
          <li>
            {leftovers.deliveries === 'unknown' || leftovers.deliveries.more
              ? '代送授权未查全，请核对。'
              : '现有代送授权不会随单位停用自动撤销。' + shownText(leftovers.deliveries) + '。'}{' '}
            <a href={deliveryRecordsHash(partyId)} onClick={onLeave} className={panelLinkClass}>
              查看代送授权
            </a>
          </li>
        ) : null}
        {leftovers.relationships === 'unknown' ? (
          deactivationLiveRelationshipsNote(liveRelationships) !== null ? (
            <li>{deactivationLiveRelationshipsNote(liveRelationships)}它们不会跟着结束，要结束在这家单位的「关联」里逐段办。</li>
          ) : null
        ) : leftovers.relationships.count > 0 ? (
          <li>
            合作关系 {leftoverCountText(leftovers.relationships, '段')}不会跟着结束：{shownText(leftovers.relationships)}
            。要结束，在这家单位的「关联」里逐段办。
          </li>
        ) : null}
      </ul>
    </div>
  );
}
