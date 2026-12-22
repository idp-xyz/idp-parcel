// 层级里的列：自己的四列放前面，单位资料上的各列跟在后面、默认收着，都进「列设置」。
import { useMemo, useState, type ReactNode } from 'react';
import { Copy } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { usePersonalStorage } from '../../shell/view-scope';
import { readPreferences, type Preferences } from '../../templates/table/preferences';
import { formatInstant } from '../moment';
import { operatorLabel } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { countryLabel } from '../refdata-names';
import type { BusinessPartyRecord } from './api';
import { businessPartyTypeLabel, partyIsOurCompany, partyRolesOf } from './business-party-list';
import { BusinessPartyTypeTags } from './BusinessPartyHeaderParts';
import { useCopyToClipboard } from './detail-primitives';
import { maintenanceLines, relationshipLines } from './party-directory';
import { identityStatusLabels, labelOf, partyRoleLabels, serviceCategoriesText } from './presentation';

export interface Column {
  key: string;
  header: string;
  width: number;
  /** 左栏窄过这个数就先收起来。 */
  minListWidth?: number;
  defaultHidden?: boolean;
  hint?: string;
  csvText?: (row: BusinessPartyRecord) => string;
  render?: (row: BusinessPartyRecord) => ReactNode;
}
const own: Column[] = [
  { key: 'scope', header: '合作范围', width: 190, minListWidth: 720 },
  { key: 'period', header: '合作有效期', width: 142, minListWidth: 1130, hint: '有好几段时显示最早到期的一段' },
  { key: 'lead', header: '日常联系人', width: 156, minListWidth: 960 },
  { key: 'ready', header: '准备情况', width: 150, minListWidth: 480, hint: '客户：建档、合作、客户账户、客户合同、接单依据\n供应商：建档、合作、供应商协议；持有渠道账号的另看使用授权' },
];

const sub = 'block truncate type-caption leading-4 text-idpxyz-breadcrumb';
function CopyValue({ value }: { value: string }) {
  const copy = useCopyToClipboard();
  const title = '复制注册号 ' + value;
  return (
    <button
      type="button"
      tabIndex={-1}
      className="inline-flex max-w-full shrink-0 items-center gap-1 font-mono hover:text-idpxyz-accent"
      title={title}
      aria-label={title}
      onClick={(event) => {
        event.stopPropagation();
        copy('注册号', value);
      }}
    >
      <span className="truncate">{value}</span>
      <Copy className="h-3 w-3 shrink-0 text-idpxyz-breadcrumb" aria-hidden />
    </button>
  );
}
const pending = (row: BusinessPartyRecord) => {
  const labels = row.directory?.pendingRoles.map((role) => labelOf(partyRoleLabels, role));
  return labels?.length ? labels.join('、') + '待确认' : '';
};
const country = (row: BusinessPartyRecord) => {
  const code = row.directory?.country ?? row.registrationCountry;
  return code ? countryLabel(code) : '';
};
const day = (value?: string) => (value ? formatInstant(value, { precision: 'day' }) : '');
const minute = (value?: string) => (value ? formatInstant(value, { precision: 'minute' }) : '');
const plain = (key: string, header: string, text: (row: BusinessPartyRecord) => string | undefined, width = 175): Column => ({
  key,
  header,
  width,
  csvText: (row) => text(row) ?? '',
  render: (row) => (
    <span className="block truncate" title={text(row)}>
      {text(row) || '—'}
    </span>
  ),
});
const directoryColumns = (names: ReturnType<typeof useOperatorNames>): Column[] => [
  {
    key: 'registration',
    header: '注册地与注册号',
    width: 184,
    csvText: (row) => [country(row), ...(row.directory?.numbers ?? [])].filter(Boolean).join(' · '),
    render: (row) => (
      <div className="min-w-0">
        {row.directory?.numbers.map((n) => (
          <div key={n}>
            <CopyValue value={n} />
          </div>
        ))}
        <span className={sub}>{country(row) || '—'}</span>
      </div>
    ),
  },
  {
    key: 'type',
    header: '业务角色',
    width: 136,
    csvText: (row) => [businessPartyTypeLabel(partyIsOurCompany(row), partyRolesOf(row)), pending(row)].filter(Boolean).join(' · '),
    render: (row) => (
      <div>
        <BusinessPartyTypeTags ours={partyIsOurCompany(row)} roles={partyRolesOf(row)} />
        {pending(row) ? (
          <span className={sub} title={pending(row)}>
            {pending(row)}
          </span>
        ) : null}
      </div>
    ),
  },
  {
    key: 'relationships',
    header: '合作关系',
    width: 120,
    csvText: (row) => relationshipLines(row).join(' · '),
    render: (row) => (
      <div>
        {relationshipLines(row).map((line, at) => (
          <span key={line} className={at ? sub : 'block'}>
            {line}
          </span>
        ))}
      </div>
    ),
  },
  {
    key: 'status',
    header: '单位状态',
    width: 102,
    csvText: (row) => labelOf(identityStatusLabels, row.status),
    render: (row) => (
      <div>
        <StatusPill code={row.status} />
        {row.deactivatedAt || row.status === 'REGISTERED' ? <span className={sub}>{day(row.deactivatedAt ?? row.effectiveFrom)}</span> : null}
      </div>
    ),
  },
  {
    key: 'maintenance',
    header: '资料维护',
    width: 122,
    csvText: (row) => maintenanceLines(row).join(' · ') || '暂无提醒',
    render: (row) =>
      maintenanceLines(row).length ? (
        <div>
          {maintenanceLines(row).map((line) => (
            <div key={line} className="flex items-center gap-1">
              <span aria-hidden className={'h-1.5 w-1.5 rounded-full ' + (line === '已过期' ? 'bg-red-500' : 'bg-amber-500')} />
              {line}
            </div>
          ))}
        </div>
      ) : (
        <span className="text-idpxyz-breadcrumb">暂无提醒</span>
      ),
  },
  plain('english', '英文名称', (row) => row.directory?.englishName, 260),
  plain('services', '服务类型', (row) => serviceCategoriesText(row.serviceCategories)),
  plain('city', '注册城市', (row) => row.directory?.city),
  plain('phone', '联系电话', (row) => row.leadContact?.phone),
  plain('email', '电子邮箱', (row) => row.leadContact?.email, 230),
  plain('partners', '主要合作公司', (row) => row.directory?.partners.join('、'), 240),
  plain('accounts', '客户账户数量', (row) => row.directory?.customerAccounts.toString(), 135),
  plain('agreements', '供应商协议数量', (row) => row.directory?.supplierAgreements.toString(), 148),
  plain('external', '外部系统编码', (row) => row.externalReferences?.map((x) => x.system + ' · ' + x.code).join('、')),
  plain('effective-from', '生效日期', (row) => day(row.effectiveFrom), 135),
  plain('registered-at', '登记时间', (row) => minute(row.registeredAt), 198),
  plain('last-change', '最近更新时间', (row) => minute(row.directory?.lastChangedAt), 198),
  plain('operator', '最近操作人', (row) => operatorLabel(row.directory?.lastChangedBy, names) ?? ''),
];
const storageKey = 'business-parties:tree-columns:v1';

export function useTreeColumns(listWidth: number) {
  const names = useOperatorNames();
  const storage = usePersonalStorage();
  const all = useMemo(() => [...own, ...directoryColumns(names).map((c): Column => ({ ...c, defaultHidden: true }))], [names]);
  const ids = all.map((c) => c.key);
  const hidden = new Set(all.filter((c) => c.defaultHidden).map((c) => c.key));
  const [raw, setRaw] = useState(() => storage.getItem(storageKey));
  const current = readPreferences(raw, ids, undefined, hidden);
  const defaults = readPreferences(null, ids, undefined, hidden);
  const collapsed = new Set(all.filter((c) => c.minListWidth && listWidth > 0 && listWidth < c.minListWidth).map((c) => c.key));
  const byKey = new Map(all.map((c) => [c.key, c]));
  const chosen = current.columns.filter((c) => !c.hidden);
  // 固定在左、固定在右的先后归位，其余照人排的次序。
  const placed = [...chosen.filter((c) => c.pin === 'left'), ...chosen.filter((c) => !c.pin), ...chosen.filter((c) => c.pin === 'right')];
  const shown = placed.filter((c) => !collapsed.has(c.id)).map((c): Column => ({ ...byKey.get(c.id)!, width: c.width ?? byKey.get(c.id)!.width }));
  return {
    columns: shown,
    /** 导出照人选的列，不因为左栏此刻窄就少几列。 */
    exported: placed.map((c) => byKey.get(c.id)!),
    settings: {
      current,
      defaults,
      labels: new Map(all.map((c) => [c.key, c.header])),
      collapsed,
      save: (next: Preferences) => {
        const text = JSON.stringify(next);
        storage.setItem(storageKey, text);
        setRaw(text);
      },
    },
  };
}
