import { useTabViewState } from '../../templates/workspace-view-state';
import { Button } from '@idpxyz/ui-primitives';
import { WorkbenchPageTemplate, useAddressKeyword, type WorkbenchColumn } from '../../templates';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { entryHint } from '../operator-grants';
import { currencyLabel } from '../refdata-names';
import { useMayWriteRegistry } from '../use-operator-grants';
import { listCustomerAccounts, listResolutionKeys, type ResolutionKeyRecord, type ResolutionKeyVersionRecord } from './api';
import { RefLink, useCommercialNameDirectory } from './RefLink';
import { useRegisterList } from './register-list';
import { registrantLabel, registrationLine } from './registrant';
import {
  currentResolutionKey,
  latestResolutionKey,
  pendingResolutionKey,
  requiredBasesText,
  resolutionKeyCreditText,
  resolutionKeyHistory,
  resolutionKeyPeriodText,
  resolutionKeyStanding,
  resolutionKeyVersionLabel,
} from './resolution-key-form';
import { VersionDetailPanel } from './VersionDetailPanel';

const info = moduleInfoById['party-contracts'];

/** 表里与右栏里的一行：哪个账户的哪一版。 */
interface ResolutionKeyRow {
  record: ResolutionKeyRecord;
  version: ResolutionKeyVersionRecord;
}

/**
 * 「接单依据」签：每个客户账户一行，列此刻在用的那一版；右栏看这一版的全部内容与各版历史，改就是在最新一版上登新的一版。行存在委托
 * 那一侧，登记口挂在商业这一侧。读口不分页（行数随账户数），检索在本地对整本做。名称从各自的册转写，转不出就只显编号。
 */
export function ResolutionKeysWorkbench({ onRegister }: { onRegister: (accountId?: string) => void }) {
  const mayWrite = useMayWriteRegistry();
  const [search, setSearch] = useAddressKeyword();
  const { answer, retry, pending } = useRegisterList(listResolutionKeys);
  const accounts = useRegisterList(listCustomerAccounts).answer;
  const directory = useCommercialNameDirectory();
  const operatorNames = useOperatorNames();
  const [selectedAccount, setSelectedAccount] = useTabViewState<string | null>('ResolutionKeysWorkbench.selectedAccount', null);
  // 右栏里看的是哪一版；换一行就回到那个账户在用的一版。
  const [shownVersion, setShownVersion] = useTabViewState<number | null>('ResolutionKeysWorkbench.shownVersion', null);
  const select = (account: string | null) => {
    setSelectedAccount(account);
    setShownVersion(null);
  };

  const accountNames = new Map(
    accounts?.kind === 'outcome'
      ? accounts.body.accounts.flatMap((row) => (row.customerPartyNameKnown && row.customerPartyName ? [[row.accountId, row.customerPartyName] as const] : []))
      : [],
  );
  const keys = answer?.kind === 'outcome' ? answer.body.keys : [];
  const needle = search.trim().toLowerCase();
  const rows = keys.flatMap((record): ResolutionKeyRow[] => {
    const version = currentResolutionKey(record) ?? latestResolutionKey(record);
    if (version === null) return [];
    const searched = [
      record.customerAccountId,
      accountNames.get(record.customerAccountId) ?? '',
      version.legalEntity,
      directory.legalEntities.get(version.legalEntity) ?? '',
      version.scope,
      directory.scopes.get(version.scope) ?? '',
    ];
    return needle === '' || searched.some((text) => text.toLowerCase().includes(needle)) ? [{ record, version }] : [];
  });

  const named = (name: string | undefined, id: string) => (
    <div className="min-w-36">
      {name ? <p className="font-medium text-idpxyz-text">{name}</p> : null}
      <p className={`font-mono type-body leading-4 ${name ? 'mt-0.5 text-idpxyz-textMuted' : 'text-idpxyz-text'}`}>{id}</p>
    </div>
  );
  const registered = (version: ResolutionKeyVersionRecord) => registrationLine(version.registeredBy, formatInstant(version.registeredAt), operatorNames);

  const columns: WorkbenchColumn<ResolutionKeyRow>[] = [
    { key: 'account', header: '客户账户', render: ({ record }) => named(accountNames.get(record.customerAccountId), record.customerAccountId) },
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
    { key: 'scope', header: '商业范围', render: ({ version }) => named(directory.scopes.get(version.scope), version.scope) },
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

  return (
    <WorkbenchPageTemplate<ResolutionKeyRow>
      title="接单依据"
      viewStateKey="party-contracts:keys"
      subtitle="接每个客户账户的委托时，按哪家公司主体、哪个范围、哪几种依据去找合同和规则；改就是登新的一版"
      onRefresh={retry}
      refreshing={pending}
      primaryAction={
        mayWrite ? (
          <Button variant="default" className={primaryActionClass} onClick={() => onRegister()}>
            登记接单依据
          </Button>
        ) : undefined
      }
      search={{ value: search, onChange: setSearch, placeholder: '搜索客户、账户或公司主体' }}
      columns={columns}
      rows={rows}
      rowKey={({ record }) => record.customerAccountId}
      selectedKey={selectedAccount}
      onSelect={select}
      noMatchText="没有匹配的客户账户"
      onClearFilters={() => setSearch('')}
      renderDetail={(account) => {
        const row = rows.find(({ record }) => record.customerAccountId === account);
        if (!row) return null;
        const version = row.record.versions.find((candidate) => candidate.version === shownVersion) ?? row.version;
        const name = accountNames.get(account);
        return (
          <VersionDetailPanel<ResolutionKeyRow>
            row={{ record: row.record, version }}
            columns={columns.filter((column) => column.key !== 'account' && column.key !== 'version')}
            title={(shown) => ({ objectId: shown.record.customerAccountId, version: resolutionKeyVersionLabel(shown.version.version) })}
            subtitle={() => (name ? `${name} 的接单依据` : '接单依据')}
            status={(shown) => resolutionKeyStanding(shown.record, shown.version)}
            history={(shown) => resolutionKeyHistory(shown.record, registered)}
            currentVersion={(shown) => String(shown.version.version)}
            onSelectVersion={(next) => setShownVersion(Number(next))}
            readOnly={!mayWrite}
            actions={() => (
              <Button variant="outline" size="sm" className="type-body" onClick={() => onRegister(account)}>
                修改
              </Button>
            )}
            onClose={() => select(null)}
          />
        );
      }}
      viewState={catalogueViewState(answer, keys.length, retry, {
        module: info,
        endpoint: 'GET /commercial-resolution-keys',
        emptyTitle: '还没有给任何客户账户登记接单依据',
        emptyDescription: `登记接单依据后，系统才能受理该客户账户的委托。${entryHint(mayWrite, '')}`,
        emptyAction: mayWrite ? { label: '登记首条接单依据', onClick: () => onRegister() } : undefined,
        narrowed: needle !== '',
      })}
    />
  );
}
