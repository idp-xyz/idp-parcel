import type { ControlReleaseRefusalRow } from './api';

/** 册行的键:与服务端册主键同三段(委托、被拒收的版本、控制关联),同一委托上不同占用不撞键。 */
export function refusalKeyOf(row: ControlReleaseRefusalRow): string {
  return `${row.shipmentRequestId}#${row.submissionVersionId}#${row.controlResultId}`;
}
