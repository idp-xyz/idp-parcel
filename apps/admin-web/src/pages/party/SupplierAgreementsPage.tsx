import './agreement.css';
import { AgreementDetails } from './AgreementDetails';
import { agreementsBackLabel, agreementStartHash, agreementDetailHash, reviewOrigin } from './agreement-detail-view';
import { StateSlot, type StateSlotProps } from '../../templates/state-slot';
import { agreementChoices, agreementPricing, agreementState, versionToOpen } from './agreement-management';
import { useAgreementData } from './use-agreement-data';
import { AgreementEditor } from './AgreementEditor';
import { PendingDraftPanel } from './PendingDraftPanel';
import { everyPendingAgreement, everySupplierAgreement } from './whole-register';
import { hashQueryValue } from '../../templates/address-query';
import { useTabViewState } from '../../templates/workspace-view-state';
import { useEffect, useState } from 'react';
import { useAnswer } from '../../query/answers';
import { partyAnswersDomain } from './party-writes';
import { commercialVersionReadbackEndpointNote, readCommercialVersion, readVersionOf } from './commercial-version-api';
import { unversionedObjectOf, versionObjectHash, versionObjectOf, type VersionObjectAddress } from './version-object-address';
import { useTabReturn } from '../../templates/tab-return-context';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { moduleInfoById } from '../../navigation';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { catalogueViewState } from '../catalogue-view';
import { useOwnAddressChange, useOwnHash } from '../../templates/use-own-address-change';
import { type SupplierAgreementRecord } from './api';
import { hasUnsavedDraft, publicationGroup } from './unsaved-guard';
import { useCommercialNameDirectory } from './RefLink';
import { supplierAgreementRowsOf, type SupplierAgreementRow } from './supplier-agreement-rows';
import { SupplierAgreementPublicationForm } from './SupplierAgreementPublicationForm';
import { agreementKnownVersions } from './known-versions';
import { closableKeys, closureKeyOf, closureTargetOf, type ClosureTarget } from './version-closure';
import { VersionClosureDialog } from './VersionClosureDialog';
import { RegisterView } from './RegisterView';
import {
  isSupplierAgreementForm,
  supplierAgreementRenewalsOf,
  supplierAgreementsEntityOf,
  supplierAgreementsNotBeforeOf,
  supplierAgreementsServiceOf,
  supplierAgreementsSupplierOf,
  supplierAgreementsUntilOf,
  withSupplierAgreementRenewals,
  type RenewalItem,
} from './supplier-agreements-address';
import { useMayWriteRegistry, useOperationsReadGrant, useRegistryWriteGrant } from '../use-operator-grants';
import { closedPriceCardVersions } from './purchase-plan-pin';

// 主责上下文与场景出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['supplier-agreements'];

/** 画不出协议的时候：说清是什么情形，留一条回去的路。 */
function NoAgreement({ title = info.title, state, onBack }: { title?: string; state: StateSlotProps['state']; onBack: () => void }) {
  return (
    <RegisterView title={title} onBack={onBack} backLabel={agreementsBackLabel}>
      <div className="flex flex-1 items-center justify-center">
        <StateSlot state={state} />
      </div>
    </RegisterView>
  );
}

/** 地址只写到协议编号：读一遍它有哪几版，交回该看的那一版的地址；没有发布过的看审批稿。 */
function AgreementByNumber({ objectId, onFound, onBack }: { objectId: string; onFound: (hash: string) => void; onBack: () => void }) {
  const published = useAnswer([partyAnswersDomain, 'supplier-agreement-versions'], everySupplierAgreement, { fresh: true });
  const pending = useAnswer([partyAnswersDomain, 'pending-supplier-agreements'], everyPendingAgreement, { fresh: true });
  const versions = published.answer?.kind === 'outcome' ? published.answer.body : null;
  const version = versions ? versionToOpen(versions, objectId, Date.now()) : undefined;
  const draft = versions && pending.answer?.kind === 'outcome' ? pending.answer.body.find((d) => d.objectId === objectId) : undefined;
  // 不带页签：上次看到哪一栏，由那份详情自己记着。
  const found = version ? versionObjectHash('supplier-agreements', objectId, version.version) : draft ? agreementDetailHash(draft, 'summary', 'supplier-workspace') : '';
  useEffect(() => {
    if (found) onFound(found);
  }, [found]);
  const state = catalogueViewState<unknown>(versions ? pending.answer : published.answer, 0, versions ? pending.retry : published.retry, {
    module: info,
    endpoint: 'GET /commercial-supplier-agreements',
    emptyTitle: '没有这份协议',
    emptyDescription: '请核对协议编号，或到供应商与采购里找。',
  });
  if (found || state.kind === 'ready') return null;
  // 等的是一份协议，骨架不用目录页那张表的样子。
  return <NoAgreement state={state.kind === 'loading' ? { ...state, shape: 'detail' } : state} onBack={onBack} />;
}

function SupplierAgreementObjectPage({ objectId, version, section, compare }: VersionObjectAddress & { section: string; compare: string }) {
  const tabReturn = useTabReturn();
  const mayWrite = useMayWriteRegistry();
  const directory = useCommercialNameDirectory();
  const readback = useAnswer(
    [partyAnswersDomain, 'commercial-version', 'SUPPLIER_AGREEMENT', objectId, version],
    () => readCommercialVersion<SupplierAgreementRecord>('SUPPLIER_AGREEMENT', objectId, version),
    { fresh: true },
  );
  const record = readVersionOf(readback.answer);

  const { directory: data, cards } = useAgreementData();
  const closedCards = closedPriceCardVersions(cards ?? [], new Date());
  const original = record ? supplierAgreementRowsOf({ agreements: [record] }, closedCards)[0] : undefined;
  const now = Date.now();
  const row: SupplierAgreementRow | null =
    record && original
      ? {
          ...original,
          values: {
            ...original.values,
            status: agreementState(record, now),
            purchaseScope: directory.scopes.get(record.agreementScope ?? record.scope) ?? record.agreementScope ?? record.scope,
            supplierName: directory.parties.get(record.supplier ?? '') ?? record.supplier ?? '—',
            companyName: data?.entities.find((e) => e.legalEntityId === record.legalEntity)?.partyName ?? record.legalEntity ?? '—',
            pricing: agreementPricing(
              record,
              cards,
              now,
              data
                ? agreementChoices(data, now, now, record.legalEntity ?? '').suppliers.some((p) => p.partyId === record.supplier)
                : undefined,
            ),
          },
        }
      : null;
  const list = useAnswer([partyAnswersDomain, 'supplier-agreement-versions'], everySupplierAgreement, { fresh: true });
  const agreements = list.answer?.kind === 'outcome' ? list.answer.body : [];
  const closable = closableKeys(list.answer?.kind === 'outcome' ? agreementKnownVersions({ agreements: list.answer.body }) : []);
  const [closing, setClosing] = useState<ClosureTarget | null>(null);
  const historyPool =
    record && !agreements.some((candidate) => candidate.objectId === record.objectId && candidate.version === record.version)
      ? [...agreements, record]
      : agreements;
  const pending = useAnswer([partyAnswersDomain, 'pending-supplier-agreements'], everyPendingAgreement, { fresh: true });
  const pendingIds = new Set(pending.answer?.kind === 'outcome' ? pending.answer.body.map((d) => d.objectId) : []);
  const refresh = () => {
    readback.retry();
    list.retry();
    pending.retry();
  };
  const back = () => tabReturn.returnTo('supplier-workspace');
  const readState = catalogueViewState(readback.answer, 0, readback.retry, {
    module: info,
    endpoint: commercialVersionReadbackEndpointNote,
    emptyTitle: '没有这一版',
    emptyDescription: '请核对协议编号与版本，或确认是否已发布。',
  });
  if (!row && readState.kind !== 'ready') return <NoAgreement state={readState} onBack={back} />;
  if (!row) return null;
  return (
    <>
      <AgreementDetails
        key={version}
        {...{ row, records: historyPool, mayWrite, refresh, pendingIds, now }}
        section={section}
        compare={compare}
        onClose={back}
        onCloseOld={
          record && closable.has(closureKeyOf(record))
            ? () => setClosing(closureTargetOf('SUPPLIER_AGREEMENT', '供应商协议', record))
            : undefined
        }
        onSelect={(v) => {
          window.location.hash = agreementDetailHash({ objectId, version: v }, 'history');
        }}
      />
      <VersionClosureDialog target={closing} onClose={() => setClosing(null)} onClosed={refresh} />
    </>
  );
}

export function SupplierAgreementsPage() {
  const grant = useRegistryWriteGrant();
  const { mayRead } = useOperationsReadGrant();
  const tabReturn = useTabReturn();

  // 地址是位置的唯一权威：看哪一份、填哪张表都从 hash 判，只读本标签名下的地址变化。
  const ownHash = useOwnHash();
  const [hash, setHash] = useState(ownHash);
  useOwnAddressChange(() => setHash(ownHash()));
  // 对象地址先认（票 commercial-version-object-pages/02）。
  const object = versionObjectOf(hash, 'supplier-agreements');
  const numberOnly = unversionedObjectOf(hash, 'supplier-agreements');
  const filling = !object && !numberOnly && isSupplierAgreementForm(hash);
  const [queue, setQueue] = useTabViewState<RenewalItem[]>('supplier.batch', [], false);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  // 「供应商与采购」一次交来几份逐份续签：排进队列、从地址上去掉，刷新时不再排第二遍。
  useEffect(() => {
    const renewals = supplierAgreementRenewalsOf(hash);
    if (!renewals.length) return;
    setQueue(renewals.length > 1 ? renewals : []);
    const next = withSupplierAgreementRenewals(hash, []);
    window.history.replaceState(window.history.state, '', next);
    setHash(next);
  }, [hash, setQueue]);
  // 填表的标签只为这一次办理开着，办完或不办了连标签一起关掉。
  const leaveForm = () => tabReturn.closeAndReturnTo('supplier-agreements', 'supplier-workspace');
  // 表单里有没提交的输入时先问一句（票 party-commercial-uiux/17 的登记簿）。
  const requestLeave = () => (hasUnsavedDraft(publicationGroup('SUPPLIER_AGREEMENT')) ? setConfirmingLeave(true) : leaveForm());
  // 「重置视图」会把填表的标签退回首址，那里已经没有列表可看。空串是地址栏正归别的标签，那时不能动它。
  const nothing = !!hash && !object && !numberOnly && !filling;
  useEffect(() => {
    if (nothing) leaveForm();
  }, [nothing]);

  const action = hashQueryValue(hash, 'mode');
  const mode = action === 'amend' || action === 'copy' || action === 'renew' || action === 'revise' ? action : null;
  const id = hashQueryValue(hash, 'from'),
    version = hashQueryValue(hash, 'version');
  const title =
    mode === 'amend'
      ? '变更协议条款'
      : mode === 'copy'
        ? '复制为新协议'
        : mode === 'renew'
          ? '续签供应商协议'
          : mode === 'revise'
            ? '修改审批稿'
            : '新增供应商协议';
  const pos = mode === 'renew' ? queue.findIndex((item) => item.objectId === id && item.version === version) : -1;
  const next = pos >= 0 ? queue[pos + 1] : undefined;
  const proceed = () => {
    if (next) window.location.hash = agreementStartHash('renew', next);
    else leaveForm();
  };
  const batch =
    pos >= 0 ? (
      <div className="flex items-center gap-2 type-body">
        逐份续签 · {pos + 1} / {queue.length}
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            if (!hasUnsavedDraft(publicationGroup('SUPPLIER_AGREEMENT')) || window.confirm('请先确认本机草稿已保存。继续处理后续协议？'))
              proceed();
          }}
        >
          {next ? '跳过此份' : '结束处理'}
        </Button>
      </div>
    ) : undefined;
  const origin = reviewOrigin(hashQueryValue(hash, 'stage'));
  if (object && origin)
    return (
      <PendingDraftPanel
        key={object.objectId + '@' + object.version}
        standalone
        section={hashQueryValue(hash, 'section')}
        origin={origin}
        target={{ ...object, kind: 'SUPPLIER_AGREEMENT' }}
        onClose={() => tabReturn.returnTo(origin)}
      />
    );
  if (object)
    return (
      <SupplierAgreementObjectPage
        key={`${object.objectId}@${object.version}`}
        {...object}
        section={hashQueryValue(hash, 'section')}
        compare={hashQueryValue(hash, 'compare')}
      />
    );
  if (numberOnly)
    return (
      <AgreementByNumber
        key={numberOnly}
        objectId={numberOnly}
        onFound={(found) => {
          // 读的这一会儿人可能已经切去别的标签，地址栏说的不是这一页了，不去动它。
          if (window.location.hash === hash) window.history.replaceState(window.history.state, '', found);
          setHash(found);
        }}
        onBack={() => tabReturn.returnTo('supplier-workspace')}
      />
    );
  if (!filling) return null;
  // 只能查看的人拿着填表的地址进来（别人发来的链接、收藏）。授予没答出之前照摆表单，写口照旧由服务端判。
  if (grant.settled && !grant.mayWrite)
    return (
      <NoAgreement
        title={title}
        state={
          mayRead
            ? { kind: 'notGranted', title: '当前账号不能签订或修改协议', description: '可以查看协议。需要签订、续签或变更条款时，请权限管理员授予登记权限。' }
            : { kind: 'notGranted' }
        }
        onBack={leaveForm}
      />
    );
  return (
    <RegisterView
      title={title}
      aside={batch}
      subtitle="提交审批后，由审批人核对条款，批准后发布"
      onBack={requestLeave}
      backLabel={agreementsBackLabel}
    >
      {mode ? (
        <AgreementEditor
          key={hash}
          mode={mode}
          id={id}
          version={version}
          entity={supplierAgreementsEntityOf(hash)}
          notBefore={supplierAgreementsNotBeforeOf(hash)}
          until={supplierAgreementsUntilOf(hash)}
          onPublished={pos >= 0 ? proceed : leaveForm}
          completionLabel={pos >= 0 && next ? '继续下一份' : undefined}
        />
      ) : (
        <SupplierAgreementPublicationForm
          key={[supplierAgreementsSupplierOf(hash), supplierAgreementsEntityOf(hash), supplierAgreementsServiceOf(hash)].join('\u0000')}
          initialSupplier={supplierAgreementsSupplierOf(hash)}
          initialEntity={supplierAgreementsEntityOf(hash)}
          initialService={supplierAgreementsServiceOf(hash)}
          notBefore={supplierAgreementsNotBeforeOf(hash)}
          onPublished={leaveForm}
        />
      )}
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={confirmingLeave}
        tone="warning"
        title="离开这一页？"
        message="请核对草稿保存状态。仅在本浏览器标签页用当前账号登录时可恢复。"
        confirmLabel="离开"
        cancelLabel="继续填写"
        onConfirm={leaveForm}
        onCancel={() => setConfirmingLeave(false)}
      />
    </RegisterView>
  );
}
