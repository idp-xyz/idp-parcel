import { useMemo } from 'react';
import { StatusPill } from '../../components/StatusPill';
import { moduleInfoById } from '../../navigation';
import { useRetryWhenChanged } from '../../query/answers';
import { WorkbenchPageTemplate, type WorkbenchColumn } from '../../templates';
import type { ApiResult } from '../catalogue-api';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import type { OperatorNames } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { entryHint } from '../operator-grants';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { useMayWriteRegistry } from '../use-operator-grants';
import { listCustomerAccounts, listResolutionKeys, type CustomerAccountRecord, type ResolutionKeyListResponseBody } from './api';
import { newDeliveryHash } from './business-parties-address';
import type { RegisterProps } from './ContractRegister';
import { linkClass } from './party-workspace-parts';
import { partyNameUnknownNote } from './presentation';
import type { NameDirectory } from './ref-links';
import { RefLink, useNameDirectory } from './RefLink';
import { useRegisterList } from './register-list';
import { registrantLabel } from './registrant';
import { currentResolutionKey } from './resolution-key-form';

/**
 * 哪家公司接这个账户的委托：登记在接单依据上，账户册自己没有。那一册没读到与账户没登是两回事，分开说。
 */
function ContractingEntity({ accountId, keys, directory }: { accountId: string; keys: ApiResult<ResolutionKeyListResponseBody> | null; directory: NameDirectory }) {
  if (keys === null) return <span className="text-idpxyz-textMuted">…</span>;
  if (keys.kind !== 'outcome') return <span className="text-idpxyz-textMuted">接单依据读不到</span>;
  const record = keys.body.keys.find((candidate) => candidate.customerAccountId === accountId);
  const current = record ? currentResolutionKey(record) : null;
  if (current === null) return <span className="text-idpxyz-textMuted">还没登接单依据，接不了单</span>;
  return <RefLink kind="legal-entity" id={current.legalEntity} directory={directory} />;
}

const accountColumnsOf = (operatorNames: OperatorNames, keys: ApiResult<ResolutionKeyListResponseBody> | null, directory: NameDirectory, mayWrite: boolean): WorkbenchColumn<CustomerAccountRecord>[] => [
  {
    key: 'customer-party',
    header: '客户',
    // 名称在往来单位册上，账户不抄第二份；册上找不到这家单位时如实说，让人去查是谁登的。
    render: (row) => (
      <div className="min-w-36">
        {row.customerPartyNameKnown ? <p className="font-medium text-idpxyz-text">{row.customerPartyName}</p> : <p className="type-body leading-4 text-idpxyz-textMuted">{partyNameUnknownNote}</p>}
        <p className="mt-0.5 font-mono type-body leading-4 text-idpxyz-textMuted">{row.customerPartyId}</p>
      </div>
    ),
  },
  { key: 'account', header: '账户编码', render: (row) => <span className="font-mono type-body leading-4">{row.accountId}</span> },
  { key: 'contracting-entity', header: '签约公司', render: (row) => <ContractingEntity accountId={row.accountId} keys={keys} directory={directory} /> },
  {
    key: 'status',
    header: '状态',
    render: (row) => (
      <div>
        <StatusPill code={row.status} />
        {row.deactivatedAt ? <p className="mt-0.5 font-mono type-body leading-4 text-idpxyz-textMuted">自 {formatInstant(row.deactivatedAt)}</p> : null}
        {row.deactivationBasis ? <p className="mt-0.5 font-mono type-body leading-4 text-idpxyz-textMuted">{row.deactivationBasis}</p> : null}
      </div>
    ),
  },
  { key: 'effective-from', header: '生效时间', hideWhenDetailOpen: true, render: (row) => <span className="font-mono type-body leading-4">{formatInstant(row.effectiveFrom)}</span> },
  {
    key: 'registered-at',
    header: '登记时间',
    hideWhenDetailOpen: true,
    render: (row) => (
      <div>
        <p className="font-mono type-body leading-4">{formatInstant(row.registeredAt)}</p>
        <p className="mt-0.5 type-body leading-4 text-idpxyz-textMuted" title={row.registeredBy}>
          登记人 {registrantLabel(row.registeredBy, operatorNames)}
        </p>
      </div>
    ),
  },
  ...(mayWrite
    ? [
        {
          key: 'delivery',
          header: '代送授权',
          hideWhenDetailOpen: true,
          render: (row: CustomerAccountRecord) =>
            row.status === 'EFFECTIVE' ? (
              <a className={linkClass} href={newDeliveryHash(row.accountId)} onClick={(e) => e.stopPropagation()}>
                登记代送授权
              </a>
            ) : (
              '—'
            ),
        },
      ]
    : []),
];

/** 客户账户册：一个账户一行。点开一行，右边是这个账户走到哪一步，和「按客户」里点开的是同一张。 */
export function AccountRegister({ reloadKey, search, onSearch, aside, selected, frame, onOpen, onNew }: RegisterProps) {
  const operatorNames = useOperatorNames();
  const keys = useRegisterList(listResolutionKeys).answer;
  const directory = useNameDirectory();
  const mayWrite = useMayWriteRegistry();
  const columns = useMemo(() => accountColumnsOf(operatorNames, keys, directory, mayWrite), [operatorNames, keys, directory, mayWrite]);
  const conditions = { q: useSettledKeyword(search) };
  const { answer, pagination, retry } = useCatalogueCursor('party', conditions, listCustomerAccounts, 'listCustomerAccounts');
  useRetryWhenChanged(reloadKey, retry);
  const accounts = answer?.kind === 'outcome' ? answer.body.accounts : [];
  return (
    <WorkbenchPageTemplate<CustomerAccountRecord>
      title="客户账户"
      viewStateKey="party-contracts:accounts"
      head={(parts) => frame(parts)}
      onRefresh={retry}
      refreshing={answer === null}
      search={{ value: search, onChange: onSearch, placeholder: '搜索客户或账户编码' }}
      columns={columns}
      rows={accounts}
      rowKey={(row) => row.accountId}
      aside={aside}
      selectedKey={selected}
      onSelect={onOpen}
      renderDetail={() => null}
      noMatchText="没有匹配的客户账户"
      onClearFilters={() => onSearch('')}
      pagination={pagination}
      viewState={catalogueViewState(answer, accounts.length, retry, {
        module: moduleInfoById['party-contracts'],
        endpoint: 'GET /commercial-customer-accounts',
        emptyTitle: '还没有登记任何客户账户',
        emptyDescription: `客户下单、对账前，需要先登记客户账户。${entryHint(mayWrite, '')}`,
        emptyAction: mayWrite ? { label: '开首个客户账户', onClick: onNew } : undefined,
        narrowed: catalogueConditionsNarrow(conditions),
      })}
    />
  );
}
