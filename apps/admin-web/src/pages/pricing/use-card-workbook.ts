import { useMemo } from 'react';
import { useAnswer } from '../../query/answers';
import { readPriceCardWorkbook } from './api';
import { workbookToDocument } from './card-form/document';
import { baseRateGrid, parsePriceCardContent, type BaseRateGrid, type PriceCardContentView } from './price-card-content';
import { pricingAnswersDomain } from './pricing-writes';
import { useChargeCodeCatalogue } from './use-charge-code-catalogue';

/** 一版价卡写了什么，从工作簿读：草稿和册上的都读得到，两边同一种说法才比得了。 */
export function useCardWorkbook(planId: string, version: string, digest: string, enabled: boolean) {
  const { answer, retry } = useAnswer([pricingAnswersDomain, 'price-card-workbook', planId, version, digest], () => readPriceCardWorkbook(planId, version), { enabled });
  const catalogue = useChargeCodeCatalogue();
  const workbook = answer?.kind === 'outcome' && answer.body.outcome === 'WORKBOOK' ? answer.body.workbook : undefined;
  const { view, grid } = useMemo((): { view: PriceCardContentView | null; grid: BaseRateGrid | null } => {
    if (!workbook) return { view: null, grid: null };
    try {
      const document = workbookToDocument(workbook);
      return { view: parsePriceCardContent(document), grid: baseRateGrid(document) };
    } catch {
      return { view: null, grid: null };
    }
  }, [workbook, catalogue]);
  return { asked: answer !== null, workbook, view, grid, retry };
}
