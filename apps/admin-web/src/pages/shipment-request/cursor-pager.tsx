import { CursorPaginationBar, type ListCursorPaginationProps } from '../../templates/ListPageTemplate';

// 翻页条只有一份，在列表模板里（CursorPaginationBar）；这里给不走模板翻页位的地方用同一条：页面里的小表、区块，
// 以及要垫着上一页重读、自己把翻页条放进工作台 listFooter 的页。
export const CursorPager = CursorPaginationBar;

/** 页底一条，边框与留白同 ListPageTemplate 摆翻页条的那一格。 */
export function CursorPagerBar({ pagination }: { pagination: ListCursorPaginationProps }) {
  return (
    <div className="shrink-0 border-t border-idpxyz-border px-4 py-1.5">
      <CursorPager pagination={pagination} />
    </div>
  );
}

/**
 * 翻过第一页之后答出零行，说的是「这一页往后没有了」——队列里的行处理掉之后常见——不是册为空：照收窄办（catalogue-view 的
 * narrowed），页面留在就绪态，翻页条跟着留下，好往回翻；落成空态就连翻页条一起收掉了。
 */
export function pastFirstPage(pagination: ListCursorPaginationProps | undefined): boolean {
  return pagination !== undefined && pagination.page > 1;
}
