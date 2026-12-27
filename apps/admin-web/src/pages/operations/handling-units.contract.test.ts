import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { HandlingUnit, HandlingUnitHead, HandlingUnitListBody } from './handling-units';
import { headOf, markOf, serviceNote, sizeText, unitPill, weightText, whereText, whyUnknown } from './handling-units';
import type { ActualMeasurementRecord } from './records-api';

// Go 测试把 GET /node-handling-units 真答出的响应体写在这份夹具里并逐字节守着，这里读同一个文件校手写的 TS 类型。键清单与类型在
// 编译期对齐（多列少列都红），与夹具在运行时对齐。
const body = JSON.parse(readFileSync('../../internal/nodeoperations/adapters/http/testdata/node_handling_units.json', 'utf8')) as HandlingUnitListBody;

type RequiredKeys<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? never : K }[keyof T];
type OptionalKeys<T> = Exclude<keyof T, RequiredKeys<T>>;
type Listed<T> = { required: Record<RequiredKeys<T>, true>; optional: Record<OptionalKeys<T>, true> };

const unitKeys: Listed<HandlingUnit> = {
  required: { unit: true, nextStep: true, waitingSince: true, receivedAt: true, control: true, measured: true, heads: true },
  optional: { parcel: true, serviceEnded: true, containedIn: true, measurement: true },
};
const controlKeys: Listed<HandlingUnit['control']> = { required: { node: true, kind: true, establishedAt: true }, optional: { releasedAt: true, releasedBy: true } };
const headKeys: Listed<HandlingUnitHead> = {
  required: { sourceId: true, unit: true, node: true, candidates: true, identityConflict: true, receivedAt: true, recordedAt: true, sourcePreserved: true, kind: true, deliveredBy: true, serviceMarkers: true },
  optional: {
    association: true,
    judgmentVersion: true,
    externalMark: true,
    succeededBy: true,
    identityCheck: true,
    identityConflictCause: true,
    deliveryScopeCheck: true,
    deliveryScopeUnverifiedReason: true,
    deliveryScopeInapplicability: true,
    deliveryScopeBasis: true,
    assignedHandoverNote: true,
    markSupplement: true,
    serviceResultCheck: true,
    enteredBy: true,
    originalDocument: true,
    disposition: true,
  },
};
const measurementKeys: Listed<ActualMeasurementRecord> = {
  required: { sourceId: true, objectKind: true, objectId: true, weightValue: true, weightUnit: true, length: true, width: true, height: true, dimensionUnit: true, occurredAt: true, recordedAt: true, location: true, basis: true, performedBy: true, voided: true },
  optional: { enteredBy: true, originalDocument: true, voiding: true },
};
function fits(what: string, value: object, { required, optional }: { required: object; optional: object }) {
  for (const key of Object.keys(required)) ok(key in value, `${what} 少了 ${key}`);
  for (const key of Object.keys(value)) ok(key in required || key in optional, `${what} 多了 ${key}`);
}

// Covers: 每件货的读口——单元、控制、称重、判断链各层的键与 TS 类型对得上；三种等人动手的下一步都在夹具里。
test('每件货的读口与 TS 类型逐键对得上', () => {
  equal(body.outcome, 'HANDLING_UNITS_LISTED');
  for (const unit of body.units) {
    fits(unit.unit, unit, unitKeys);
    fits(`${unit.unit} 的控制`, unit.control, controlKeys);
    if (unit.measurement) fits(`${unit.unit} 的称重`, unit.measurement, measurementKeys);
    for (const head of unit.heads) fits(`${unit.unit} 的判断`, head, headKeys);
  }
  deepEqual([...new Set(body.units.map((unit) => unit.nextStep))].sort(), ['DESIGNATE', 'IDENTIFY', 'NONE', 'WEIGH']);
  ok(body.facets?.nextStep?.every(({ value, count }) => typeof value === 'string' && typeof count === 'number'));
});

// Covers: 夹具里的几件货在页面上说得出话：补录过的按补录的号，认出来的与认不出的分得开，交出去的说得清在哪。
test('夹具里的货在页面上各有各的说法', () => {
  const [plain, gone, unknown, clash] = body.units;
  deepEqual([unitPill(plain).label, whyUnknown(plain), whereText(plain)], ['认出来了', '', '在网点']);
  deepEqual([serviceNote(plain), serviceNote(gone), serviceNote({ ...gone, serviceEnded: 'CANCELLED' })], ['', '这一件已经办完了', '这一件的运单取消了']);
  deepEqual([whereText(gone), weightText(gone.measurement!), sizeText(gone.measurement!)], ['交出去了', '1.250 KG', '20×15×10 CM']);
  deepEqual([markOf(headOf(unknown)), unitPill(unknown).label, whyUnknown(unknown)], ['SYN-MARK-FIXED', '认不出是谁的', '系统里没有用这个号的包裹']);
  deepEqual([unitPill(clash).label, whyUnknown(clash)], ['等人指定', '有 2 件包裹都对得上']);
});
