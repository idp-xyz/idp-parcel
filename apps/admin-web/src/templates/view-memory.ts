// 只给主动登记的视图字段用。业务答复、表单、批量勾选与登录会话没有序列化入口。
type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Cell = { current: unknown; persist: boolean };
type Slots = Map<string, Cell>;
const version = 'parcel-admin-web:views:v1';
const maxBytes = 512 * 1024;
const maxFields = 300;
const maxTabs = 80;

export function safeViewText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 160 &&
    !/[\u0000-\u001f@]|\d{11,}|(?:bearer\s|password=|token=|secret=|-----BEGIN )/i.test(value);
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const coordinate = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 100_000_000;

// 字段类型和上限在读写两端都检查。对象只接纳列出的结构，不能把 API 返回的行塞进来。
export function viewValue(key: string, v: unknown): boolean {
  // 注册号类型用国家码和类型码组成复合键，产品等版本化目录用「编码@版本号」。
  if (key === 'RegistrationNumberTypesTab.selectedKey' && typeof v === 'string') {
    const parts = v.split('\u0000');
    return parts.length === 2 && parts.every(safeViewText);
  }
  if (typeof v === 'string' && v.includes('@') && (
    ['ServiceProductVersionsWorkbench.selectedKey', 'CustomerContractsWorkbench.selectedKey',
      'SupplierAgreementWorkbench.selectedKey', 'SupplierWorkspace.selectedKey', 'pending-publications.selected'].includes(key) ||
    /^PolicyRegisters\.[\w-]+\.selectedKey$/.test(key)
  )) {
    const parts = v.split('@');
    return parts.length === 2 && parts.every(part => !!part && safeViewText(part));
  }
  if (key === 'transport.bounceFilter') {
    return record(v) && Object.entries(v).every(([key, val]) => ['booking', 'source'].includes(key) && safeViewText(val));
  }
  if (key === 'TiedDecisions.subject') {
    return record(v) && Object.keys(v).length === 2 && safeViewText(v.scope) && safeViewText(v.mapping);
  }
  if (key.endsWith('.bookmark')) {
    return record(v) && Object.keys(v).length === 2 && safeViewText(v.query)
      && Number.isSafeInteger(v.page) && typeof v.page === 'number' && v.page > 0 && v.page <= 100000;
  }
  if (key.endsWith('.filter') && record(v)) {
    const fields = key === 'business-parties.filter' ? ['relationship', 'registrationCountry', 'companyPartyId', 'maintenance', 'hasContact', 'effectiveSince', 'effectiveUntil', 'registeredSince', 'registeredUntil']
      : key === 'supplier-agreements.filter' ? ['company','supplier','service','state','pricing','from','to','evidence']
      : key === 'ChargeCodesPage.filter' ? ['keyword', 'group', 'standing', 'feeItem', 'ledger']
      : ['DeliveryHandoverNotesSection.filter', 'DeliveryPreAdvicesSection.filter'].includes(key) ? ['node', 'day', 'documentNumber'] : [];
    return fields.length > 0 && Object.keys(v).length === fields.length && fields.every(k => safeViewText(v[k]));
  }
  if (key.endsWith('.layout')) {
    return record(v) && Object.keys(v).length === 3 && coordinate(v.ratio) && v.ratio >= 20 && v.ratio <= 80
      && coordinate(v.scrollLeft) && coordinate(v.scrollTop);
  }
  if (key === 'warehouse-stock.state' || key === 'warehouse-stock.open') {
    return record(v) && Object.keys(v).length <= 16 && Object.entries(v).every(([k, x]) =>
      /^[a-z][\w-]{0,48}$/.test(k) && (x === null || safeViewText(x)));
  }
  if (/\.sort$/i.test(key) && record(v)) {
    return Object.keys(v).length === 2 && safeViewText(v.key) && (v.dir === -1 || v.dir === 1);
  }
  if (/\.pageSize$/i.test(key)) return typeof v === 'number' && [10, 20, 25, 50, 100, 200].includes(v);
  if (/\.page$/i.test(key)) return typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= 100000;
  return v === null || typeof v === 'boolean' || safeViewText(v) || (coordinate(v) && Number.isInteger(v));
}

function matchesDefault(v: unknown, initial: unknown) {
  // 可空的选中行和排序在首帧没有类型样本。
  if (initial == null) return v === null || typeof v === 'string' || record(v) || typeof v === 'number';
  return v !== null && typeof v === typeof initial;
}

export function viewStorage(kind: 'localStorage' | 'sessionStorage', scope: string | null): StoragePort {
  // 隐私模式、禁用存储和空间耗尽不能中断当前页面。
  return {
    getItem(key) {
      try { return scope ? window[kind].getItem(key + ':' + scope) : null; } catch { return null; }
    },
    setItem(key, value) {
      if (!scope) return;
      try { window[kind].setItem(key + ':' + scope, value); } catch { /* 保留上次成功写入的值 */ }
    },
    removeItem(key) {
      try { if (scope) window[kind].removeItem(key + ':' + scope); } catch { /* 仍保留内存视图 */ }
    },
  };
}

export class ViewMemory {
  private readonly tabs = new Map<string, Slots>();
  private readonly saved = new Map<string, Map<string, unknown>>();
  private readonly storage: StoragePort;
  private disposed = false;

  constructor(storage: StoragePort) {
    this.storage = storage;
    try {
      const raw = storage.getItem(version);
      if (!raw || raw.length > maxBytes) return;
      const data: unknown = JSON.parse(raw);
      if (!record(data)) return;
      for (const [id, entries] of Object.entries(data).slice(-maxTabs)) {
        if (!record(entries) || !safeViewText(id)) continue;
        const fields = Object.entries(entries).filter(([key, value]) => safeViewText(key) && viewValue(key, value));
        this.saved.set(id, new Map(fields.slice(-maxFields)));
      }
    } catch { /* 无法读取时从初始视图开始 */ }
  }

  read<T>(tab: string, key: string, initial: T, persist: boolean): { current: T; persist: boolean } {
    const mounted = this.tabs.get(tab)?.get(key);
    if (mounted) return mounted as { current: T; persist: boolean };
    const stored = persist ? this.saved.get(tab)?.get(key) : undefined;
    const current = stored !== undefined && matchesDefault(stored, initial) ? stored as T : initial;
    return { current, persist };
  }

  track(tab: string, key: string, ref: Cell) {
    let entries = this.tabs.get(tab);
    if (!entries) this.tabs.set(tab, entries = new Map());
    entries.set(key, ref);
  }

  reset(id: string) {
    this.tabs.delete(id);
    this.saved.delete(id);
  }

  retain(ids: readonly string[]) {
    const open = new Set(ids);
    for (const id of [...this.tabs.keys(), ...this.saved.keys()]) if (!open.has(id)) this.reset(id);
  }

  flush() {
    if (this.disposed) return;
    for (const [id, entries] of this.tabs) {
      if (!safeViewText(id)) continue;
      const fields = this.saved.get(id) ?? new Map();
      for (const [key, ref] of entries) {
        if (ref.persist && safeViewText(key) && viewValue(key, ref.current)) fields.set(key, ref.current);
        else fields.delete(key);
      }
      this.saved.set(id, fields);
    }
    const data = [...this.saved].slice(-maxTabs).map(([id, fields]) =>
      [id, Object.fromEntries([...fields].slice(-maxFields))]);
    const raw = JSON.stringify(Object.fromEntries(data));
    if (raw.length <= maxBytes) this.storage.setItem(version, raw);
    else this.storage.removeItem(version);
  }

  signOut() {
    this.disposed = true;
    this.storage.removeItem(version);
  }
}

// 地址中只记页面选择器。一次性操作、表单预填参数、跳转目标等由原页面消费。
export function returnAddress(tab: string, hash: string) {
  const [path, query] = hash.split('?');
  if (path !== '#/' + tab) return '#/' + tab;
  const params = new URLSearchParams(query);
  const kept = new URLSearchParams();
  for (const key of ['tab', 'view', 'q', 'status', 'country', 'currency', 'sort', 'section', 'family', 'category', 'stage', 'compensation', 'recovery', 'register', 'kind', 'progress']) {
    if (key === 'q' && ['business-parties', 'operator-access', 'warehouse-outbound'].includes(tab.split('/')[0])) continue;
    const value = params.get(key);
    if (value && safeViewText(value)) kept.set(key, value);
  }
  return kept.size ? path + '?' + kept.toString() : path;
}
