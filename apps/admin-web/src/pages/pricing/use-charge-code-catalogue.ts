import { useMemo } from 'react';
import { useAnswer, invalidateAnswers } from '../../query/answers';
import { useDisplayIndex } from '../../query/display-index';
import { exchangeMasterData } from '../catalogue-api';
import {
  chargeCodeCatalogueFromBody,
  emptyChargeCodeCatalogue,
  setCurrentChargeCodeCatalogue,
  type ChargeCodeCatalogue,
  type ChargeCodeListResponseBody,
} from '../../vocabulary/charge-code-catalogue';

export const chargeCodeListPath = '/pricing-charge-codes';

const key = ['pricing', 'charge-codes'] as const;

export function refreshChargeCodeCatalogue(): void {
  invalidateAnswers(key);
}

export function useChargeCodeCatalogue(): ChargeCodeCatalogue {
  const { answer } = useAnswer(key, () => exchangeMasterData<ChargeCodeListResponseBody>(chargeCodeListPath));
  const index = useMemo(() => answer?.kind === 'outcome'
    ? chargeCodeCatalogueFromBody(answer.body) : emptyChargeCodeCatalogue, [answer]);
  return useDisplayIndex(index, emptyChargeCodeCatalogue, setCurrentChargeCodeCatalogue);
}
