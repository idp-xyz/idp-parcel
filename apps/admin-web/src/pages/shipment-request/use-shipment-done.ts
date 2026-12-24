import { useToast } from '@idpxyz/ui-theme-runtime';
import { invalidateAnswers } from '../../query/answers';
import type { ShipmentForm } from './shipment-tasks';

/** 登上以后系统还要接着判断的那几样：过一会儿替人再读一遍，不用自己去按刷新。 */
const followed: readonly ShipmentForm['kind'][] = ['reviewed', 'rerun', 'supplement'];
const followAfterMs = 6_000;

export function useShipmentDone(): (form: ShipmentForm, said: string) => void {
  const { addToast } = useToast();
  return (form, said) => {
    addToast({ type: 'success', title: '办好了', message: said, duration: said.length > 40 ? 6_000 : undefined });
    if (followed.includes(form.kind)) window.setTimeout(() => invalidateAnswers(['shipment-request']), followAfterMs);
  };
}
