// 「筛选」一个按钮收齐全部条件、排序和常用视图；已用的条件在下面逐个写出来，点叉去掉。
import { useState } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { filterSelectClass } from './detail-primitives';
import { directorySorts, emptyDirectoryFilters, maintenanceNames, relationshipNames, type DirectoryFilters } from './party-directory';
import { identityStatusLabels, labelOf, partyServiceCategoryLabels } from './presentation';
import { useRefdataNames } from '../use-refdata-names';
import { usePersonalStorage } from '../../shell/view-scope';
import { outline } from './party-workspace-parts';
import { defaultSort, deliveringRole, formRoles, noConditions, noFilter, roleName, shownOf, type Book, type Conditions, type Filter, type Sort } from './party-network';

export interface View extends Conditions {
  sort: Sort;
}
const viewKey = 'business-parties:favorite:v2';
const sortNames: Record<string, string> = { ...directorySorts, name: '单位名称', end: '合作到期日', ready: '准备情况' };
const contactNames: Record<string, string> = { true: '有联系人', false: '没有联系人' };
const roleFilters: Record<string, string> = { ...Object.fromEntries(formRoles.map((r) => [r, roleName(r)])), [deliveringRole]: roleName(deliveringRole), OURS: '我方公司', NONE: '没有担任角色' };

function restore(text: string | null): View | null {
  try {
    const v = JSON.parse(text ?? 'null') as View | null;
    return v && typeof v.type === 'string' && v.extra && Object.keys(emptyDirectoryFilters).every((k) => typeof v.extra[k as keyof DirectoryFilters] === 'string') && v.sort.key in sortNames ? v : null;
  } catch {
    return null;
  }
}
const setCount = (v: Conditions) => [v.type, v.status, v.service, ...Object.values(v.extra)].filter(Boolean).length;

export function FilterButton({ book, value, onApply }: { book: Book | null; value: View; onApply: (next: View) => void }) {
  const storage = usePersonalStorage();
  const { countries } = useRefdataNames();
  const [draft, setDraft] = useState<View | null>(null);
  const [notice, setNotice] = useState('');
  const d = draft ?? value;
  const f = d.extra;
  const used = setCount(value);
  const saved = draft && restore(storage.getItem(viewKey));
  const invalid = (f.effectiveUntil && f.effectiveSince > f.effectiveUntil) || (f.registeredUntil && f.registeredSince > f.registeredUntil);
  // 每个选项后面写选了它会剩几家，别的条件照这张表单里此刻选着的算。
  const counted = (change: Partial<Filter>) => {
    const { units, links } = shownOf(book!, { ...noFilter, ...d, ...change });
    return units.length + links.length;
  };
  const options = (all: string, names: Record<string, string>, change: (id: string) => Partial<Filter>) => (
    <>
      <option value="">{all}</option>
      {draft && book
        ? Object.entries(names).map(([id, label]) => (
            <option key={id} value={id}>
              {label}（{counted(change(id))}）
            </option>
          ))
        : null}
    </>
  );
  const own = (key: 'type' | 'status' | 'service') => ({ 'aria-label': fieldNames[key], className: filterSelectClass + ' mt-1 w-full', value: d[key], onChange: (e: { target: { value: string } }) => setDraft({ ...d, [key]: e.target.value }) });
  const more = (key: keyof DirectoryFilters) => ({ 'aria-label': fieldNames[key], className: filterSelectClass + ' mt-1 w-full', value: f[key], onChange: (e: { target: { value: string } }) => setDraft({ ...d, extra: { ...f, [key]: e.target.value } }) });
  const extra = (key: keyof DirectoryFilters) => (id: string) => ({ extra: { ...f, [key]: id } });
  const seen = new Set(book?.units.map((u) => u.country).filter(Boolean));
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className={'h-8 ' + outline}
        aria-label={used ? `筛选，已用 ${used} 个条件` : '筛选'}
        onClick={() => {
          setNotice('');
          setDraft(value);
        }}
      >
        <SlidersHorizontal aria-hidden className="mr-1 h-3.5 w-3.5" />
        筛选{used ? ` ${used}` : ''}
      </Button>
      <Dialog open={!!draft} onOpenChange={(open) => !open && setDraft(null)}>
        <DialogContent className="max-w-xl" aria-label="筛选往来单位">
          <DialogHeader>
            <div>
              <DialogTitle>筛选</DialogTitle>
              <DialogDescription className="mt-1">角色和合作状态按同一段合作来筛：选「客户」和「待确认」，找的是还没确认的客户合作。</DialogDescription>
            </div>
          </DialogHeader>
          <DialogBody>
            <div className="grid grid-cols-2 gap-x-4 gap-y-3 type-body text-idpxyz-text">
              <label>
                业务角色
                <select {...own('type')}>{options('全部角色', roleFilters, (type) => ({ type }))}</select>
              </label>
              <label>
                合作状态
                <select {...more('relationship')}>{options('全部', { ...relationshipNames, NONE: '还没建立' }, extra('relationship'))}</select>
              </label>
              <label>
                单位状态
                <select {...own('status')}>{options('全部状态', { EFFECTIVE: identityStatusLabels.EFFECTIVE, REGISTERED: identityStatusLabels.REGISTERED, DEACTIVATED: identityStatusLabels.DEACTIVATED }, (status) => ({ status }))}</select>
              </label>
              <label>
                合作的我方公司
                <select {...more('companyPartyId')}>{options('全部公司', Object.fromEntries((book?.companies ?? []).map((c) => [c.id, c.short])), extra('companyPartyId'))}</select>
              </label>
              <label>
                服务类型
                <select {...own('service')}>{options('全部服务', partyServiceCategoryLabels, (service) => ({ service }))}</select>
              </label>
              <label>
                注册国家或地区
                <select {...more('registrationCountry')}>{options('全部', Object.fromEntries([...seen].map((code) => [code, countries.get(code) ?? code])), extra('registrationCountry'))}</select>
              </label>
              <label>
                联系人
                <select {...more('hasContact')}>{options('全部', contactNames, extra('hasContact'))}</select>
              </label>
              <label>
                资料维护
                <select {...more('maintenance')}>{options('全部', maintenanceNames, extra('maintenance'))}</select>
              </label>
              <label>
                生效日期从
                <input type="date" {...more('effectiveSince')} />
              </label>
              <label>
                生效日期至
                <input type="date" {...more('effectiveUntil')} />
              </label>
              <label>
                登记日期从
                <input type="date" {...more('registeredSince')} />
              </label>
              <label>
                登记日期至
                <input type="date" {...more('registeredUntil')} />
              </label>
              <label className="col-span-2">
                排序
                <select className={filterSelectClass + ' mt-1 w-full'} aria-label="排序" value={d.sort.key + '/' + d.sort.dir} onChange={(e) => setDraft({ ...d, sort: { key: e.target.value.split('/')[0], dir: e.target.value.endsWith('/1') ? 1 : -1 } })}>
                  {Object.entries(sortNames).flatMap(([key, label]) =>
                    [1, -1].map((dir) => (
                      <option key={key + dir} value={key + '/' + dir}>
                        {label}
                        {dir === 1 ? '，从小到大' : '，从大到小'}
                      </option>
                    )),
                  )}
                </select>
              </label>
            </div>
            {invalid ? (
              <p role="alert" className="mt-2 type-body text-idpxyz-danger">
                结束日期不能早于开始日期
              </p>
            ) : null}
            <p role="status" className="mt-2 min-h-4 type-caption text-idpxyz-breadcrumb">
              {notice}
            </p>
          </DialogBody>
          <DialogFooter>
            {saved ? (
              <Button
                variant="ghost"
                className={outline}
                onClick={() => {
                  onApply(saved);
                  setDraft(null);
                }}
              >
                载入常用视图
              </Button>
            ) : null}
            <Button
              variant="ghost"
              className={outline}
              disabled={!!invalid}
              title="记住这些条件和排序，检索词和勾选不记"
              onClick={() => {
                storage.setItem(viewKey, JSON.stringify(d));
                setNotice(storage.getItem(viewKey) ? '存好了，下次点「载入常用视图」' : '这个浏览器存不了');
              }}
            >
              存成常用视图
            </Button>
            <Button variant="ghost" className={outline} onClick={() => setDraft({ ...noConditions, sort: defaultSort })}>
              全部重置
            </Button>
            <Button
              variant="default"
              className={primaryActionClass}
              disabled={!!invalid}
              onClick={() => {
                onApply(d);
                setDraft(null);
              }}
            >
              应用
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

const fieldNames: Record<'type' | 'status' | 'service' | keyof DirectoryFilters, string> = {
  type: '业务角色',
  status: '单位状态',
  service: '服务类型',
  relationship: '合作状态',
  registrationCountry: '注册地',
  companyPartyId: '合作的我方公司',
  maintenance: '资料维护',
  hasContact: '联系人',
  effectiveSince: '生效日期从',
  effectiveUntil: '生效日期至',
  registeredSince: '登记日期从',
  registeredUntil: '登记日期至',
};
/** 已用的条件一个一枚，点了就去掉这一个。 */
export function FilterChips({ book, value, onApply, onClear }: { book: Book; value: View; onApply: (next: View) => void; onClear: () => void }) {
  const { countries } = useRefdataNames();
  const words: Record<string, (id: string) => string> = {
    type: (id) => roleFilters[id] ?? id,
    status: (id) => labelOf(identityStatusLabels, id),
    service: (id) => labelOf(partyServiceCategoryLabels, id),
    relationship: (id) => (id === 'NONE' ? '还没建立' : ((relationshipNames as Record<string, string>)[id] ?? id)),
    registrationCountry: (id) => countries.get(id) ?? id,
    companyPartyId: (id) => book.companies.find((c) => c.id === id)?.short ?? id,
    maintenance: (id) => (maintenanceNames as Record<string, string>)[id] ?? id,
    hasContact: (id) => contactNames[id] ?? id,
  };
  const set = [
    ...(['type', 'status', 'service'] as const).flatMap((k) => (value[k] ? [{ k, text: value[k], without: { ...value, [k]: '' } as View }] : [])),
    ...(Object.keys(value.extra) as (keyof DirectoryFilters)[]).flatMap((k) => (value.extra[k] ? [{ k, text: value.extra[k], without: { ...value, extra: { ...value.extra, [k]: '' } } as View }] : [])),
  ];
  const resorted = value.sort.key !== defaultSort.key || value.sort.dir !== defaultSort.dir;
  if (!set.length && !resorted) return null;
  return (
    <div role="group" aria-label="已用的筛选" className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-idpxyz-border px-6 py-1.5 type-body">
      {set.map(({ k, text, without }) => (
        <button key={k} type="button" className="bp-chip" title="去掉这个条件" onClick={() => onApply(without)}>
          <span className="text-idpxyz-breadcrumb">{fieldNames[k]}</span>
          {words[k]?.(text) ?? text}
          <X aria-hidden className="h-3 w-3 text-idpxyz-breadcrumb" />
        </button>
      ))}
      {resorted ? (
        <button type="button" className="bp-chip" title="恢复按名称排" onClick={() => onApply({ ...value, sort: defaultSort })}>
          <span className="text-idpxyz-breadcrumb">排序</span>
          {sortNames[value.sort.key]}
          {value.sort.dir === 1 ? ' ↑' : ' ↓'}
          <X aria-hidden className="h-3 w-3 text-idpxyz-breadcrumb" />
        </button>
      ) : null}
      {set.length > 1 ? (
        <button type="button" className="ml-1 text-idpxyz-accent hover:underline" onClick={onClear}>
          清除筛选
        </button>
      ) : null}
    </div>
  );
}
