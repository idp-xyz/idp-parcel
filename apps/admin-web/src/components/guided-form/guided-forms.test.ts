import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildGuidedPayload,
  fieldValueOf,
  guidedFieldShown,
  guidedValuesOf,
  initialGuidedValues,
  minuteOfDayText,
  type GuidedFormDefinition,
} from './guided-forms';

test('几点几分的格：照 HH:MM 填，报文是当天第几分钟；写错的交不出去', () => {
  const form: GuidedFormDefinition = { fields: [{ path: 'cutoff', label: '截单时刻', kind: 'minute-of-day', required: true }] };
  const built = buildGuidedPayload(form, { cutoff: '18:30' });
  equal(built.ok, true);
  if (built.ok) equal(built.payload.cutoff, 1110);
  const wrong = buildGuidedPayload(form, { cutoff: '1110' });
  equal(wrong.ok, false);
  if (!wrong.ok) equal(wrong.errors.cutoff, '截单时刻请用 HH:MM 写（如 18:00）');
  equal(minuteOfDayText(1110), '18:30');
  equal(minuteOfDayText('5'), '00:05');
  equal(minuteOfDayText(1440), '1440');
});

test('派生格只读：值由同一行别的格算出，报文照它写，表单里填的不算', () => {
  const form: GuidedFormDefinition = {
    fields: [
      { path: 'pick', label: '挑哪一个', kind: 'text', required: true },
      { path: 'echo', label: '随它带出', kind: 'text', required: true, derive: (row) => (row.pick ? `of-${String(row.pick)}` : '') },
    ],
  };
  equal(fieldValueOf(form.fields[1], { pick: 'a', echo: 'typed' }), 'of-a');
  const built = buildGuidedPayload(form, { pick: 'a', echo: 'typed' });
  equal(built.ok, true);
  if (built.ok) deepEqual(built.payload, { pick: 'a', echo: 'of-a' });
  const empty = buildGuidedPayload(form, { pick: '' });
  equal(empty.ok, false);
});

test('按写法收起的格不画、不核、不写；控制格照核必填、不进报文', () => {
  const form: GuidedFormDefinition = {
    fields: [
      { path: 'writing', label: '写法', kind: 'select', required: true, local: true, initial: 'direct', options: [{ value: 'direct', label: '直接' }, { value: 'adopt', label: '采用' }] },
      { path: 'zone', label: '时区', kind: 'text', required: true, shownWhen: (values) => values.writing !== 'adopt' },
      { path: 'adopt', label: '参考配置', kind: 'text', required: true, shownWhen: (values) => values.writing === 'adopt' },
    ],
  };
  const fresh = initialGuidedValues(form.fields);
  equal(fresh.writing, 'direct');
  const missing = buildGuidedPayload(form, fresh);
  equal(missing.ok, false);
  if (!missing.ok) deepEqual(Object.keys(missing.errors), ['zone']);
  const adopted = buildGuidedPayload(form, { writing: 'adopt', zone: 'Asia/Shanghai', adopt: 'REF@1' });
  deepEqual(adopted, { ok: true, payload: { adopt: 'REF@1' } });
  equal(guidedFieldShown(form.fields[1], { writing: 'adopt' }), false);
  const unpicked = buildGuidedPayload(form, { writing: '', zone: 'UTC' });
  equal(unpicked.ok, false);
  if (!unpicked.ok) equal(unpicked.errors.writing, '请填写写法');
});

test('一行只取一格的列表：报文是值的数组，空行不算；摊回表单值时一行一个', () => {
  const form: GuidedFormDefinition = {
    fields: [
      {
        path: 'cover.nodes',
        label: '网点',
        kind: 'rows',
        itemPath: 'node',
        rowFields: [{ path: 'node', label: '网点编码', kind: 'text', required: true }],
      },
      { path: 'cover.prefixes', label: '邮编前缀', kind: 'string-list' },
      { path: 'cutoff', label: '截单', kind: 'minute-of-day' },
      {
        path: 'bases',
        label: '成本依据',
        kind: 'rows',
        rowFields: [
          { path: 'index', label: '段号', kind: 'integer', allowZero: true, required: true },
          { path: 'ref', label: '引用', kind: 'text', required: true },
        ],
      },
    ],
  };
  const payload = { cover: { nodes: ['N-1', 'N-2'], prefixes: ['20', '21'] }, cutoff: 1080, bases: [{ index: 0, ref: 'P/v1' }] };
  const values = guidedValuesOf(form.fields, payload);
  deepEqual(values['cover.nodes'], [{ node: 'N-1' }, { node: 'N-2' }]);
  equal(values['cover.prefixes'], '20\n21');
  equal(values.cutoff, '18:00');
  deepEqual(values.bases, [{ index: '0', ref: 'P/v1' }]);
  const rebuilt = buildGuidedPayload(form, { ...values, 'cover.nodes': [...(values['cover.nodes'] as object[]), { node: '' }] });
  deepEqual(rebuilt, { ok: true, payload });
});

test('是非下拉报文写布尔；与缺省即否同给时选「否」不写，摊回时缺这一格读成「否」；行里的格按这一行收起', () => {
  const definition: GuidedFormDefinition = {
    fields: [
      {
        path: 'required',
        label: '要不要',
        kind: 'select',
        required: true,
        asBoolean: true,
        options: [
          { value: 'true', label: '要' },
          { value: 'false', label: '不要' },
        ],
      },
      {
        path: 'waived',
        label: '免不免',
        kind: 'select',
        required: true,
        asBoolean: true,
        omitWhenFalse: true,
        options: [
          { value: 'false', label: '不免' },
          { value: 'true', label: '免' },
        ],
      },
      {
        path: 'entries',
        label: '条目',
        kind: 'rows',
        rowFields: [
          { path: 'outcome', label: '处理', kind: 'text', required: true },
          { path: 'team', label: '团队', kind: 'text', shownWhen: (row) => row.outcome === 'AUTO' },
        ],
      },
    ],
  };
  const built = buildGuidedPayload(definition, {
    required: 'false',
    waived: 'false',
    entries: [
      { outcome: 'AUTO', team: 'T' },
      { outcome: 'MANUAL', team: '收起的格不写' },
    ],
  });
  ok(built.ok);
  if (built.ok) {
    deepEqual(built.payload, { required: false, entries: [{ outcome: 'AUTO', team: 'T' }, { outcome: 'MANUAL' }] });
    equal(guidedValuesOf(definition.fields, built.payload).waived, 'false');
  }
  equal(buildGuidedPayload(definition, { waived: 'true' }).ok, false, '要不要没选就交不出去');
});
