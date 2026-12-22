import { chargeSummary, planBrief, planRefs } from './agreement-terms';
import './agreement.css';
import { AgreementDetails } from './AgreementDetails';
import { AgreementBatch, compactColumns, type BatchItem } from './AgreementList';
import { agreementStartHash, agreementDetailHash, reviewOrigin } from './agreement-detail-view';
import { StateSlot } from '../../templates/state-slot';
import {
  agreementDue,
  agreementMatches,
  agreementStart,
  agreementChoices,
  agreementEnd,
  agreementPricing,
  agreementState,
  termination,
  serviceNames,
} from './agreement-management';
import { startLabel, endLabel, lastDay, localClock } from './agreement-period';
import { shortName } from './agreement-options';
import { pendingPublicationsHash } from './publication-draft-flow';
import { useAgreementData } from './use-agreement-data';
import { AgreementEditor } from './AgreementEditor';
import { PendingDraftPanel } from './PendingDraftPanel';
import { everyPendingAgreement, everySupplierAgreement } from './whole-register';
import { partyServiceCategoryLabels } from './presentation';
import { toggleWorkbenchSort, type WorkbenchSort, WorkbenchPageTemplate } from '../../templates';
import { hashQueryValue } from '../../templates/address-query';
import { useTabViewState } from '../../templates/workspace-view-state';
import { useEffect, useState } from 'react';
import { useAnswer } from '../../query/answers';
import { partyAnswersDomain } from './party-writes';
import { commercialVersionReadbackEndpointNote, readCommercialVersion, readVersionOf } from './commercial-version-api';
import { versionObjectOf, type VersionObjectAddress } from './version-object-address';
import { useTabReturn } from '../../templates/tab-return-context';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { moduleInfoById } from '../../navigation';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../components/primary-action';
import { catalogueViewState } from '../catalogue-view';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { usePushedAddress } from '../../templates/use-pushed-address';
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
  keepSupplierAgreementsReturn,
  supplierAgreementRenewalsOf,
  supplierAgreementsEntityOf,
  supplierAgreementsNotBeforeOf,
  supplierAgreementsReturnOf,
  supplierAgreementsServiceOf,
  supplierAgreementsSupplierOf,
  supplierAgreementsUntilOf,
  supplierAgreementsViewHash,
  supplierAgreementsViewOf,
  withSupplierAgreementRenewals,
  withSupplierAgreementsReturn,
  type SupplierAgreementsView,
} from './supplier-agreements-address';
import { useMayWriteRegistry, useRegistryWriteGrant } from '../use-operator-grants';
import { closedPriceCardVersions } from './purchase-plan-pin';
import type { NameDirectory } from './ref-links';

// 主责上下文与场景出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['supplier-agreements'];

// 编辑稿与已发布版本在两本册，按编号和版本合并后统一排序、筛选和分页。
function managedTerms(r: SupplierAgreementRecord, directory: NameDirectory, now: number) {
  const end = termination(r)?.at ?? agreementEnd(r);
  const scope = r.agreementScope ?? r.scope;
  return {
    service: serviceNames(r.profile?.services) || '未指定',
    starts: startLabel(agreementStart(r)),
    external: r.profile?.contractNumber || '—',
    purchaseScope: directory.scopes.get(scope) ?? scope,
    ends: endLabel(end),
    endSort: end ? String(Date.parse(end)) : '9999999999999999',
    status: agreementState(r, now),
  };
}
const initialFilters = { company: '', supplier: '', service: '', state: '', pricing: '', from: '', to: '', evidence: '' };
const pageSizeOptions = [20, 50, 100];

function SupplierAgreementWorkbench({ onOpenPublish, start }: { onOpenPublish: () => void; start: (items: BatchItem[]) => void }) {
  const mayWrite = useMayWriteRegistry();
  const [search, setSearch] = useAddressKeyword();
  const [filters, setFilters] = useTabViewState('supplier-agreements.filter', initialFilters);
  const [page, setPage] = useTabViewState('supplier-agreements.page', 1);
  const [size, setSize] = useTabViewState('supplier-agreements.pageSize', 20);
  const [order, setOrder] = useTabViewState<WorkbenchSort>('supplier-agreements.sort', { key: 'updated', dir: -1 });
  const [selectedKey, setSelectedKey] = useTabViewState<string | null>('SupplierAgreementWorkbench.selectedKey', null);
  const [selected, choose] = useState<Set<string>>(new Set());
  const [closing, setClosing] = useState<ClosureTarget | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(id);
  }, []);
  const directory = useCommercialNameDirectory();
  const { directory: data, cards } = useAgreementData();
  const published = useAnswer([partyAnswersDomain, 'supplier-agreement-versions'], everySupplierAgreement, { fresh: true });
  const pending = useAnswer([partyAnswersDomain, 'pending-supplier-agreements'], everyPendingAgreement, { fresh: true });
  const refresh = () => {
    published.retry();
    pending.retry();
    setNow(Date.now());
  };
  const agreements = published.answer?.kind === 'outcome' ? published.answer.body : [];
  const drafts = pending.answer?.kind === 'outcome' ? pending.answer.body : [];
  const publishedKeys = new Set(agreements.map((r) => r.objectId + '@' + r.version));
  const conflicts = drafts.filter((d) => publishedKeys.has(d.objectId + '@' + d.version));
  const pendingByKey = new Map(
    drafts.filter((d) => !publishedKeys.has(d.objectId + '@' + d.version)).map((d) => [d.objectId + '@' + d.version, d]),
  );
  const records: SupplierAgreementRecord[] = [
    ...agreements,
    ...Array.from(pendingByKey.values()).map((d) => ({
      objectId: d.objectId,
      version: d.version,
      status: d.status,
      scope: d.scope,
      effectiveStartsAt: d.effectiveStartsAt,
      effectiveEndsAt: d.effectiveEndsAt,
      agreementScope: d.scope,
      agreementEffectiveStartsAt: d.effectiveStartsAt,
      agreementEffectiveEndsAt: d.effectiveEndsAt,
      publishedAt: d.submittedAt,
      registeredAt: d.submittedAt,
      contentRegistered: !!d.supplierSummary,
      ...d.supplierSummary,
    })),
  ];
  const closed = closedPriceCardVersions(cards ?? [], new Date(now));
  const fullNames = new Map(data?.entities.map((e) => [e.legalEntityId, e.partyName ?? e.legalEntityId]));
  const partySet = new Map(data?.parties.map((p) => [p.partyId, p]));
  const companySet = new Map(
    data?.entities.map((e) => [e.legalEntityId, shortName(partySet.get(e.partyId)) ?? e.partyName ?? e.legalEntityId] as const),
  );
  const suppliers = new Map(records.filter((r) => r.supplier).map((r) => [r.supplier!, shortName(partySet.get(r.supplier!)) ?? r.supplier!]));
  const qualifications = new Map<string, Set<string>>();
  const pool = supplierAgreementRowsOf({ agreements: records }, closed).map((row): SupplierAgreementRow => {
    const r = row.source,
      d = pendingByKey.get(row.key);
    const state = d ? (d.returnReason ? '已退回' : d.status === 'APPROVED' ? '待发布' : '待审批') : agreementState(r, now);
    if (data && r.legalEntity && !qualifications.has(r.legalEntity))
      qualifications.set(r.legalEntity, new Set(agreementChoices(data, now, now, r.legalEntity).suppliers.map((p) => p.partyId)));
    const pricing = d ? '尚未发布' : agreementPricing(r, cards, now, qualifications.get(r.legalEntity ?? '')?.has(r.supplier ?? ''));

    const name = r.profile?.name ?? '';

    const supplierName = partySet.get(r.supplier ?? '')?.partyName ?? directory.parties.get(r.supplier ?? '') ?? r.supplier ?? '';
    const companyName = fullNames.get(r.legalEntity ?? '') ?? r.legalEntity ?? '';
    const values = {
      ...row.values,
      identity: [name, r.objectId, r.version].filter(Boolean).join(' · '),
      name,
      ...managedTerms(r, directory, now),
      pricing,
      status: state,
      priceMode: planBrief(planRefs(r)),
      alert: !d && agreementDue(r, now) ? '即将到期' : '',
      vendor: suppliers.get(r.supplier ?? '') ?? supplierName,
      buyer: companySet.get(r.legalEntity ?? '') ?? companyName,
      supplierName,
      companyName,
      signingEvidence: d ? '—' : row.values.signingEvidence,
      chargeConditions: d ? '查看审批稿' : chargeSummary(r),

      updated: d?.submittedAt ?? r.publishedAt,
    };
    return { ...row, values };
  });
  const phrase = search.trim().toLowerCase();
  const visible = pool
    .filter(({ source: r, values: v }) => {
      const profile = partySet.get(r.supplier ?? '')?.directory;
      const end = termination(r)?.at ?? agreementEnd(r);
      const day = end ? lastDay(localClock(end)) : '';
      return (
        (!phrase ||
          [
            r.objectId,
            r.scope,
            r.supplier,
            r.legalEntity,
            r.purchasePlan,
            ...(r.additionalPurchasePlans ?? []),
            profile?.englishName,
            profile?.commonName,
            ...Object.values(v),
          ].some((s) => s?.toLowerCase().includes(phrase))) &&
        (!filters.company || r.legalEntity === filters.company) &&
        (!filters.supplier || r.supplier === filters.supplier) &&
        (!filters.service || r.profile?.services.includes(filters.service)) &&
        agreementMatches(v.status, !!v.alert, filters.state) &&
        (!filters.pricing || v.pricing === filters.pricing) &&
        (!filters.evidence || v.signingEvidence === filters.evidence) &&
        (!filters.from || day >= filters.from) &&
        (!filters.to || (!!day && day <= filters.to))
      );
    })
    .sort(
      (a, b) =>
        (order.key === 'updated' ? Number(!!b.values.alert) - Number(!!a.values.alert) : 0) ||
        order.dir * (a.values[order.key] ?? '').localeCompare(b.values[order.key] ?? '', 'zh-CN', { numeric: true }),
    );
  const current = Math.min(page, Math.max(1, Math.ceil(visible.length / size)));
  const rows = visible.slice((current - 1) * size, current * size);
  const closable = closableKeys(agreementKnownVersions({ agreements }));
  const pendingIds = new Set(drafts.map((d) => d.objectId));
  const columns = compactColumns(now, mayWrite, agreements, pendingIds, setSelectedKey);
  const chosen = pool
    .filter((r) => selected.has(r.key))
    .sort((a, b) => Number(!!b.values.alert) - Number(!!a.values.alert) || a.values.endSort.localeCompare(b.values.endSort));
  const change = (key: keyof typeof initialFilters, value: string) => {
    setPage(1);
    setFilters({ ...filters, [key]: value });
  };
  const filter = (key: keyof typeof initialFilters, label: string, choices: Map<string, string>) => (
    <select
      className="h-8 max-w-40 rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 type-body"
      aria-label={label}
      value={filters[key]}
      onChange={(e) => change(key, e.target.value)}
    >
      <option value="">{label}</option>
      {Array.from(choices).map(([v, name]) => (
        <option key={v} value={v}>
          {name}
        </option>
      ))}
    </select>
  );
  const distinct = (col: string) => new Map(pool.map((row) => [row.values[col], row.values[col]]));
  const reset = () => {
    setFilters(initialFilters);
    setSearch('');
    setPage(1);
  };
  const narrowed = !!phrase || Object.values(filters).some(Boolean);
  const [more, setMore] = useTabViewState('supplier.more.2', false);
  const count = (name: string) => pool.filter((r) => agreementMatches(r.values.status, !!r.values.alert, name)).length;
  return (
    <div className="sa-page">
      <WorkbenchPageTemplate<SupplierAgreementRow>
        title={info.title}
        viewStateKey="supplier-agreements"
        subtitle="管理采购条款、审批进度和协议有效期"
        onRefresh={refresh}
        refreshing={published.pending || pending.pending}
        primaryAction={
          mayWrite ? (
            <Button variant="default" className={primaryActionClass} onClick={onOpenPublish}>
              新增协议
            </Button>
          ) : undefined
        }
        search={{
          value: search,
          onChange: (v) => {
            setPage(1);
            setSearch(v);
          },
          placeholder: '协议名称、编号、供应商或价格表',
        }}
        extraFilters={
          <>
            {filter(
              'state',
              '全部状态',
              new Map(
                ['待审批', '已退回', '待发布', '待生效', '已生效', '即将到期', '已到期', '已终止', '已替代'].map((s) => [
                  s,
                  s + '（' + count(s) + '）',
                ]),
              ),
            )}
            {['已生效', '即将到期', '已退回'].map((s) =>
              count(s) ? (
                <Button
                  key={s}
                  size="sm"
                  variant={filters.state === s ? 'default' : 'outline'}
                  aria-pressed={filters.state === s}
                  onClick={() => change('state', filters.state === s ? '' : s)}
                >
                  {s} · {count(s)}
                </Button>
              ) : null,
            )}
            {filter('company', '签约主体', companySet)}
            {filter('supplier', '供应商', suppliers)}
            <Button size="sm" variant="ghost" onClick={() => setMore(!more)}>
              {more ? '收起筛选' : '更多筛选'}
            </Button>
            {narrowed ? (
              <Button variant="ghost" size="sm" onClick={reset}>
                重置
              </Button>
            ) : null}
          </>
        }
        beforeToolbar={
          conflicts.length > 0 || more || (pending.answer && pending.answer.kind !== 'outcome') ? (
            <div className="flex flex-wrap items-center gap-2 border-b border-idpxyz-border px-6 py-2 type-body">
              {conflicts.map((d) => (
                <a key={d.objectId + '@' + d.version} className="text-idpxyz-danger" href={pendingPublicationsHash(d.objectId)}>
                  已发布的 {d.objectId} · {d.version} 另有未结审批稿，请核对 →
                </a>
              ))}
              {pending.answer && pending.answer.kind !== 'outcome' ? (
                <span className="text-idpxyz-danger">未能读取审批进度，请刷新。</span>
              ) : null}
              {more ? (
                <>
                  {filter('service', '采购服务', new Map(Object.entries(partyServiceCategoryLabels)))}
                  {filter('pricing', '计价状态', distinct('pricing'))}
                  {filter('evidence', '签署凭证', distinct('signingEvidence'))}
                  <span>有效至（含）</span>
                  <input
                    className="rounded border border-idpxyz-border bg-idpxyz-inputBg p-1"
                    type="date"
                    aria-label="有效至从"
                    value={filters.from}
                    onChange={(e) => change('from', e.target.value)}
                  />
                  至
                  <input
                    className="rounded border border-idpxyz-border bg-idpxyz-inputBg p-1"
                    type="date"
                    aria-label="有效至至"
                    value={filters.to}
                    onChange={(e) => change('to', e.target.value)}
                  />
                  {filters.from && filters.to && filters.from > filters.to ? (
                    <span className="text-idpxyz-danger">起始日期不能晚于结束日期</span>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : undefined
        }
        pagination={{
          mode: 'cursor',
          page: current,
          size,
          total: visible.length,
          next: current * size < visible.length ? String(current + 1) : null,
          onNext: () => setPage(current + 1),
          onPrevious: () => setPage(Math.max(1, current - 1)),
          pageSize: {
            value: size,
            options: pageSizeOptions,
            onChange: (n) => {
              setSize(n);
              setPage(1);
            },
          },
        }}
        columns={columns}
        rows={rows}
        sort={order}
        onSort={(key) => {
          setOrder(toggleWorkbenchSort(order, key));
          setPage(1);
        }}
        rowAttention={(r) => r.values.status === '已退回' || !!r.values.alert}
        selection={{ selected, onChange: choose }}
        bulkActions={<AgreementBatch {...{ chosen, records: agreements, mayWrite, pendingIds, now, start }} />}
        csvSelection={{ rows: chosen, fileName: '供应商协议.csv' }}
        rowKey={(r) => r.key}
        selectedKey={visible.some((r) => r.key === selectedKey) ? selectedKey : null}
        onSelect={setSelectedKey}
        noMatchText="没有符合条件的协议"
        onClearFilters={reset}
        renderDetail={(key) => {
          const row = pool.find((r) => r.key === key);
          if (!row) return null;
          const d = pendingByKey.get(key);
          if (d)
            return (
              <PendingDraftPanel origin="supplier-agreements" key={key} target={d} onClose={() => setSelectedKey(null)} onChanged={refresh} />
            );
          return (
            <AgreementDetails
              key={key}
              {...{ row, records: agreements, mayWrite, refresh, pendingIds, now }}
              onClose={() => setSelectedKey(null)}
              onCloseOld={
                closable.has(closureKeyOf(row.source))
                  ? () => setClosing(closureTargetOf('SUPPLIER_AGREEMENT', '供应商协议', row.source))
                  : undefined
              }
              onSelect={(v) => {
                const next = row.source.objectId + '@' + v;
                if (rows.some((r) => r.key === next)) setSelectedKey(next);
                else window.location.hash = agreementDetailHash({ objectId: row.source.objectId, version: v }, 'history');
              }}
            />
          );
        }}
        viewState={catalogueViewState(published.answer && pending.answer ? published.answer : null, pool.length, refresh, {
          module: info,
          endpoint: 'GET /commercial-supplier-agreements',
          emptyTitle: '暂无供应商协议',
          emptyDescription: '新增协议并提交审批。批准发布后，可用于采购和成本核对。',
          emptyAction: mayWrite ? { label: '新增协议', onClick: onOpenPublish } : undefined,
          narrowed,
        })}
      />
      <VersionClosureDialog target={closing} onClose={() => setClosing(null)} onClosed={refresh} />
    </div>
  );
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
            ...managedTerms(record, directory, now),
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
  // 从「供应商与采购」点进来的回那里去。
  const back = () => {
    tabReturn.returnTo(supplierAgreementsReturnOf(window.location.hash)?.tab ?? 'supplier-agreements');
  };
  const readState = catalogueViewState(readback.answer, 0, readback.retry, {
    module: info,
    endpoint: commercialVersionReadbackEndpointNote,
    emptyTitle: '没有这一版',
    emptyDescription: '请核对协议编号与版本，或确认是否已发布。',
  });
  if (!row && readState.kind !== 'ready')
    return (
      <section className="sa-page">
        <Button size="sm" variant="ghost" onClick={back}>
          返回列表
        </Button>
        <StateSlot state={readState} />
      </section>
    );
  if (!row) return null;
  return (
    <>
      <AgreementDetails
        key={version}
        {...{ row, records: historyPool, mayWrite, refresh, pendingIds, now }}
        standalone
        section={section}
        compare={compare}
        onClose={back}
        onCloseOld={
          record && closable.has(closureKeyOf(record))
            ? () => setClosing(closureTargetOf('SUPPLIER_AGREEMENT', '供应商协议', record))
            : undefined
        }
        onSelect={(v) => {
          window.location.hash = keepSupplierAgreementsReturn(agreementDetailHash({ objectId, version: v }, 'history'));
        }}
      />
      <VersionClosureDialog target={closing} onClose={() => setClosing(null)} onClosed={refresh} />
    </>
  );
}

export function SupplierAgreementsPage() {
  const grant = useRegistryWriteGrant();
  const mayWrite = grant.mayWrite;

  // 地址是位置的唯一权威：视图从 hash 判（supplier-agreements-address.ts），只读本标签名下的地址变化。
  const [hash, setHash] = useState(() => window.location.hash);
  useOwnAddressChange(() => setHash(window.location.hash));
  // 对象地址先认（票 commercial-version-object-pages/02）。
  const returnToList = useTabReturn();
  const object = versionObjectOf(hash, 'supplier-agreements');
  const requested = supplierAgreementsViewOf(hash);
  // 答案到达之前入口照摆，到达后才知道没有登记写授予：停在登记视图上的话落回目录，不留一块空白。
  const view: SupplierAgreementsView = mayWrite ? requested : 'catalogue';
  // 查看者拿着登记视图的地址进来：授予已答出、明确没有写授予时把键清掉（替换地址）。加载期不动。
  useEffect(() => {
    if (requested === 'publish' && grant.settled && !grant.mayWrite) {
      const next = supplierAgreementsViewHash(window.location.hash, 'catalogue');
      window.location.replace(next);
      setHash(next);
    }
  }, [requested, grant.settled, grant.mayWrite]);
  // 从目录压进登记视图的用后退回目录；刷新、深链、或压完之后地址被别处动过的（切过标签）用替换——判法在 usePushedAddress。
  const pushed = usePushedAddress();
  const openPublish = () => pushed.push(supplierAgreementsViewHash(window.location.hash, 'publish'));
  const [queue, setQueue] = useTabViewState<BatchItem[]>('supplier.batch', [], false);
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
  const cameFrom = supplierAgreementsReturnOf(hash);
  const backLabel = cameFrom ? '返回供应商与采购' : undefined;
  const leaveView = () => {
    setQueue([]);
    setConfirmingLeave(false);
    if (cameFrom) {
      // 先把本标签的地址退回目录再走：壳层照离开那一刻的地址记这张标签，不退的话下次点开又是这张办完的表单。
      const own = supplierAgreementsViewHash(window.location.hash, 'catalogue');
      window.history.replaceState(window.history.state, '', own);
      setHash(own);
      if (cameFrom.temporary) returnToList.closeAndReturnTo('supplier-agreements', cameFrom.tab);
      else returnToList.returnTo(cameFrom.tab);
      return;
    }
    if (pushed.back()) return;
    const next = supplierAgreementsViewHash(window.location.hash, 'catalogue');
    window.location.replace(next);
    setHash(next);
  };
  // 登记视图里的发布表单有没提交的输入时先问一句（票 party-commercial-uiux/17 的登记簿）。
  const requestLeave = () => (hasUnsavedDraft(publicationGroup('SUPPLIER_AGREEMENT')) ? setConfirmingLeave(true) : leaveView());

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
    if (next) window.location.hash = withSupplierAgreementsReturn(agreementStartHash('renew', next), cameFrom);
    else leaveView();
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
        onClose={() => returnToList.returnTo(supplierAgreementsReturnOf(hash)?.tab ?? origin)}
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

  if (view === 'publish') {
    return (
      <RegisterView
        title={title}
        aside={batch}
        subtitle="提交审批后，由审批人核对条款，批准后发布"
        onBack={requestLeave}
        backLabel={backLabel}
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
            onPublished={pos >= 0 ? proceed : leaveView}
            completionLabel={pos >= 0 && next ? '继续下一份' : backLabel}
          />
        ) : (
          <SupplierAgreementPublicationForm
            key={[supplierAgreementsSupplierOf(hash), supplierAgreementsEntityOf(hash), supplierAgreementsServiceOf(hash)].join('\u0000')}
            initialSupplier={supplierAgreementsSupplierOf(hash)}
            initialEntity={supplierAgreementsEntityOf(hash)}
            initialService={supplierAgreementsServiceOf(hash)}
            notBefore={supplierAgreementsNotBeforeOf(hash)}
            onPublished={leaveView}
            completionLabel={backLabel}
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
          onConfirm={leaveView}
          onCancel={() => setConfirmingLeave(false)}
        />
      </RegisterView>
    );
  }

  return (
    <SupplierAgreementWorkbench
      onOpenPublish={openPublish}
      start={(items) => {
        setQueue(items);
        window.location.hash = agreementStartHash('renew', items[0]);
      }}
    />
  );
}
