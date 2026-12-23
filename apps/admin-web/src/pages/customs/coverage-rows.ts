import type { JurisdictionCoverageRecord } from './api';

/** 一版此刻的状态：生效的那一版、起点还没到的新版、已被后一版取代的旧版。 */
export function coverageStanding(record: JurisdictionCoverageRecord, now: Date): string {
  if (record.inForce) return '生效中';
  return Date.parse(record.appliesFrom) > now.getTime() ? '还没到起点' : '已被新版取代';
}
