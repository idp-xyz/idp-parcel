import { agreementStart } from './agreement-management';
import { pendingPublicationsHash } from './publication-draft-flow';
import { useAgreementData } from './use-agreement-data';
import { AgreementEditor } from './AgreementEditor';
import { AgreementOperations } from './AgreementOperations';
import { PendingDraftPanel } from './PendingDraftPanel';
import { listOpenPublicationDrafts } from './publication-draft-api';
import { readWholeRegister, everySupplierAgreement } from './whole-register';
import { agreementChoices, agreementEnd, agreementPricing, agreementState, termination, serviceNames } from './agreement-management';
import { partyServiceCategoryLabels } from './presentation';
import { currentDisplayTimeZone, wallTimeOf, formatInstant } from '../moment';
import { toggleWorkbenchSort, type WorkbenchSort } from '../../templates';
import { hashQueryValue } from '../../templates/address-query';
import { useTabViewState } from '../../templates/workspace-view-state';
import { useEffect, useState, type ReactNode } from 'react';
import { useAnswer } from '../../query/answers';
import { partyAnswersDomain } from './party-writes';
import { commercialVersionReadbackEndpointNote, readCommercialVersion, readVersionOf } from './commercial-version-api';
import { VersionObjectPage } from './VersionObjectPage';
import { versionObjectHash, versionObjectOf, type VersionObjectAddress } from './version-object-address';
import { ADDRESS_KEYWORD_PARAM, hashWithQueryValue } from '../../templates/address-query';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { WorkbenchPageTemplate, type WorkbenchColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../components/primary-action';
import { catalogueViewState } from '../catalogue-view';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { usePushedAddress } from '../../templates/use-pushed-address';
import { type SupplierAgreementRecord } from './api';
import { hasUnsavedDraft, publicationGroup } from './unsaved-guard';
import { versionStanding } from './version-period';
import { useCommercialNameDirectory, withRefLinks } from './RefLink';
import { withStatusBadge } from './detail-primitives';
import {
  supplierAgreementColumns,
  supplierAgreementRowsOf,
  supplierAgreementTechnicalRows,
  type SupplierAgreementRow,
} from './supplier-agreement-rows';
import { SupplierAgreementPublicationForm } from './SupplierAgreementPublicationForm';
import { agreementKnownVersions } from './known-versions';
import { closableKeys, closureKeyOf, closureTargetOf, type ClosureTarget } from './version-closure';
import { VersionClosureDialog } from './VersionClosureDialog';
import { VersionDetailPanel } from './VersionDetailPanel';
import { SigningEvidenceSection } from './SigningEvidenceSection';
import { RegisterView } from './RegisterView';
import {
  supplierAgreementsSupplierOf,
  supplierAgreementsViewHash,
  supplierAgreementsViewOf,
  type SupplierAgreementsView,
} from './supplier-agreements-address';
import { versionHistoryOf } from './version-history';
import { useMayWriteRegistry, useRegistryWriteGrant } from '../use-operator-grants';
import { closedPriceCardVersions, purchasePlanParts } from './purchase-plan-pin';
import { chargeConditionsText, missesEveryCost } from './charge-conditions';
import type { NameDirectory } from './ref-links';
import type { ListColumn } from '../../templates';
import { supplierLiabilityLines } from './supplier-liability-terms';

// 主责上下文与场景出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['supplier-agreements'];

// 列与行转写在 supplier-agreement-rows.ts（票 admin-write-faces/19）：版本壳之外，0021 正文逐键上列，正文在不在由
// 服务端的 contentRegistered 说，不拿正文键的有无去推。壳在正文缺是合法状态——壳可先入册，正文随「签订协议」登记视图登记——
// 目录里两态各有各的样子（「未登记」/「已登记」），布尔为真而键缺则如实点名为响应不合契约。
// 骨架期这里列过的结算条件仍不上：0021 正文里没有它（结算方式归「商业规则与策略」页的结算政策册），读口没有透，
// 不是转写漏了；采购价格条件在正文里是采购定价方案的引用串，按引用上列、不读方案内容。

// 右栏打开时收起的次要列：窄栏里仍读得清协议、供应商、我方与状态。
const hiddenWhenDetailOpen = new Set(['signingEvidence', 'purchasePlan', 'chargeConditions', 'agreementEffective']);

// 只在详情里摆的列：一行一句的条款放进目录表会把行撑高，目录要的是扫得快。
const detailOnly = new Set(['liability']);

function agreementColumns(directory: NameDirectory, closedCards: ReadonlySet<string>): ListColumn<SupplierAgreementRow>[] {
  const cells: Record<string, (row: SupplierAgreementRow) => ReactNode> = {
    identity: (row) => (
      <div className="min-w-40">
        <p className="font-medium text-idpxyz-text">{row.source.profile?.name || row.source.objectId}</p>
        <p className="mt-0.5 type-body leading-4 text-idpxyz-textMuted">
          {row.source.profile?.name ? row.source.objectId + ' · ' : ''}
          {row.source.version}
        </p>
        {row.values.contentRegistered === '已登记' ? null : (
          <p className="mt-0.5 type-body leading-4 text-idpxyz-danger">
            {row.source.contentRegistered ? row.values.contentRegistered : '还没有登记协议内容'}
          </p>
        )}
      </div>
    ),
    purchasePlan: (row) =>
      row.source.purchasePlan ? (
        <ul className="min-w-44 space-y-1">
          {[row.source.purchasePlan, ...(row.source.additionalPurchasePlans ?? [])].map((reference) => {
            const plan = purchasePlanParts(reference, closedCards);
            return (
              <li key={reference} className="leading-4">
                <p className="font-mono text-idpxyz-text">{plan.planId}</p>
                <p className={`font-sans type-caption ${plan.closed && inUse(row) ? 'text-idpxyz-danger' : 'text-idpxyz-textMuted'}`}>
                  {plan.pin}
                </p>
              </li>
            );
          })}
        </ul>
      ) : (
        <span>{row.values.purchasePlan ?? '—'}</span>
      ),
    chargeConditions: (row) =>
      row.source.contentRegistered ? (
        <span className={missesEveryCost(row.source.chargeConditions) ? 'text-idpxyz-textMuted' : undefined}>
          {chargeConditionsText(row.source.chargeConditions)}
        </span>
      ) : (
        <span>—</span>
      ),
    liability: (row) => {
      const lines = supplierLiabilityLines(row.source.liability, directory.references);
      if (!row.source.contentRegistered) return <span>—</span>;
      if (lines.length === 0) return <span className="text-idpxyz-textMuted">没有约定</span>;
      return (
        <ul className="space-y-1">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      );
    },
  };
  return withRefLinks(withStatusBadge(supplierAgreementColumns), directory).map((column) => ({
    ...column,
    render: cells[column.id] ?? column.render,
  }));
}

const inUse = (row: SupplierAgreementRow) => versionStanding(row.source) === 'EFFECTIVE';

// 编辑稿与已发布版本在两本册，按编号和版本合并后统一排序、筛选和分页。
function managedTerms(r: SupplierAgreementRecord, directory: NameDirectory, now: number) {
  const end = termination(r)?.at ?? agreementEnd(r);
  const scope = r.agreementScope ?? r.scope;
  return {
    service: serviceNames(r.profile?.services) || '未指定',
    starts: formatInstant(agreementStart(r)),
    external: r.profile?.contractNumber || '—',
    purchaseScope: directory.scopes.get(scope) ?? scope,
    ends: end ? formatInstant(end) : '长期有效',
    status: agreementState(r, now),
  };
}
const pendingAgreements = () =>
  readWholeRegister(
    (after) => listOpenPublicationDrafts({ pageSize: 200 }, after),
    (body) => body.drafts.filter((d) => d.kind === 'SUPPLIER_AGREEMENT'),
  );
const initialFilters = { company: '', supplier: '', service: '', state: '', pricing: '', from: '', to: '', evidence: '' };
const pageSizeOptions = [20, 50, 100];

function SupplierAgreementWorkbench({ onOpenPublish }: { onOpenPublish: () => void }) {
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
  const pending = useAnswer([partyAnswersDomain, 'pending-supplier-agreements'], pendingAgreements, { fresh: true });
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
  const companySet = new Map(data?.entities.map((e) => [e.legalEntityId, e.partyName ?? e.legalEntityId]));
  const partySet = new Map(data?.parties.map((p) => [p.partyId, p]));
  const suppliers = new Map(records.filter((r) => r.supplier).map((r) => [r.supplier!, partySet.get(r.supplier!)?.partyName ?? r.supplier!]));
  const qualifications = new Map<string, Set<string>>();
  const pool = supplierAgreementRowsOf({ agreements: records }, closed).map((row): SupplierAgreementRow => {
    const r = row.source,
      d = pendingByKey.get(row.key);
    const state = d
      ? d.returnReason
        ? '已退回'
        : d.status === 'APPROVED'
          ? Date.parse(d.effectiveStartsAt) > now
            ? '待生效'
            : '待发布'
          : '待审批'
      : agreementState(r, now);
    if (data && r.legalEntity && !qualifications.has(r.legalEntity))
      qualifications.set(r.legalEntity, new Set(agreementChoices(data, now, now, r.legalEntity).suppliers.map((p) => p.partyId)));
    const pricing = d ? '尚未发布' : agreementPricing(r, cards, now, qualifications.get(r.legalEntity ?? '')?.has(r.supplier ?? ''));

    const name = r.profile?.name ?? '';

    const supplierName = partySet.get(r.supplier ?? '')?.partyName ?? directory.parties.get(r.supplier ?? '') ?? r.supplier ?? '';
    const companyName = companySet.get(r.legalEntity ?? '') ?? r.legalEntity ?? '';
    const values = {
      ...row.values,
      identity: [name, r.objectId, r.version].filter(Boolean).join(' · '),
      name,
      ...managedTerms(r, directory, now),
      pricing,
      status: state,
      supplierName,
      companyName,
      signingEvidence: d ? '—' : row.values.signingEvidence,
      chargeConditions: d ? '审批稿中查看' : row.values.chargeConditions,

      updated: d?.submittedAt ?? r.publishedAt,
    };
    return { ...row, values };
  });
  const phrase = search.trim().toLowerCase();
  const visible = pool
    .filter(({ source: r, values: v }) => {
      const profile = partySet.get(r.supplier ?? '')?.directory;
      const end = termination(r)?.at ?? agreementEnd(r);
      const day = end ? wallTimeOf(new Date(end), currentDisplayTimeZone()).slice(0, 10) : '';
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
        (!filters.state || v.status === filters.state) &&
        (!filters.pricing || v.pricing === filters.pricing) &&
        (!filters.evidence || v.signingEvidence === filters.evidence) &&
        (!filters.from || day >= filters.from) &&
        (!filters.to || (!!day && day <= filters.to))
      );
    })
    .sort((a, b) => order.dir * (a.values[order.key] ?? '').localeCompare(b.values[order.key] ?? '', 'zh-CN', { numeric: true }));
  const current = Math.min(page, Math.max(1, Math.ceil(visible.length / size)));
  const rows = visible.slice((current - 1) * size, current * size);
  const closable = closableKeys(agreementKnownVersions({ agreements }));
  const detailColumns = agreementColumns(directory, closed);
  const columns: WorkbenchColumn<SupplierAgreementRow>[] = detailColumns
    .filter((c) => !detailOnly.has(c.id))
    .map((c) => ({
      key: c.id,
      header: c.header,
      render: c.render,
      width: c.id === 'pricing' ? '116px' : c.id === 'ends' ? '140px' : undefined,
      hideWhenDetailOpen: hiddenWhenDetailOpen.has(c.id),
      sortKey: ({ supplier: 'supplierName', legalEntity: 'companyName' } as Record<string, string>)[c.id] ?? c.id,
      defaultHidden: ['chargeConditions', 'external', 'purchaseScope', 'starts', 'signingEvidence'].includes(c.id),
      csvText: (row) => row.values[c.id === 'supplier' ? 'supplierName' : c.id === 'legalEntity' ? 'companyName' : c.id] ?? '',
    }));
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
  const count = (name: string) => pool.filter((r) => r.values.status === name).length;
  return (
    <>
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
          conflicts.length > 0 ||
          more ||
          count('即将到期') > 0 ||
          count('已退回') > 0 ||
          (pending.answer && pending.answer.kind !== 'outcome') ? (
            <div className="flex flex-wrap items-center gap-2 border-b border-idpxyz-border px-6 py-2 type-body">
              {conflicts.map((d) => (
                <a key={d.objectId + '@' + d.version} className="text-idpxyz-danger" href={pendingPublicationsHash(d.objectId)}>
                  已发布的 {d.objectId} · {d.version} 另有未结审批稿，请核对 →
                </a>
              ))}
              {pending.answer && pending.answer.kind !== 'outcome' ? (
                <span className="text-idpxyz-danger">未能读取审批进度，请刷新。</span>
              ) : null}
              {['即将到期', '已退回'].map((s) =>
                count(s) ? (
                  <Button key={s} size="sm" variant="outline" onClick={() => change('state', s)}>
                    {s} · {count(s)}
                  </Button>
                ) : null,
              )}
              {more ? (
                <>
                  {filter('service', '采购服务', new Map(Object.entries(partyServiceCategoryLabels)))}
                  {filter('pricing', '计价状态', distinct('pricing'))}
                  {filter('evidence', '签署凭证', distinct('signingEvidence'))}
                  <span>截止日期</span>
                  <input
                    className="rounded border border-idpxyz-border bg-idpxyz-inputBg p-1"
                    type="date"
                    aria-label="截止日期从"
                    value={filters.from}
                    onChange={(e) => change('from', e.target.value)}
                  />
                  至
                  <input
                    className="rounded border border-idpxyz-border bg-idpxyz-inputBg p-1"
                    type="date"
                    aria-label="截止日期至"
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
        rowAttention={(r) => ['已退回', '即将到期'].includes(r.values.status)}
        selection={{ selected, onChange: choose }}
        csvSelection={{ rows: pool.filter((r) => selected.has(r.key)), fileName: '供应商协议.csv' }}
        rowKey={(r) => r.key}
        selectedKey={visible.some((r) => r.key === selectedKey) ? selectedKey : null}
        onSelect={setSelectedKey}
        noMatchText="没有符合条件的协议"
        onClearFilters={reset}
        renderDetail={(key) => {
          const row = pool.find((r) => r.key === key);
          if (!row) return null;
          const d = pendingByKey.get(key);
          if (d) return <PendingDraftPanel key={key} target={d} onClose={() => setSelectedKey(null)} onChanged={refresh} />;
          return (
            <VersionDetailPanel<SupplierAgreementRow>
              key={key}
              row={row}
              columns={detailColumns}
              title={(r) => ({ objectId: r.source.objectId, version: r.source.version })}
              subtitle={(r) => r.source.profile?.name ?? '供应商协议'}
              technical={supplierAgreementTechnicalRows}
              status={(r) => (termination(r.source) ? 'TERMINATED' : versionStanding(r.source))}
              history={(r) => versionHistoryOf(agreements, r.source)}
              currentVersion={(r) => r.source.version}
              onSelectVersion={(v) => setSelectedKey(row.source.objectId + '@' + v)}
              readOnly={!mayWrite}
              onOpenObjectPage={() => {
                window.location.hash = versionObjectHash('supplier-agreements', row.source.objectId, row.source.version);
              }}
              actions={(r) =>
                closable.has(closureKeyOf(r.source)) ? (
                  <Button variant="outline" size="sm" onClick={() => setClosing(closureTargetOf('SUPPLIER_AGREEMENT', '供应商协议', r.source))}>
                    结束旧版
                  </Button>
                ) : null
              }
              extra={<AgreementOperations record={row.source} records={agreements} mayWrite={mayWrite} refresh={refresh} />}
              onClose={() => setSelectedKey(null)}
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
    </>
  );
}

function SupplierAgreementObjectPage({ objectId, version }: VersionObjectAddress) {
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
  const refresh = () => {
    readback.retry();
    list.retry();
  };
  return (
    <>
      <VersionObjectPage<SupplierAgreementRow>
        kindLabel="供应商协议"
        objectId={objectId}
        version={version}
        row={row}
        columns={agreementColumns(directory, closedCards)}
        status={(candidate) => (termination(candidate.source) ? 'TERMINATED' : versionStanding(candidate.source))}
        technical={supplierAgreementTechnicalRows}
        history={record ? versionHistoryOf(historyPool, record) : []}
        extraSections={
          record
            ? [
                {
                  id: 'agreement-operations',
                  title: '协议管理',
                  content: (
                    <AgreementOperations
                      key={record.version}
                      standalone
                      record={record}
                      records={historyPool}
                      mayWrite={mayWrite}
                      refresh={refresh}
                    />
                  ),
                },
                {
                  id: 'signing-evidence',
                  title: '签署凭证',
                  content: (
                    <SigningEvidenceSection
                      kind="SUPPLIER_AGREEMENT"
                      objectId={objectId}
                      version={version}
                      documents={record.profile?.documents}
                      mayWrite={mayWrite}
                    />
                  ),
                },
              ]
            : undefined
        }
        onSelectVersion={(next) => {
          window.location.hash = versionObjectHash('supplier-agreements', objectId, next);
        }}
        actions={
          record && mayWrite && closable.has(closureKeyOf(record)) ? (
            <Button
              variant="outline"
              size="sm"
              className="type-body"
              onClick={() => setClosing(closureTargetOf('SUPPLIER_AGREEMENT', '供应商协议', record))}
            >
              结束旧版
            </Button>
          ) : undefined
        }
        viewState={catalogueViewState(readback.answer, row ? 1 : 0, readback.retry, {
          module: info,
          endpoint: commercialVersionReadbackEndpointNote,
          emptyTitle: '没有这一版',
          emptyDescription: '这个协议编号与版本号在本公司的册上不存在；地址可能抄错，或这一版尚未发布。',
        })}
        onBack={() => {
          window.location.hash = hashWithQueryValue('#/supplier-agreements', ADDRESS_KEYWORD_PARAM, objectId);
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
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const leaveView = () => {
    setConfirmingLeave(false);
    if (pushed.back()) return;
    const next = supplierAgreementsViewHash(window.location.hash, 'catalogue');
    window.location.replace(next);
    setHash(next);
  };
  // 登记视图里的发布表单有没提交的输入时先问一句（票 party-commercial-uiux/17 的登记簿）。
  const requestLeave = () => (hasUnsavedDraft(publicationGroup('SUPPLIER_AGREEMENT')) ? setConfirmingLeave(true) : leaveView());

  const action = hashQueryValue(hash, 'mode');
  const mode = action === 'copy' || action === 'renew' || action === 'revise' ? action : null;
  const id = hashQueryValue(hash, 'from'),
    version = hashQueryValue(hash, 'version');
  const title = mode === 'copy' ? '复制为新协议' : mode === 'renew' ? '续签供应商协议' : mode === 'revise' ? '修改审批稿' : '新增供应商协议';
  if (object) return <SupplierAgreementObjectPage key={`${object.objectId}@${object.version}`} {...object} />;

  if (view === 'publish') {
    return (
      <RegisterView title={title} subtitle="提交审批后，由审批人核对条款，批准后发布" onBack={requestLeave}>
        {mode ? (
          <AgreementEditor key={hash} mode={mode} id={id} version={version} onPublished={leaveView} />
        ) : (
          <SupplierAgreementPublicationForm
            key={supplierAgreementsSupplierOf(hash)}
            initialSupplier={supplierAgreementsSupplierOf(hash)}
            onPublished={leaveView}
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

  return <SupplierAgreementWorkbench onOpenPublish={openPublish} />;
}
