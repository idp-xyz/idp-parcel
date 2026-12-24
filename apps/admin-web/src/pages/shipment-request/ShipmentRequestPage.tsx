import { EntryHiddenNote, entryHiddenGrantFor } from '../../components/registration';
import { groupedHiddenHints } from '../operator-grants';
import { useHeldGrants } from '../use-operator-grants';
import { onBehalfSubmissionPath } from './api';
import { SubmitShipmentRequestPage } from './SubmitShipmentRequestPage';

/** 替客户录一票。过不了授予的不摆表单，说清要哪一种授予：填完才被拒，白填一遍。 */
export function ShipmentRequestPage() {
  const grant = entryHiddenGrantFor(useHeldGrants(), onBehalfSubmissionPath);
  if (grant !== null) return <EntryHiddenNote title="这一页没有你能办的事" hints={groupedHiddenHints([{ action: '新建运单', grant }])} />;
  return <SubmitShipmentRequestPage />;
}
