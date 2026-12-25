// 清关单页各测试共用的合成样例：一张按同一条线办完关掉的，和一张同线新建的。
import type { ClosureObligationItemRecord, CustomsCaseBody, DeclarationUnitBody, ExternalResultBody, SubmissionVersionBody } from './api';

export const line = { jurisdiction: 'SYN-JUR-US', direction: 'IMPORT', procedure: 'SYN-PROC-US' } as const;
export const sampleRoles = [{ role: '申报人', party: 'SYN-LE-SZ', authority: 'SYN-REG/01' }];

export const caseOf = (over: Partial<CustomsCaseBody> = {}): CustomsCaseBody => ({
  case: 'SYN-CASE-NEW',
  documentNumber: 'SYN-CC-NEW',
  ...line,
  obligation: 'SYN-PROC-US/SYN-WB-NEW',
  establishedAt: '2026-12-22T00:00:00Z',
  parcels: [{ parcel: 'DPCL-SYNNEW', customer: 'SYN-ACCT', sourceRef: 'SYN-SRC' }],
  roles: sampleRoles,
  units: [],
  nextStep: 'DECLARE',
  lastMovedAt: '2026-12-22T00:00:00Z',
  ...over,
});
export const versionOf = (unit: string, over: Partial<SubmissionVersionBody> = {}): SubmissionVersionBody => ({
  version: `V-${unit}`,
  unit,
  procedure: line.procedure,
  contentDigest: 'SYN',
  members: ['DPCL-SYNNEW'],
  dossier: `SYN/DOSSIER/${unit}/v1`,
  roles: 'SYN/ROLES/SYN-CASE-OLD/v1',
  readinessBasis: 'SYN',
  authority: 'SYN',
  fixedAt: '2026-12-21T02:00:00Z',
  isCurrent: true,
  attempts: [{ sequence: 1, target: 'SYN-TARGET-ACE', result: 'REGISTERED_PENDING_SEND', receipts: [] }],
  memberWeights: [],
  ...over,
});
export const resultOf = (unit: string, layer: string, over: Partial<ExternalResultBody> = {}): ExternalResultBody => ({
  source: `MANUAL/${unit}/${layer}`,
  layer,
  role: 'SYN-CBP-01',
  submissionVersion: `V-${unit}`,
  scope: unit,
  unattributable: false,
  layerConflict: false,
  correctionInForce: false,
  standing: 'IN_FORCE',
  occurredAt: layer === 'RELEASE_RESULT' ? '2026-12-22T05:00:00Z' : '2026-12-22T04:00:00Z',
  recordedAt: '2026-12-22T06:00:00Z',
  ...(layer === 'RELEASE_RESULT' ? { release: { kind: 'FULL', authority: 'SYN-CBP-01', scope: unit } } : {}),
  ...over,
});
export const unitOf = (unit: string, over: Partial<DeclarationUnitBody> = {}): DeclarationUnitBody => ({
  unit,
  procedure: line.procedure,
  members: ['DPCL-SYNNEW'],
  formedAt: '2026-12-22T01:00:00Z',
  handling: { handling: 'ENTRUSTED', agreement: 'SYN-AG-1', statedBy: 'SYN-OP', statedAt: '2026-12-21T02:00:00Z' },
  submission: versionOf(unit),
  versions: 1,
  results: [],
  ...over,
});
export const accepted = (unit: string) => resultOf(unit, 'BUSINESS_ACCEPTANCE');
export const released = (unit: string, over: Partial<ExternalResultBody> = {}) => resultOf(unit, 'RELEASE_RESULT', over);
export const itemsOf = (unit: string): ClosureObligationItemRecord[] => [
  { obligation: '申报', scope: unit, state: 'CONCLUDED', basis: `MANUAL/${unit}/BUSINESS_ACCEPTANCE`, appliesFrom: '2026-12-21T04:00:00Z' },
  { obligation: '放行', scope: unit, state: 'CONCLUDED', basis: `MANUAL/${unit}/RELEASE_RESULT`, appliesFrom: '2026-12-21T05:00:00Z' },
  { obligation: '缴税', scope: unit, state: 'HANDED_OVER', basis: '按月结单代缴', handedTo: 'SYN-BROKER', appliesFrom: '2026-12-21T05:00:00Z' },
];
/** 同一条线上办完关掉的一张。 */
export const old = caseOf({
  case: 'SYN-CASE-OLD',
  documentNumber: 'SYN-CC-OLD',
  units: [unitOf('DU-OLD', { results: [accepted('DU-OLD'), released('DU-OLD')] })],
  closure: { decidedBy: 'SYN-OP', cutoffAt: '', verifiedAt: '', closedAt: '2026-12-21T09:00:00Z', itemCount: 3, reopenCount: 0 },
  checklist: { registeredAt: '2026-12-21T08:00:00Z', items: itemsOf('DU-OLD') },
});
