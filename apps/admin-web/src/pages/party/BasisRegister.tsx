import { useMemo } from 'react';
import { moduleInfoById } from '../../navigation';
import { useRetryWhenChanged } from '../../query/answers';
import { WorkbenchPageTemplate, type WorkbenchColumn } from '../../templates';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { useOperatorNames } from '../operator-access/use-operator-names';
import type { OperatorNames } from '../operator-access/operator-names';
import { entryHint } from '../operator-grants';
import { currencyLabel } from '../refdata-names';
import { useMayWriteRegistry } from '../use-operator-grants';
import { listResolutionKeys, type ResolutionKeyRecord, type ResolutionKeyVersionRecord } from './api';
import type { RegisterProps } from './ContractRegister';
import type { NameDirectory } from './ref-links';
import { RefLink } from './RefLink';
import { useRegisterList } from './register-list';
import { registrantLabel, registrationLine } from './registrant';
import {
  currentResolutionKey,
  latestResolutionKey,
  pendingResolutionKey,
  requiredBasesText,
  resolutionKeyCreditText,
  resolutionKeyPeriodText,
  resolutionKeyVersionLabel,
} from './resolution-key-form';

/** 表里与右栏里的一行：哪个账户的哪一版。 */
export interface BasisRow {
  record: ResolutionKeyRecord;
  version: ResolutionKeyVersionRecord;
}

/** 列表与右栏共用的列。名称从各自的册转写，转不出就只显编号。 */
export function basisColumnsOf({ customerOf, directory, operatorNames }: { customerOf: (accountId: string) => string | undefined; directory: NameDirectory; operatorNames: OperatorNames }): WorkbenchColumn<BasisRow>[] {
  const named = (name: string | undefined, id: string) => (
    <div className="min-w-36">
      {name ? <p className="font-medium text-idpxyz-text">{name}</p> : null}
      <p className={`font-mono type-body leading-4 ${name ? 'mt-0.5 text-idpxyz-textMuted' : 'text-idpxyz-text'}`}>{id}</p>
    </div>
  );
  const registered = (version: ResolutionKeyVersionRecord) => registrationLine(version.registeredBy, formatInstant(version.registeredAt), operatorNames);

  return [
    { key: 'account', header: '客户账户', render: ({ record }) => named(customerOf(record.customerAccountId), record.customerAccountId) },
    {
      key: 'version',
      header: '版本',
      render: ({ record, version }) => {
        const next = version.version === record.currentVersion ? pendingResolutionKey(record) : null;
        return (
          <div className={next ? 'min-w-32' : 'whitespace-nowrap'}>
            <p className="text-idpxyz-text">{resolutionKeyVersionLabel(version.version)}</p>
            {next?.effectiveFrom ? (
              <p className="mt-0.5 type-body leading-4 text-idpxyz-textMuted">
                {formatInstant(next.effectiveFrom)} 起换{resolutionKeyVersionLabel(next.version)}
              </p>
            ) : null}
          </div>
        );
      },
    },
    {
      key: 'legal-entity',
      header: '公司主体',
      render: ({ version }) => (
        <div className="min-w-44">
          <RefLink kind="legal-entity" id={version.legalEntity} directory={directory} />
        </div>
      ),
    },
    { key: 'scope', header: '业务范围', render: ({ version }) => named(directory.scopes.get(version.scope), version.scope) },
    {
      key: 'bases',
      header: '要找齐的依据',
      hideWhenDetailOpen: true,
      render: ({ version }) => <span className="block min-w-48">{requiredBasesText(version.requiredBases)}</span>,
    },
    {
      key: 'settlement',
      header: '怎么找结算政策',
      hideWhenDetailOpen: true,
      render: ({ version }) =>
        version.settlement ? (
          <div className="min-w-40">
            <RefLink kind="party" id={version.settlement.counterparty} directory={directory} />
            <p className="mt-0.5 type-body leading-4 text-idpxyz-textMuted">
              <span className="font-mono">{version.settlement.chargeScope}</span> · {currencyLabel(version.settlement.currency)}
            </p>
          </div>
        ) : (
          <span className="text-idpxyz-textMuted">不看结算政策</span>
        ),
    },
    { key: 'credit', header: '怎么找信用政策', detailOnly: true, render: ({ version }) => resolutionKeyCreditText(version) },
    { key: 'period', header: '管哪些委托', detailOnly: true, render: ({ record, version }) => resolutionKeyPeriodText(record, version) },
    {
      key: 'registered',
      header: '登记时间',
      hideWhenDetailOpen: true,
      tableOnly: true,
      render: ({ version }) => (
        <div className="min-w-40">
          <p className="font-mono type-body leading-4">{formatInstant(version.registeredAt)}</p>
          <p className="mt-0.5 type-body leading-4 text-idpxyz-textMuted" title={version.registeredBy}>
            登记人 {registrantLabel(version.registeredBy, operatorNames)}
          </p>
        </div>
      ),
    },
    { key: 'registration', header: '登记', detailOnly: true, render: ({ version }) => registered(version) },
  ];
}

/** 接单依据册：每个客户账户一行，列此刻在用的那一版。读口不分页，检索在本地对整本做。 */
export function BasisRegister({ reloadKey, search, onSearch, aside, selected, frame, onOpen, onNew, customerOf, directory }: RegisterProps & { customerOf: (accountId: string) => string | undefined; directory: NameDirectory }) {
  const mayWrite = useMayWriteRegistry();
  const { answer, retry } = useRegisterList(listResolutionKeys);
  useRetryWhenChanged(reloadKey, retry);
  const operatorNames = useOperatorNames();
  const columns = useMemo(() => basisColumnsOf({ customerOf, directory, operatorNames }), [customerOf, directory, operatorNames]);
  const keys = answer?.kind === 'outcome' ? answer.body.keys : [];
  const needle = search.trim().toLowerCase();
  const rows = keys.flatMap((record): BasisRow[] => {
    const version = currentResolutionKey(record) ?? latestResolutionKey(record);
    if (version === null) return [];
    const searched = [record.customerAccountId, customerOf(record.customerAccountId) ?? '', version.legalEntity, directory.legalEntities.get(version.legalEntity) ?? '', version.scope, directory.scopes.get(version.scope) ?? ''];
    return needle === '' || searched.some((text) => text.toLowerCase().includes(needle)) ? [{ record, version }] : [];
  });
  return (
    <WorkbenchPageTemplate<BasisRow>
      title="接单依据"
      viewStateKey="party-contracts:keys"
      head={(parts) => frame(parts)}
      onRefresh={retry}
      refreshing={answer === null}
      search={{ value: search, onChange: onSearch, placeholder: '搜索客户、账户或公司主体' }}
      columns={columns}
      rows={rows}
      rowKey={({ record }) => record.customerAccountId}
      aside={aside}
      selectedKey={selected}
      onSelect={onOpen}
      renderDetail={() => null}
      noMatchText="没有匹配的客户账户"
      onClearFilters={() => onSearch('')}
      viewState={catalogueViewState(answer, keys.length, retry, {
        module: moduleInfoById['party-contracts'],
        endpoint: 'GET /commercial-resolution-keys',
        emptyTitle: '还没有给任何客户账户登记接单依据',
        emptyDescription: `登记接单依据后，系统才能受理该客户账户的委托。${entryHint(mayWrite, '')}`,
        emptyAction: mayWrite ? { label: '登首条接单依据', onClick: onNew } : undefined,
        narrowed: needle !== '',
      })}
    />
  );
}
