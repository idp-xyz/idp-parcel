import { createContext, useContext, useMemo } from 'react';
import { useDisplayIndex } from '../query/display-index';
import { listCountries, listCurrencies } from './reference-data/api';
import { useCatalogue } from './reference-data/use-catalogue';
import { emptyRefdataNames, refdataNamesFromAnswers, setCurrentRefdataNames } from './refdata-names';

export const RefdataNamesContext = createContext(emptyRefdataNames);

// 外壳和国家、币种页共用同一份读模型。同步格式化函数仍从当前显示用的索引取译名。
export function useRefdataCatalogue() {
  const { answer: countries } = useCatalogue(listCountries);
  const { answer: currencies } = useCatalogue(listCurrencies);
  const names = useMemo(() => refdataNamesFromAnswers(countries, currencies).names, [countries, currencies]);
  return useDisplayIndex(names, emptyRefdataNames, setCurrentRefdataNames);
}

export function useRefdataNames() {
  return useContext(RefdataNamesContext);
}
