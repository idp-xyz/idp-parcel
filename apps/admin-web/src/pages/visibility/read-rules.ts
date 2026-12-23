// 整本读一册可见性规则。
import type { ApiResult } from '../catalogue-api';
import { everyPage } from '../customs/every-page';
import { listVisibilityCatalogues, visibilityCatalogueConditions, type VisibilityCatalogueKind, type VisibilityCatalogueListResponseBody } from './catalogue-api';

type RowOf<Kind extends VisibilityCatalogueKind> = Extract<VisibilityCatalogueListResponseBody, { kind: Kind }>['catalogues'][number];
/** 一本册的每一条。写口登之前也拿它再读一遍，看有没有人刚登过。 */
export const readRules = <Kind extends VisibilityCatalogueKind>(kind: Kind): Promise<ApiResult<RowOf<Kind>[]>> =>
  everyPage(
    (after) => listVisibilityCatalogues(visibilityCatalogueConditions(kind, { pageSize: 200 }), after),
    (body) => body.catalogues as readonly unknown[] as readonly RowOf<Kind>[],
  );
