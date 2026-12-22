import { localDateOf, validitySoonDays } from './license-validity';
import { currentDisplayTimeZone, wallTimeToRfc3339 } from '../moment';
import type { BusinessPartyRecord, PartyDirectory } from './api';

export const relationshipNames = {
  NONE: '未建立', CANDIDATE: '待确认', SCHEDULED: '待生效', EFFECTIVE: '合作中', ENDED: '已结束',
};
export const maintenanceNames = { MISSING: '资料待补', SOON: '即将到期', EXPIRED: '已过期' };
export const directorySorts = { 'registered-at': '登记时间', name: '单位名称', code: '单位编码', 'effective-from': '生效日期' };
export const emptyDirectoryFilters = {
  relationship: '', registrationCountry: '', companyPartyId: '', maintenance: '', hasContact: '',
  effectiveSince: '', effectiveUntil: '', registeredSince: '', registeredUntil: '',
};
export type DirectoryFilters = typeof emptyDirectoryFilters;

export function directoryConditions(fields: DirectoryFilters, zone = currentDisplayTimeZone()) {
  const filters: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!value) continue;
    const until = key.endsWith('Until');
    if (!until && !key.endsWith('Since')) {
      filters[key] = [value];
      continue;
    }
    const date = wallTimeToRfc3339(value + (until ? 'T23:59:59' : 'T00:00:00'), zone);
    if (date) filters[key] = [until ? date.replace(/:59(?=Z|[+-])/, ':59.999999') : date];
  }
  return filters;
}

export function relationshipLines({ directory: d }: { directory?: PartyDirectory }) {

  if (!d) return ['—'];
  const lines = [
    d.cooperating && '合作中 ' + d.cooperating,
    d.candidates && '待确认 ' + d.candidates,
    d.scheduled && '待生效 ' + d.scheduled,
  ].filter((s): s is string => !!s);
  return lines.length ? lines : [relationshipNames[d.relationship]];
}

export function maintenanceLines(row: BusinessPartyRecord) {
  const d = row.directory;
  if (!d) return ['—'];
  if (d.companyIds.length && !d.companyId) return ['多主体待核对'];
  return (['EXPIRED', 'SOON', 'MISSING'] as const).filter(k => d.issues.includes(k)).map(k => maintenanceNames[k]);
}

export function validityWindow(now: Date) {
  const until = new Date(now);
  until.setDate(until.getDate() + validitySoonDays);
  return localDateOf(now) + '..' + localDateOf(until);
}
