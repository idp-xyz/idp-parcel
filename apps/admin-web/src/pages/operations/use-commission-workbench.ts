import { useAnswer } from '../../query/answers';
import { readCommissionWorkbench, type WorkbenchLook } from './transport-commissions';

/** 委托与供应商成本：看最近的一批，或者点名一段、一份，或者搜。 */
export const useCommissionWorkbench = (look: WorkbenchLook = {}) => useAnswer(['operations', 'commission-workbench', JSON.stringify(look)], () => readCommissionWorkbench(look));
