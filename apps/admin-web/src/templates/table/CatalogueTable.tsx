import { Fragment, type ReactNode } from 'react';
import { useTabScroll } from '../workspace-view-state';
import { selectedOnPage, toggleAllOnPage, toggleSelected } from '../list-selection';
import { PageSelectAllCheckbox, checkboxClass } from '../selection-checkbox';
import { useEnterpriseTable } from './useEnterpriseTable';
import { EnterpriseRows } from './EnterpriseRows';

export interface CatalogueColumn<Row> {
  id: string;
  header: ReactNode;
  render: (row: Row) => ReactNode;
  right?: boolean;
  className?: string;
}

interface Props<Row> {
  name: string;
  rows: readonly Row[];
  rowKey: (row: Row, index: number) => string;
  onActivate?: (row: Row) => void;
  columns: CatalogueColumn<Row>[];
  rowClass?: (row: Row) => string;
  detail?: (row: Row) => ReactNode;
  selection?: {
    selected: ReadonlySet<string>;
    onChange: (next: Set<string>) => void;
    allLabel: string;
    label: (row: Row) => string;
  };
}

// 页面自己提供操作栏、筛选或行内详情时，只渲染表格，避免再套一层工作台。
export function CatalogueTable<Row>({ name, rows, rowKey, columns, selection, rowClass, detail, onActivate }: Props<Row>) {
  const scroll = useTabScroll('catalogue.' + name, rows.length > 0);
  const grid = useEnterpriseTable({ name, rows, rowKey, columns, selection, scrollRef: scroll.ref, surface: 'editor' });
  const keys = grid.rows.map(r => r.id);
  const count = grid.columns.length + (selection ? 1 : 0);
  const toggle = selection && ((key: string) => selection.onChange(toggleSelected(selection.selected, key)));
  return (
    <div className="min-w-0">
      <div className="flex justify-end">{grid.settings}</div>
      <div {...scroll} className="max-h-[65vh] overflow-auto">
        <table className="w-full type-body" style={grid.tableStyle}>
          {grid.colgroup}
          <thead className="sticky top-0 z-10 bg-idpxyz-editor text-left text-idpxyz-textMuted">
            <tr>
              {selection && (
                <th scope="col" className="w-8 py-1" style={grid.cell(null, true)}>
                  <PageSelectAllCheckbox
                    label={selection.allLabel}
                    state={selectedOnPage(selection.selected, keys)}
                    disabled={!keys.length}
                    onToggle={() => selection.onChange(toggleAllOnPage(selection.selected, keys))}
                  />
                </th>
              )}
              {grid.columns.map(c => (
                <th key={c.id} scope="col" className={`py-1 pr-3 font-normal ${c.right ? 'text-right' : ''}`} style={grid.cell(c.id, true)}>
                  {c.header}{grid.handle(c.id)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <EnterpriseRows rows={grid.rows} columns={count} scrollRef={scroll.ref} toggle={toggle}>
              {(row, model, props) => {
                const extra = detail?.(row);
                return (
                  <Fragment key={model.id}>
                    <tr {...props} aria-rowindex={detail ? undefined : props['aria-rowindex']}
                      tabIndex={selection || onActivate ? 0 : undefined}
                      aria-expanded={onActivate && detail ? extra != null : undefined}
                      onClick={onActivate ? () => onActivate(row) : undefined}
                      onKeyDown={event => {
                        if (event.target === event.currentTarget && event.key === 'Enter') onActivate?.(row);
                      }}
                      className={`border-t border-idpxyz-border align-top ${onActivate ? 'cursor-pointer' : ''} ${rowClass?.(row) ?? ''}`}>
                      {selection && (
                        <td className="py-1.5" style={grid.cell(null)} onClick={event => event.stopPropagation()}>
                          <input type="checkbox" className={checkboxClass} aria-label={selection.label(row)}
                            checked={model.getIsSelected()} onChange={() => toggle?.(model.id)} />
                        </td>
                      )}
                      {grid.columns.map(c => (
                        <td key={c.id} className={`py-1.5 pr-3 ${c.right ? 'text-right' : ''} ${c.className ?? ''}`} style={grid.cell(c.id)}>
                          {c.render(row)}
                        </td>
                      ))}
                    </tr>
                    {extra != null && <tr><td colSpan={count} className="pb-3">{extra}</td></tr>}
                  </Fragment>
                );
              }}
            </EnterpriseRows>
          </tbody>
        </table>
      </div>
    </div>
  );
}
