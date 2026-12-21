import { useQueries } from '@tanstack/react-query';
import { queryClient } from '../../query/client';
import { useTenantKey } from '../use-operator-binding';
import { loaderKey, useAnswer, useRetryWhenChanged } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { catalogueConditionsQuery, type CatalogueConditions, type CatalogueFacets, type CataloguePage } from '../catalogue-query';

/**
 * 状态签上的数量：在别的条件（检索词、货主、仓……）不变的前提下，每个状态各有几张。
 *
 * 读口点了名的分面，一问就带着各值的行数（不含这一维自己的筛选）。没点名的册仍一个状态问一次、只取总数。
 *
 * 答不出的状态（这一问没成）是 null：签上不写数，不写成 0。分面里没有的词是 0。`base` 不含状态这一维；`load` 要是稳定引用。
 * `refresh` 变一次重数一遍——列表重取、做完一个动作之后数量才跟得上。
 */
export function useStatusCounts<Body extends { page: CataloguePage }>(
  load: (conditions: CatalogueConditions, after: string | null) => Promise<ApiResult<Body>>,
  base: CatalogueConditions,
  dimension: string,
  values: readonly string[],
  refresh: number,
): Readonly<Record<string, number | null>> {
  const tenant = useTenantKey();
  const key = [...loaderKey('warehouse', load), 'counts', catalogueConditionsQuery(base), dimension];
  const { answer, retry } = useAnswer(key, () => load(base, null));
  const facet = answer?.kind === 'outcome' ? (answer.body as { facets?: CatalogueFacets }).facets?.[dimension] : undefined;
  // 不提供分面的旧接口按状态分别查询。某一个失败只让这一格为空并立即过期。
  const parts = useQueries({
    queries: !facet && answer?.kind === 'outcome' ? values.map(value => ({
      queryKey: [tenant, ...key, value],
      queryFn: () => load({ ...base, filters: { ...base.filters, [dimension]: [value] } }, null),
    })) : [],
  }, queryClient);
  useRetryWhenChanged(refresh, () => {
    retry();
    for (const part of parts) void part.refetch({ cancelRefetch: false });
  });
  if (answer?.kind !== 'outcome') return {};
  return Object.fromEntries(values.map((value, i) => {
    const part = parts[i]?.data;
    const count = facet ? facet.find(item => item.value === value)?.count ?? 0
      : part?.kind === 'outcome' ? part.body.page.total : null;
    return [value, count];
  }));
}
