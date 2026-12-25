import type { LucideIcon } from 'lucide-react';
import { moduleInfoById } from '../../navigation';
import { StateSlot } from '../../templates/state-slot';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState } from '../catalogue-view';
import { Frame } from '../customs/CustomsSheets';

interface SheetWaitingProps {
  page: keyof typeof moduleInfoById;
  endpoint: string;
  icon: LucideIcon;
  id: string;
  answer: ApiResult<unknown> | null;
  retry: () => void;
  /** 读到了、里面却没有它时说的那一句。 */
  gone: string;
  onClose: () => void;
}
/** 作业与运输两页的右栏还没读到、读不到、找不到的那一屏。 */
export function SheetWaiting({ page, endpoint, icon, id, answer, retry, gone, onClose }: SheetWaitingProps) {
  const state = catalogueViewState(answer, 0, retry, { module: moduleInfoById[page], endpoint, emptyTitle: '', emptyDescription: '' });
  const missing = answer?.kind === 'outcome' || (answer?.kind === 'callerProblem' && answer.status === 404);
  return (
    <Frame icon={icon} title={id} intro="" actions={[]} onClose={onClose}>
      {missing ? <p>{gone}</p> : state.kind === 'ready' ? null : <StateSlot state={state} />}
    </Frame>
  );
}
