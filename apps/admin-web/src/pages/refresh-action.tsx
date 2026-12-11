import { Button } from '@idpxyz/ui-primitives';

/**
 * 列表页页头的「刷新」，摆在 ListPageTemplate 的 headerActions 里（ListPageTemplate 没有刷新槽，工作台模板有）：重读这一页。
 * 同页登记签登成一笔之后读签自己会重读，这一个管的是别处的变动。
 */
export function RefreshAction({ onRefresh }: { onRefresh: () => void }) {
  return (
    <Button type="button" variant="outline" size="sm" onClick={onRefresh}>
      刷新
    </Button>
  );
}
