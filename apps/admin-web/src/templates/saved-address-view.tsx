import { usePersonalStorage } from '../shell/view-scope';
import { useEffect, useState, type ReactNode } from 'react';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { Button, Input } from '@idpxyz/ui-primitives';
import { hashBelongsToTab } from '../shell/workspace-state';
import { addressQueryWithoutView, hashForSavedView } from './address-query';
import { useOwnAddressChange } from './use-own-address-change';
import {
  defaultSavedViewFor,
  listSavedViews,
  saveView,
  savedViewIdFromHash,
  type SavedView,
} from '../pages/my-work/saved-views';

// 列表上的「保存视图」：存的是这张列表地址上的筛选（检索词、页签，以及页面已经写进地址的条件），
// 记在本机。选中一份就把地址换回去，页面按地址读回。只活在内存里、没写进地址的筛选不在这一份里。
// 「保存的视图」「最近打开」自己不存自己。

const skippedModules = new Set(['saved-views', 'recent-objects', 'workbench']);

export interface SavedAddressQuery {
  query: string;
}

export function savedAddressQuery(value: unknown): SavedAddressQuery | null {
  if (typeof value !== 'object' || value === null) return null;
  const query = (value as { query?: unknown }).query;
  return typeof query === 'string' ? { query } : null;
}

function replaceHash(next: string): void {
  if (window.location.hash === next) return;
  window.history.replaceState(window.history.state, '', next);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

function viewFor(storage: ReturnType<typeof usePersonalStorage>, moduleId: string, id: string): SavedView | null {
  return listSavedViews(storage).find((view) => view.id === id && view.moduleId === moduleId) ?? null;
}

function applyStored(moduleId: string, view: SavedView): void {
  const stored = savedAddressQuery(view.state);
  if (!stored) return;
  if (addressQueryWithoutView(window.location.hash) === stored.query) return;
  replaceHash(hashForSavedView(moduleId, stored.query, view.id));
}

export function useAddressSavedViews(
  moduleId: string | undefined,
  enabled: boolean,
): {
  props:
    | { current: string | null; list: { id: string; label: string }[]; onSave: () => void; onSelect: (id: string) => void }
    | undefined;
  dialog: ReactNode;
} {
  const storage = usePersonalStorage();
  const active = enabled && moduleId !== undefined && !skippedModules.has(moduleId);
  const tabId = useWorkspaceTabPanel()?.tabId;
  const [hash, setHash] = useState(() => (typeof window === 'undefined' ? '' : window.location.hash));
  const [views, setViews] = useState<SavedView[]>([]);
  const [naming, setNaming] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [name, setName] = useState('');

  useOwnAddressChange(() => setHash(window.location.hash));

  // 只带 view id 的跳转在捕获阶段补上存下的查询串，冒泡阶段听地址的检索词读到的就是补完的地址。
  // 等这次渲染之后再补，保活的列表已经按空筛选重算了。地址上已经有筛选（人改过，或跳转本身带了查询串）不动。
  useEffect(() => {
    if (!active || !moduleId) return;
    const listener = () => {
      const current = window.location.hash;
      if (tabId !== undefined && !hashBelongsToTab(current, tabId)) return;
      if (addressQueryWithoutView(current) !== '') return;
      const id = savedViewIdFromHash(current);
      if (!id) return;
      const named = viewFor(storage, moduleId, id);
      if (named) applyStored(moduleId, named);
    };
    window.addEventListener('hashchange', listener, true);
    return () => window.removeEventListener('hashchange', listener, true);
  }, [active, moduleId, tabId]);

  useEffect(() => {
    if (!active || !moduleId) return;
    setViews(listSavedViews(storage).filter((view) => view.moduleId === moduleId));
    const id = savedViewIdFromHash(window.location.hash);
    if (id) {
      const named = viewFor(storage, moduleId, id);
      if (named) applyStored(moduleId, named);
      return;
    }
    if (addressQueryWithoutView(window.location.hash) !== '') return;
    const fallback = defaultSavedViewFor(storage, moduleId);
    if (fallback) applyStored(moduleId, fallback);
  }, [active, moduleId]);

  if (!active || !moduleId) return { props: undefined, dialog: null };

  const current = savedViewIdFromHash(hash);
  const reload = () => setViews(listSavedViews(storage).filter((view) => view.moduleId === moduleId));

  const dialog = naming ? (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/45 px-4" role="presentation">
      <form
        role="dialog"
        aria-labelledby="save-view-title"
        className="w-full max-w-sm rounded-md border border-idpxyz-border bg-idpxyz-sidebar p-4 shadow-xl"
        onSubmit={(event) => {
          event.preventDefault();
          const saved = saveView(storage, {
            moduleId,
            name,
            state: { query: addressQueryWithoutView(window.location.hash) } satisfies SavedAddressQuery,
          });
          if (!saved || !viewFor(storage, moduleId, saved.id)) {
            setSaveError(true);
            return;
          }
          setNaming(false);
          setName('');
          reload();
          replaceHash(hashForSavedView(moduleId, addressQueryWithoutView(window.location.hash), saved.id));
        }}
      >
        <h2 id="save-view-title" className="type-body font-medium text-idpxyz-textBright">
          保存当前筛选
        </h2>
        <p className="mt-1 type-caption text-idpxyz-textMuted">存在这台电脑上，换一台就没有了。起个认得出的名字。</p>
        {saveError && <p role="alert" className="mt-2 text-idpxyz-danger">未能保存视图，请检查浏览器存储空间和权限。</p>}
        <Input
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="例如：待受理的运单"
          className="mt-3"
        />
        <div className="mt-3 flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setNaming(false)}>
            取消
          </Button>
          <Button type="submit" size="sm" disabled={name.trim() === ''}>
            保存
          </Button>
        </div>
      </form>
    </div>
  ) : null;

  return {
    dialog,
    props: {
      current: views.some((view) => view.id === current) ? current : null,
      list: views.map((view) => ({ id: view.id, label: view.isDefault ? `${view.name}（默认）` : view.name })),
      onSave: () => {
        setSaveError(false);
        setName('');
        setNaming(true);
      },
      onSelect: (id) => {
        const picked = viewFor(storage, moduleId, id);
        if (picked) applyStored(moduleId, picked);
      },
    },
  };
}
