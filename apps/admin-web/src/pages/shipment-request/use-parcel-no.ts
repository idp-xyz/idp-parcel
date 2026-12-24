import { parcelNoOf } from './ref-no';
import { useParcelNumbers } from './use-parcel-numbers';

/** 一件货在屏上怎么叫：同一页上认得出运单号的带上它，光一串包裹号没人认得。 */
export function useParcelNo(parcels: readonly string[]): (parcelId: string) => string {
  const numbers = useParcelNumbers(parcels);
  return (parcelId) => {
    const { documentNumber } = numbers(parcelId);
    return documentNumber ? `${parcelNoOf(parcelId)}（运单 ${documentNumber}）` : parcelNoOf(parcelId);
  };
}
