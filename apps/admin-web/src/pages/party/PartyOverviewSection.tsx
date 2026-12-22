import { useState } from 'react';
import { X } from 'lucide-react';
import { Button, ConfirmDialog, Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { OperatorRefusalNote, SectionError, TechnicalDetails, httpRows } from '../../components/states';
import type { ApiResult } from '../catalogue-api';
import {
  commercialPolicyLoaders,
  listCustomerAccounts,
  listGroupLegalEntities,
  listSupplierAgreements,
  type BusinessPartyListResponseBody,
  type CustomerAccountRecord,
  type GroupLegalEntityRecord,
  type PartyRelationshipListResponseBody,
  type SettlementPolicyRecord,
  type SupplierAgreementRecord,
} from './api';
import {
  customerAccountsOfParty,
  legalEntitiesOfParty,
  relationshipsOfParty,
  sectionOf,
  settlementPoliciesOfParty,
  supplierAgreementsOfParty,
  type OverviewSectionState,
  type PartyRelationshipView,
} from './party-overview';
import { problemNote } from './presentation';
import { useRegisterList } from './register-list';
import { focusDeactivationBasis, IdentityDeactivationForm } from './IdentityDeactivationForm';
import { identityMayBeDeactivated } from './identity-write-entries';
import { OpenAccountForm } from './OpenAccountForm';
import { unitOf } from './party-network';
import { useBook, useOuter } from './party-workspace-context';

// 往来单位「全景」的读与写：这家单位在另外四册（客户账户、公司主体、供应商协议、结算政策）里各有哪几行、每一段读没读到，以及
// 客户账户的写入口。判读全在 party-overview.ts。摆法只有一套——名录右栏与对象页共用的概要卡（BusinessPartyPanelSummary.tsx）与
// 「关联」签（BusinessPartyPanelRelated.tsx）；这里不摆行。
// 关系册答案由调用方按这家单位筛着读、传进来；另四册在打开时各取一次，一段未配置或出错只影响那一段。

// useRegisterList 要稳定引用：带参数的读口包成模块级函数，写成内联箭头每次渲染都是新键、永远读不完。
const listSettlementPolicies = commercialPolicyLoaders.SETTLEMENT_POLICY;

const note = 'type-body text-idpxyz-breadcrumb';

/**
 * 一段还没有业务答案时摆什么：正在读、未配置、被拒、调用方式问题、没有答案、连不上、答非所问各一句或一块。概要的卡、「关联」签
 * 与「我方公司」右栏共用。
 */
export function OverviewSectionStateNote({
  state,
  what,
  retry,
}: {
  state: Exclude<OverviewSectionState<unknown>, { kind: 'answered' }>;
  /** 这一段读的是什么，用在读不到时的说明里；读的人是配置员，不给端点。 */
  what: string;
  retry: () => void;
}) {
  switch (state.kind) {
    case 'loading':
      return <p className={note}>正在读取…</p>;
    case 'unconfigured':
      return (
        <p className={note}>
          暂时读不到{what}：接入渠道还没有配置。这不代表没有记录；配置好之后重新打开即可。
        </p>
      );
    case 'loginRequired':
    case 'notGranted':
      return <OperatorRefusalNote kind={state.kind} what={what} className={note} />;
    case 'callerProblem':
      return (
        <div className={note}>
          <p>
            调用方式问题：{problemNote(state.code)}
            {state.detail ? ` ${state.detail}` : ''}
          </p>
          <TechnicalDetails rows={httpRows(state.status, state.code)} />
        </div>
      );
    case 'noAnswer':
      return (
        <SectionError
          title="没有得到答案"
          description={problemNote(state.code)}
          technical={httpRows(state.status, state.code)}
          onRetry={retry}
        />
      );
    case 'transport':
      return <SectionError title="读不到数据" description={state.message} onRetry={retry} />;
    case 'mismatch':
      return (
        <p className={note}>
          读回的数据与所问的{what}对不上，已丢弃；请刷新后再试，仍不对就报障。
          <Button variant="ghost" size="sm" className="ml-2" onClick={retry}>
            重试
          </Button>
        </p>
      );
  }
}

export type CustomerAccountsRead = { answer: ApiResult<{ accounts: CustomerAccountRecord[] }> | null; retry: () => void };
export type CustomerAccountWrites = { parties: ApiResult<BusinessPartyListResponseBody> | null };

/**
 * 客户账户的写入口（票 business-parties-object-page/03）：有写授予时「开客户账户」就地打开表单（与右栏那张是同一张），每个还能
 * 停用的账户一枚「停用…」，对话框里是停用表单锁成这个账户；有没提交的输入时「取消」先问一句；落册后重读账户册。行由「关联」签
 * 摆，这几样只在这里写一遍。`writes` 不给就只读：两个「可以」都答否，表单是空的。
 */
export function useCustomerAccountWrites(partyId: string, accounts: CustomerAccountsRead, writes: CustomerAccountWrites | undefined) {
  const [registering, setRegistering] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [deactivating, setDeactivating] = useState<CustomerAccountRecord | null>(null);
  const { addToast } = useToast();
  const book = useBook();
  const outer = useOuter();
  const unit = book ? unitOf(book, partyId) : undefined;
  const form =
    registering && writes && book && unit ? (
      <OpenAccountForm
        key={partyId}
        book={book}
        units={[unit]}
        refresh={accounts.retry}
        onDirty={(dirty) => {
          setUnsaved(dirty);
          outer?.onDirty(dirty);
        }}
        onClose={() => (unsaved ? setConfirmingDiscard(true) : setRegistering(false))}
        onSaved={() => {
          setRegistering(false);
          accounts.retry();
          addToast({ type: 'success', title: '客户账户开好了', message: unit.short });
        }}
      />
    ) : null;
  const dialogs = (
    <>
      {writes ? (
        <Dialog open={deactivating !== null} onOpenChange={(open) => (open ? undefined : setDeactivating(null))}>
          <DialogContent size="xl" className="max-h-[85vh] overflow-y-auto" onOpenAutoFocus={focusDeactivationBasis}>
            {deactivating ? (
              <>
                <DialogHeader className="items-start">
                  <div>
                    <DialogTitle>停用客户账户 {deactivating.accountId}</DialogTitle>
                    <DialogDescription className="mt-1">从停用时间起，这个账户不再接新的委托与合同；已有记录保留，停用后不能撤回。</DialogDescription>
                  </div>
                  <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={() => setDeactivating(null)}>
                    <X className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </DialogHeader>
                <DialogBody>
                  <IdentityDeactivationForm
                    key={deactivating.accountId}
                    parties={writes.parties}
                    locked={{ kind: 'CUSTOMER_ACCOUNT', id: deactivating.accountId }}
                    subjectLabel="客户账户"
                    onDeactivated={() => {
                      setDeactivating(null);
                      accounts.retry();
                    }}
                  />
                </DialogBody>
              </>
            ) : null}
          </DialogContent>
        </Dialog>
      ) : null}
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={confirmingDiscard}
        tone="warning"
        title="放弃修改？"
        message="有内容还没有保存，取消后填写的内容不会保留。"
        confirmLabel="放弃"
        cancelLabel="继续编辑"
        onConfirm={() => {
          setConfirmingDiscard(false);
          setUnsaved(false);
          setRegistering(false);
        }}
        onCancel={() => setConfirmingDiscard(false)}
      />
    </>
  );
  return {
    /** 「开客户账户」摆不摆：有写授予、单位没停用、表单没开着。 */
    canRegister: writes !== undefined && !registering && unit !== undefined && unit.status !== 'DEACTIVATED',
    openForm: () => setRegistering(true),
    /** 开着的登记表单；没开或只读是 null。 */
    form,
    /**
     * 这个账户摆不摆「停用…」：有写授予、还没登过停用（identity-write-entries.ts 的 identityMayBeDeactivated）。不按状态判——
     * 停用时点在将来的账户状态仍是已生效，那一笔停用却已经登了，再登一笔登记册不收；待生效的账户没登过停用，照摆。
     */
    canDeactivate: (row: CustomerAccountRecord) => writes !== undefined && identityMayBeDeactivated(row),
    startDeactivation: (row: CustomerAccountRecord) => setDeactivating(row),
    /** 停用对话框与「放弃修改？」；调用方摆在块外。 */
    dialogs,
  };
}

/** 全景各段的段状态。签上的合计、概要的卡与「关联」签都从它取。 */
export interface PartyOverviewStates {
  relationships: OverviewSectionState<PartyRelationshipView>;
  accounts: OverviewSectionState<CustomerAccountRecord>;
  entities: OverviewSectionState<GroupLegalEntityRecord>;
  agreements: OverviewSectionState<SupplierAgreementRecord>;
  settlement: OverviewSectionState<SettlementPolicyRecord>;
}

/** 各段的标题，与块里的段名同词。 */
export const partyOverviewSectionTitles: Record<keyof PartyOverviewStates, string> = {
  relationships: '合作关系',
  accounts: '客户账户',
  entities: '公司主体',
  agreements: '供应商协议',
  settlement: '结算政策',
};

/** 全景要读的另外四册（关系册由页面持有、传进来）。读口经取数层缓存（register-list.ts 文件头）：几处挂着也只取一次。 */
export function usePartyOverviewLists() {
  return {
    accounts: useRegisterList(listCustomerAccounts),
    entities: useRegisterList(listGroupLegalEntities),
    agreements: useRegisterList(listSupplierAgreements),
    settlement: useRegisterList(listSettlementPolicies),
  };
}

export type PartyOverviewLists = ReturnType<typeof usePartyOverviewLists>;

/** 按参与方把各册答案切成段状态；哪一册没答出那一段就不是 answered。 */
export function partyOverviewStatesOf(
  partyId: string,
  relationships: ApiResult<PartyRelationshipListResponseBody> | null,
  lists: PartyOverviewLists,
): PartyOverviewStates {
  return {
    relationships: sectionOf(relationships, (body) => relationshipsOfParty(partyId, body.relationships)),
    accounts: sectionOf(lists.accounts.answer, (body) => customerAccountsOfParty(partyId, body.accounts)),
    entities: sectionOf(lists.entities.answer, (body) => legalEntitiesOfParty(partyId, body.entities)),
    agreements: sectionOf(lists.agreements.answer, (body) => supplierAgreementsOfParty(partyId, body.agreements)),
    settlement: sectionOf(lists.settlement.answer, (body) =>
      body.kind === 'SETTLEMENT_POLICY' ? settlementPoliciesOfParty(partyId, body.policies) : null,
    ),
  };
}
