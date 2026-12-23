// 「其他登法」：登记、停用两张逐格填写的原表单和 JSON，给批量迁移用。
import type { RegistrationTarget } from '../../components/registration';
import { JsonFrame } from '../customs/CustomsJsonPanel';
import { deactivateWorkDevice, registerWorkDevice } from './api';

const outcomeLabels: Record<string, string> = {
  RECORDED: '登好了',
  ALREADY_REGISTERED: '已经在册，内容相同，没有重复登',
  CONTENT_CONFLICT: '同一个号已经在册，内容不一样，没有覆盖',
  DEVICE_NOT_REGISTERED: '没有登过这个设备号',
};
function problemNote(code: string): string {
  switch (code) {
    case 'MALFORMED_REQUEST':
      return '内容不全，或者写了不收的字段，没有交上去。';
    case 'NO_ANSWER_FORMED':
      return '系统暂时没能处理，成没成还不确定；可以原样再交一次。';
    default:
      return `这次没有成功（错误码 ${code}）。`;
  }
}
const targets: RegistrationTarget[] = [
  {
    id: 'register-device',
    label: '登设备',
    title: '登记扫描设备或电脑工位',
    endpoint: 'POST /work-device-registrations',
    snapshotHint: '一次一台。仓内作业台用的，地点种类选仓库、填仓库编号。',
    submit: registerWorkDevice,
    outcomeLabels,
    form: {
      fields: [
        { path: 'deviceId', label: '设备号', kind: 'text', required: true, placeholder: 'WEB-WH01-01', hint: '停用过的号不能再用' },
        {
          path: 'workScope.kind',
          label: '用在哪一类地点',
          kind: 'select',
          required: true,
          options: [
            { value: 'NODE', label: '网点' },
            { value: 'WAREHOUSE', label: '仓库' },
            { value: 'OFFSITE', label: '场外' },
          ],
        },
        { path: 'workScope.reference', label: '地点编号', kind: 'text', required: true, placeholder: 'SYN-WH-01' },
        { path: 'basis', label: '凭什么登', kind: 'text', required: true, placeholder: '如 采购单号、领用单号' },
      ],
    },
  },
  {
    id: 'deactivate-device',
    label: '停用设备',
    title: '停用设备',
    endpoint: 'POST /work-device-deactivations',
    snapshotHint: '停用以后这个号不能再用，也恢复不了。',
    submit: deactivateWorkDevice,
    outcomeLabels,
    form: {
      fields: [
        { path: 'deviceId', label: '设备号', kind: 'text', required: true, placeholder: 'WEB-WH01-01' },
        { path: 'deactivatedAt', label: '从何时起停用', kind: 'datetime', required: true },
        { path: 'basis', label: '为什么停用', kind: 'text', required: true, placeholder: '如 丢失、报废' },
      ],
    },
  },
];

export const DeviceJsonPanel = (props: { onDirty: (dirty: boolean) => void; onClose: () => void }) => <JsonFrame back="返回扫描设备" moduleId="work-devices" note={problemNote} targets={targets} {...props} />;
