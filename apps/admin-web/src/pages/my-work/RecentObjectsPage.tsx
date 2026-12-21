import { usePersonalStorage } from '../../shell/view-scope';
import { useTabViewState } from '../../templates/workspace-view-state';
import { useEffect, useState } from 'react';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { ListPageTemplate, type ListColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import {
  clearRecentObjects,
  filterRecentObjects,
  listRecentObjects,
  recentModuleIds,
  recentObjectHash,
  type RecentObject,
} from './recent-objects';
import { InstantCell, ModuleChips, moduleTitleOf } from './shared';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';

// 页面标题与出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['recent-objects'];

// 最近对象页（票 admin-web-ux-alignment/02 第 2 条）：列本机浏览器里打开过的对象地址，行点即跳回去。
//
// 走 ListPageTemplate 而不另画一张表：黄金标准 Rule 2 要所有列表页长同一个母版形，「我的工作」两页也是列表页；
// 母版上排序 / 保存视图 / 更多筛选三个位照旧禁用 + 说明——本页的数据是本机历史，那三样没有可接的动作。
// 页头没有图标位（模板 title 收 string，改模板属票 03 地盘且票面明写不改），图标在左导航条目上，这里不重复。
//
// 数据读进 state：本页自己是这份存储唯一的写方（清空），别的地方写（外壳记一条）时人不在这页上。标签保活，回到本页不重挂，
// 所以每次本标签变成活动时重读一遍（ADR-0360 决定四）——本机存储，读一次不发请求。
// 「清空历史」走 ConfirmDialog 二次确认——它是唯一的删除入口，删的是整份历史，没有逐条删（理由见 recent-objects.ts 头注）。

const columns: ListColumn<RecentObject>[] = [
  {
    id: 'object',
    header: '编号',
    render: (row) => <span className="font-mono type-body">{row.objectId}</span>,
  },
  {
    id: 'module',
    header: '所在页面',
    render: (row) => moduleTitleOf(row.moduleId),
  },
  {
    id: 'at',
    header: '上次打开',
    className: 'w-[180px]',
    render: (row) => <InstantCell value={row.at} />,
  },
];

export function RecentObjectsPage() {
  const storage = usePersonalStorage();
  const [list, setList] = useState<RecentObject[]>(() => listRecentObjects(storage));
  const activeTab = useWorkspaceTabPanel()?.isActiveTab ?? true;
  useEffect(() => {
    if (activeTab) setList(listRecentObjects(storage));
  }, [activeTab]);
  const [keyword, setKeyword] = useTabViewState('RecentObjectsPage.keyword', '');
  const [moduleId, setModuleId] = useTabViewState<string | null>('RecentObjectsPage.moduleId', null);
  const [confirmingClear, setConfirmingClear] = useState(false);

  const rows = filterRecentObjects(list, { keyword, moduleId });
  const open = (row: RecentObject) => {
    window.location.hash = recentObjectHash(row);
  };
  const clear = () => {
    clearRecentObjects(storage);
    setList([]);
    setModuleId(null);
    setConfirmingClear(false);
  };

  return (
    <>
      <ListPageTemplate<RecentObject>
        title={info.title}
        description="你在这台电脑上最近打开过的运单、客户等对象，点一下回到它；只记在本机，换电脑不带。"
        moduleId="recent-objects"
        headerActions={
          <Button
            variant="outline"
            size="sm"
            disabled={list.length === 0}
            onClick={() => setConfirmingClear(true)}
          >
            清空历史
          </Button>
        }
        search={{ value: keyword, onChange: setKeyword, placeholder: '搜编号' }}
        filters={<ModuleChips moduleIds={recentModuleIds(list)} value={moduleId} onChange={setModuleId} />}
        filterSummary={`这台电脑上共 ${list.length} 条`}
        columns={columns}
        rows={rows}
        rowKey={(row) => `${row.moduleId}/${row.objectId}`}
        onRowClick={open}
        onRowOpen={open}
        emptyRowsNote="当前筛选条件下没有匹配的历史"
        viewState={
          list.length === 0
            ? {
                kind: 'empty',
                title: '最近还没有打开过对象',
                description: '从列表进到某个运单、客户的详情后，它会记在这里。',
              }
            : { kind: 'ready' }
        }
      />
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={confirmingClear}
        title="清空最近打开"
        message={`将删除这台电脑上的 ${list.length} 条打开记录。删的只是记录，运单、客户等本身不受影响。`}
        confirmLabel="清空"
        cancelLabel="取消"
        tone="warning"
        onConfirm={clear}
        onCancel={() => setConfirmingClear(false)}
      />
    </>
  );
}
