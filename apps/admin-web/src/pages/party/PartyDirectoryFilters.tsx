import { useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@idpxyz/ui-primitives';
import { usePersonalStorage } from '../../shell/view-scope';
import { safeViewText, viewValue } from '../../templates/view-memory';
import type { WorkbenchSort } from '../../templates';
import { useRefdataNames } from '../use-refdata-names';
import type { BusinessPartyRecord } from './api';
import type { BusinessPartyServiceFilter, BusinessPartyStatusFilter, BusinessPartyTypeFilter } from './business-party-list';
import type { PartyServiceOption, PartyStatusOption, PartyTypeChip } from './business-parties-workbench';
import { filterSelectClass } from './detail-primitives';
import { directorySorts, emptyDirectoryFilters, maintenanceNames, relationshipNames, type DirectoryFilters } from './party-directory';

interface DirectoryView {
  type: BusinessPartyTypeFilter;
  status: BusinessPartyStatusFilter;
  service: BusinessPartyServiceFilter;
  extra: DirectoryFilters;
  sort: WorkbenchSort;
}
interface Props {
  value: DirectoryView;
  apply: (value: DirectoryView) => void;
  companies: readonly BusinessPartyRecord[] | null;
  roles: PartyTypeChip[] | null;
  statuses: PartyStatusOption[];
  services: PartyServiceOption[] | null;
}

const viewKey = 'business-parties:favorite:v1';
function restore(text: string | null): DirectoryView | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    return [v.type, v.status, v.service].every(safeViewText) && viewValue('business-parties.filter', v.extra)
      && viewValue('business-parties.sort', v.sort) && Object.keys(directorySorts).includes(v.sort.key) ? v : null;
  } catch { return null; }
}
function count(label: string, n: number | null) { return n === null ? label : label + '（' + n + '）'; }
function choices(values: Record<string, string>) {
  return Object.entries(values).map(([value, label]) => <option key={value} value={value}>{label}</option>);
}

export function PartyDirectoryFilters({ value, apply, companies, roles, statuses, services }: Props) {
  const storage = usePersonalStorage();
  const { countries } = useRefdataNames();
  const [draft, setDraft] = useState<DirectoryView | null>(null);
  const d = draft ?? value;
  const f = d.extra;
  const extraCount = Object.keys(f).filter(k => k !== 'relationship' && value.extra[k as keyof DirectoryFilters]).length + Number(value.service !== 'ALL');
  const input = (key: keyof DirectoryFilters) => ({
    value: f[key], className: filterSelectClass + ' w-full mt-1',
    onChange: (e: {target: {value: string}}) => setDraft({ ...d, extra: { ...f, [key]: e.target.value } }),
  });
  const invalid = (f.effectiveUntil && f.effectiveSince > f.effectiveUntil) || (f.registeredUntil && f.registeredSince > f.registeredUntil);
  const saved = draft && restore(storage.getItem(viewKey));
  const [notice, setNotice] = useState('');
  return <>
    <select className={filterSelectClass} aria-label="业务角色" value={value.type}
      onChange={e => apply({ ...value, type: e.target.value as BusinessPartyTypeFilter })}>
      {roles?.map(c => <option key={c.type} value={c.type} disabled={c.disabled}>{count(c.type === 'ALL' ? '全部角色' : c.label, c.count)}</option>)}
    </select>
    <select className={filterSelectClass} aria-label="单位状态" value={value.status}
      onChange={e => apply({ ...value, status: e.target.value as BusinessPartyStatusFilter })}>
      {statuses.map(s => <option key={s.value} value={s.value}>{count(s.value === 'ALL' ? '全部状态' : s.label, s.count)}</option>)}
    </select>
    <select className={filterSelectClass} aria-label="合作关系" value={value.extra.relationship}
      onChange={e => apply({ ...value, extra: { ...value.extra, relationship: e.target.value } })}>
      <option value="">全部关系</option>{choices(relationshipNames)}
    </select>
    <select className={filterSelectClass} aria-label="名录排序" value={value.sort.key + '/' + value.sort.dir}
      onChange={e => { const [key, dir] = e.target.value.split('/'); apply({ ...value, sort: { key, dir: dir === '1' ? 1 : -1 } }); }}>
      {Object.entries(directorySorts).flatMap(([key, label]) => [-1, 1].map(dir =>
        <option key={key + dir} value={key + '/' + dir}>{label}{dir === 1 ? ' ↑' : ' ↓'}</option>))}
    </select>
    <Button size="sm" variant="outline" onClick={() => { setNotice(''); setDraft(value); }}>
      <SlidersHorizontal className="mr-1 h-3.5 w-3.5" aria-hidden />更多筛选{extraCount > 0 && ' (' + extraCount + ')'}
    </Button>
    <Dialog open={!!draft} onOpenChange={open => { if (!open) setDraft(null); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader><DialogTitle>更多筛选</DialogTitle>
          <DialogDescription>保存常用视图会记住筛选条件和排序，搜索词与勾选记录不保存。</DialogDescription></DialogHeader>
        <DialogBody>
          <div className="grid grid-cols-2 gap-4 type-body">
            <label>注册国家或地区<select {...input('registrationCountry')}><option value="">全部</option>
              {Array.from(countries, ([code,name]) => <option key={code} value={code}>{name}（{code}）</option>)}
              {f.registrationCountry && !countries.has(f.registrationCountry) && <option>{f.registrationCountry}</option>}
            </select></label>
            <label>服务类型<select className={filterSelectClass + ' mt-1 w-full'} value={d.service}
              onChange={e => setDraft({ ...d, service: e.target.value as BusinessPartyServiceFilter })}>
              {services?.map(s => <option key={s.value} value={s.value}>{s.label}</option>) ?? <option value="ALL">全部</option>}
            </select></label>
            <label>合作的我方公司<select {...input('companyPartyId')}><option value="">全部</option>
              {companies?.map(c => <option key={c.partyId} value={c.partyId}>{c.directory?.commonName || c.partyName} · {c.partyId}</option>)}
              {f.companyPartyId && !companies?.some(c => c.partyId === f.companyPartyId) && <option>{f.companyPartyId}</option>}
            </select></label>
            <label>联系人<select {...input('hasContact')}><option value="">全部</option><option value="true">有联系人</option><option value="false">无联系人</option></select></label>
            <label className="col-span-2">资料维护<select {...input('maintenance')}><option value="">全部</option>{choices(maintenanceNames)}</select></label>
            <label>生效日期从<input type="date" {...input('effectiveSince')} /></label>
            <label>生效日期至<input type="date" {...input('effectiveUntil')} /></label>
            <label>登记日期从<input type="date" {...input('registeredSince')} /></label>
            <label>登记日期至<input type="date" {...input('registeredUntil')} /></label>
          </div>
          {invalid && <p role="alert" className="mt-2 type-body text-red-600">结束日期不能早于开始日期</p>}
          <p role="status" className="mt-2 type-caption text-idpxyz-breadcrumb">{notice}</p>
        </DialogBody>
        <DialogFooter>
          {saved && <Button variant="ghost" onClick={() => { apply(saved); setDraft(null); }}>载入常用视图</Button>}
          <Button variant="ghost" disabled={!!invalid} onClick={() => {
            storage.setItem(viewKey, JSON.stringify(d));
            setNotice(storage.getItem(viewKey) === JSON.stringify(d) ? '已保存常用视图' : '当前浏览器无法保存视图');
          }}>保存常用视图</Button>
          <Button variant="ghost" onClick={() => setDraft({ ...d, extra: { ...emptyDirectoryFilters, relationship: f.relationship }, service: 'ALL' })}>重置更多筛选</Button>
          <Button disabled={!!invalid} onClick={() => { apply(d); setDraft(null); }}>应用筛选</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
