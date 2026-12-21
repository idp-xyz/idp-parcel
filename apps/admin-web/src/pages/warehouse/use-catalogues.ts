import { useAnswer } from '../../query/answers';
import { useRegisterList } from '../party/register-list';
import { useCallback, useMemo } from 'react';
import { listCustomerAccounts, listServiceProducts, type CustomerAccountRecord, type ServiceProductRecord } from '../party/api';
import {
  listWarehouseCatalogue,
  type LocationRecord,
  type LocationTypeRecord,
  type PackagingRecord,
  type WarehouseRecord,
  type ZoneRecord,
} from './api';
import type { GuidedFormValues, GuidedSelectOption, WarehouseLookupKind } from './guided-forms';
import type { OwnerAnswer } from './owner-account-empty';
import { warehouseKindLabel, zoneUsageLabel } from './rows';
import { cardChargeCodes, currentChargeCodeCatalogue } from '../../vocabulary/charge-code-catalogue';
import { chargeCodeWithCode } from '../../vocabulary/status';

export interface WarehouseLookups {
  warehouses: WarehouseRecord[];
  zones: ZoneRecord[];
  locationTypes: LocationTypeRecord[];
  locations: LocationRecord[];
  packaging: PackagingRecord[];
  owners: CustomerAccountRecord[];
  ownerAnswer: OwnerAnswer;
  serviceProducts: ServiceProductRecord[];
  loaded: boolean;
  reload: () => void;
}

const emptyLookups: Omit<WarehouseLookups, 'reload'> = {
  warehouses: [],
  zones: [],
  locationTypes: [],
  locations: [],
  packaging: [],
  owners: [],
  ownerAnswer: null,
  serviceProducts: [],
  loaded: false,
};

/**
 * 仓配全局实时字典：拉取仓库、库区、库位、库位类型、包材、货主客户账户与服务产品，
 * 供全部引导表单做下拉选择与级联筛选（选了仓就只列该仓的库区与在用库位），不再靠手敲记编码。
 */
function useFamily(family: string) {
  return useAnswer(['warehouse', 'lookup', family], () => listWarehouseCatalogue({ selectors: { family } }));
}

export function useWarehouseLookups(): WarehouseLookups {
  const { answer: wh, retry: warehouses } = useFamily('warehouse');
  const { answer: zn, retry: zones } = useFamily('zone');
  const { answer: lt, retry: types } = useFamily('location-type');
  const { answer: loc, retry: locations } = useFamily('location');
  const { answer: pkg, retry: packaging } = useFamily('packaging');
  const { answer: acct, retry: accounts } = useRegisterList(listCustomerAccounts);
  const { answer: prod, retry: products } = useRegisterList(listServiceProducts);
  const reload = useCallback(() => {
    for (const retry of [warehouses, zones, types, locations, packaging, accounts, products]) retry();
  }, [warehouses, zones, types, locations, packaging, accounts, products]);
  const data = useMemo(() => {
    if (!wh || !zn || !lt || !loc || !pkg || !acct || !prod) return emptyLookups;
    return {
      warehouses: wh.kind === 'outcome' ? wh.body.warehouses ?? [] : [],
      zones: zn.kind === 'outcome' ? zn.body.zones ?? [] : [],
      locationTypes: lt.kind === 'outcome' ? lt.body.locationTypes ?? [] : [],
      locations: loc.kind === 'outcome' ? loc.body.locations ?? [] : [],
      packaging: pkg.kind === 'outcome' ? pkg.body.packagingMaterials ?? [] : [],
      ownerAnswer: acct,
      owners: acct.kind === 'outcome'
        ? [...(acct.body.accounts ?? [])].sort((a, b) => a.accountId.localeCompare(b.accountId))
        : [],
      serviceProducts: prod.kind === 'outcome' ? prod.body.products ?? [] : [],
      loaded: true,
    };
  }, [wh, zn, lt, loc, pkg, acct, prod]);
  return { ...data, reload };
}

function selectedWarehouseOf(values: GuidedFormValues): string {
  const raw = values.warehouseCode ?? values.warehouse;
  return typeof raw === 'string' ? raw.trim() : '';
}

/** 按字段的 lookup 种类与当前表单已选仓库，过滤出实时候选项。 */
export function resolveLookupOptions(
  kind: WarehouseLookupKind,
  lookups: WarehouseLookups | undefined,
  formValues: GuidedFormValues,
): GuidedSelectOption[] {
  if (!lookups) return [];
  const wh = selectedWarehouseOf(formValues);
  const zoneUsageByKey = new Map<string, { usage: string; deactivated: boolean }>();
  for (const z of lookups.zones) {
    zoneUsageByKey.set(`${z.warehouseCode}/${z.zoneCode}`, { usage: z.usage, deactivated: z.deactivated });
  }

  switch (kind) {
    case 'charge-code':
      // 目录由用到它的页面挂 useChargeCodeCatalogue 读回；内置的最低、最高收费不是一条规则，不列。
      return cardChargeCodes(currentChargeCodeCatalogue()).map((code) => ({ value: code, label: chargeCodeWithCode(code) }));
    case 'warehouse':
      return lookups.warehouses.map((w) => ({
        value: w.warehouseCode,
        label: `${w.warehouseCode} · ${w.name}（${warehouseKindLabel(w.kind)}${w.deactivated ? ' · 已停用' : ''}）`,
      }));
    case 'self-warehouse':
      return lookups.warehouses
        .filter((w) => w.kind === 'SELF_OPERATED')
        .map((w) => ({
          value: w.warehouseCode,
          label: `${w.warehouseCode} · ${w.name}${w.deactivated ? '（已停用）' : ''}`,
        }));
    case 'agent-warehouse':
      return lookups.warehouses
        .filter((w) => w.kind === 'AGENT')
        .map((w) => ({
          value: w.warehouseCode,
          label: `${w.warehouseCode} · ${w.name}${w.deactivated ? '（已停用）' : ''}`,
        }));
    case 'zone':
      return lookups.zones
        .filter((z) => !wh || z.warehouseCode === wh)
        .map((z) => ({
          value: z.zoneCode,
          label: `${z.zoneCode} · ${z.name}（${zoneUsageLabel(z.usage)}${z.deactivated ? ' · 已停用' : ''}）`,
        }));
    case 'location-type':
      return lookups.locationTypes
        .filter((t) => !t.deactivated)
        .map((t) => ({
          value: t.locationTypeCode,
          label: `${t.locationTypeCode} · ${t.name}`,
        }));
    case 'location':
    case 'receiving-location':
    case 'return-staging-location':
    case 'outbound-staging-location': {
      const targetUsage =
        kind === 'receiving-location'
          ? 'RECEIVING_STAGING'
          : kind === 'return-staging-location'
            ? 'RETURN_STAGING'
            : kind === 'outbound-staging-location'
              ? 'OUTBOUND_STAGING'
              : null;
      return lookups.locations
        .filter((loc) => {
          if (wh && loc.warehouseCode !== wh) return false;
          const zoneInfo = zoneUsageByKey.get(`${loc.warehouseCode}/${loc.zoneCode}`);
          if (targetUsage && zoneInfo && zoneInfo.usage !== targetUsage) return false;
          return true;
        })
        .map((loc) => {
          const zoneInfo = zoneUsageByKey.get(`${loc.warehouseCode}/${loc.zoneCode}`);
          const off = loc.deactivated || zoneInfo?.deactivated;
          const usage = zoneInfo ? zoneUsageLabel(zoneInfo.usage) : loc.zoneCode;
          return {
            value: loc.locationCode,
            label: `${loc.locationCode}（${loc.warehouseCode} · ${usage}${off ? ' · 已停用' : ''}）`,
          };
        });
    }
    case 'packaging':
      return lookups.packaging
        .filter((p) => !p.deactivated)
        .map((p) => ({
          value: p.packagingMaterialCode,
          label: `${p.packagingMaterialCode} · ${p.name}（${p.dimensions.length}×${p.dimensions.width}×${p.dimensions.height}${p.dimensions.unit} / ${p.weight.value}${p.weight.unit}）`,
        }));
    case 'owner':
      return lookups.owners.map((a) => ({
        value: a.accountId,
        label: a.customerPartyName ? `${a.accountId} · ${a.customerPartyName}` : a.accountId,
      }));
    case 'service-product': {
      const seen = new Set<string>();
      const out: GuidedSelectOption[] = [];
      for (const p of lookups.serviceProducts) {
        if (seen.has(p.objectId)) continue;
        seen.add(p.objectId);
        out.push({ value: p.objectId, label: `${p.objectId}（${p.scope}）` });
      }
      return out;
    }
  }
}
