import { Copy } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { operatorLabel } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { countryLabel } from '../refdata-names';
import { formatInstant } from '../moment';
import type { BusinessPartyRecord as Party } from './api';
import { CompanyLogoMark } from './CompanyLogoMark';
import { useCopyToClipboard } from './detail-primitives';
import { BusinessPartyTypeTags } from './BusinessPartyHeaderParts';
import { businessPartyTypeLabel, partyIsOurCompany, partyRolesOf } from './business-party-list';
import { partyContactCellOf } from './business-parties-workbench';
import { identityStatusLabels, labelOf, partyRoleLabels, serviceCategoriesText } from './presentation';
import { maintenanceLines, relationshipLines } from './party-directory';
import type { PartyWorkbenchColumn } from './PartyWorkbench';

const sub = 'block truncate type-caption leading-4 text-idpxyz-breadcrumb';
function CopyValue({ label, value }: { label: string; value: string }) {
  const copy = useCopyToClipboard();
  const title = '复制' + label + ' ' + value;
  return <button type="button" className="inline-flex max-w-full shrink-0 items-center gap-1 font-mono hover:text-idpxyz-accent"
    title={title} aria-label={title} onClick={event => { event.stopPropagation(); copy(label, value); }}>
    <span className="truncate">{value}</span><Copy className="h-3 w-3 shrink-0 text-idpxyz-breadcrumb" aria-hidden />
  </button>;
}

function nameLine(r: Party) { return [r.partyName, r.directory?.commonName, r.partyId].filter(Boolean).join(' · '); }
function pending(r: Party) {
  const labels = r.directory?.pendingRoles.map(role => labelOf(partyRoleLabels, role));
  return labels?.length ? labels.join('、') + '待确认' : '';
}
function location(r: Party) {
  const country = r.directory?.country ?? r.registrationCountry;
  return country ? countryLabel(country) : '';
}
function contact(r: Party) {
  const c = partyContactCellOf(r);
  return c ? c.name + (c.others ? ' 另 ' + c.others + ' 位' : '') : '';
}
function date(value?: string) { return value ? formatInstant(value, { precision: 'day' }) : ''; }
function instant(value?: string) { return value ? formatInstant(value, { precision: 'minute' }) : ''; }

type Column = PartyWorkbenchColumn<Party>;
function optional(key: string, header: string, text: (r: Party) => string | undefined, width = 175, sortKey?: string): Column {
  return { key, header, width, sortKey, defaultHidden: true, csvText: r => text(r) ?? '',
    render: r => <span className="block truncate" title={text(r)}>{text(r) || '—'}</span> };
}

export function useDirectoryColumns(): Column[] {
  const names = useOperatorNames();
  return [
    { key: 'party', header: '单位', width: 294, narrowWidth: 232, sortKey: 'name', csvText: nameLine,
      render: r => <div className="flex min-w-0 items-center gap-2">
        <CompanyLogoMark logo={r.directory?.logo} name={r.partyName} />
        <div className="min-w-0" title={nameLine(r)}>
          <div className="truncate type-section leading-5 text-idpxyz-textBright">{r.partyName}</div>
          <div className="flex items-center gap-1 type-caption leading-4 text-idpxyz-breadcrumb">
            {r.directory?.commonName && <><span className="truncate">{r.directory.commonName}</span>·</>}
            <CopyValue value={r.partyId} label="单位编码" />
          </div>
        </div>
      </div> },
    { key: 'registration', header: '注册地与注册号', width: 184, minListWidth: 825,
      csvText: r => [location(r), ...r.directory?.numbers ?? []].filter(Boolean).join(' · '),
      render: r => <div className="min-w-0">
        {r.directory?.numbers.map(n => <div key={n}><CopyValue label="注册号" value={n} /></div>)}
        <span className={sub}>{location(r) || '—'}</span>
      </div> },
    { key: 'type', header: '业务角色', width: 136, narrowWidth: 112,
      csvText: r => [businessPartyTypeLabel(partyIsOurCompany(r), partyRolesOf(r)), pending(r)].filter(Boolean).join(' · '),
      render: r => <div><BusinessPartyTypeTags ours={partyIsOurCompany(r)} roles={partyRolesOf(r)} />
        {pending(r) && <span className={sub} title={pending(r)}>{pending(r)}</span>}</div> },
    { key: 'contact', header: '主要联系人', width: 150, narrowWidth: 125, minListWidth: 960, csvText: contact,
      render: r => <div className="min-w-0">
        <div className="truncate" title={contact(r)}>{r.leadContact?.name ?? '—'}
          {r.contactCount > 1 && <span className="ml-1 type-caption text-idpxyz-breadcrumb">另 {r.contactCount - 1} 位</span>}
        </div>
        <span className={sub} title={partyContactCellOf(r)?.reach}>{partyContactCellOf(r)?.reach}</span>
      </div> },
    { key: 'relationships', header: '合作关系', width: 120, narrowWidth: 102, csvText: r => relationshipLines(r).join(' · '),
      render: r => <div>{relationshipLines(r).map((v,i) => <span key={v} className={i ? sub : 'block'}>{v}</span>)}</div> },
    { key: 'status', header: '单位状态', width: 102, narrowWidth: 96, csvText: r => labelOf(identityStatusLabels, r.status),
      render: r => <div><StatusPill code={r.status} />
        {(r.deactivatedAt || r.status === 'REGISTERED') && <span className={sub}>{date(r.deactivatedAt ?? r.effectiveFrom)}</span>}</div> },
    { key: 'maintenance', header: '资料维护', width: 122, narrowWidth: 106, minListWidth: 690,
      csvText: r => maintenanceLines(r).join(' · ') || '暂无提醒',
      render: r => maintenanceLines(r).length
        ? <div>{maintenanceLines(r).map(line => <div key={line} className="flex items-center gap-1">
          <span aria-hidden className={'h-1.5 w-1.5 rounded-full ' + (line === '已过期' ? 'bg-red-500' : 'bg-amber-500')} />{line}</div>)}</div>
        : <span className="text-idpxyz-breadcrumb">暂无提醒</span> },
    optional('english', '英文名称', r => r.directory?.englishName, 260),
    optional('services', '服务类型', r => serviceCategoriesText(r.serviceCategories)),
    optional('city', '注册城市', r => r.directory?.city),
    optional('phone', '联系电话', r => r.leadContact?.phone),
    optional('email', '电子邮箱', r => r.leadContact?.email, 230),
    optional('partners', '主要合作公司', r => r.directory?.partners.join('、'), 240),
    optional('accounts', '客户账户数量', r => r.directory?.customerAccounts.toString(), 135),
    optional('agreements', '供应商协议数量', r => r.directory?.supplierAgreements.toString(), 148),
    optional('external', '外部系统编码', r => r.externalReferences?.map(x => x.system + ' · ' + x.code).join('、')),
    optional('effective-from', '生效日期', r => date(r.effectiveFrom), 135, 'effective-from'),
    optional('registered-at', '登记时间', r => instant(r.registeredAt), 198, 'registered-at'),
    optional('last-change', '最近更新时间', r => instant(r.directory?.lastChangedAt), 198),
    optional('operator', '最近操作人', r => operatorLabel(r.directory?.lastChangedBy, names) ?? ''),
  ];
}
