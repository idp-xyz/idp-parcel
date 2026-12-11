import { useEffect, useState, type ReactNode } from 'react';
import { Input } from '@idpxyz/ui-primitives';
import { generateReadableId } from '../../components/guided-form/guided-forms';
import { statusToneText } from '../../components/status-tone';
import { useScopeNames } from './ScopeNames';
import { scopeText } from './scope-names';

// 放行与改归范围两张对话框共用的格：带必填星与说明的一格，以及对象范围的选法。

export function Field({ label, hint, action, children }: { label: string; hint: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="flex items-baseline justify-between gap-3 type-body text-idpxyz-textBright">
        <span>
          {label} <span className={statusToneText.danger}>*</span>
        </span>
        {action}
      </span>
      <span className="mt-1 block">{children}</span>
      <span className="mt-1 block type-caption leading-5 text-idpxyz-textMuted">{hint}</span>
    </label>
  );
}

// 下拉里「填写一个新的范围」那一项的值；真的范围名不会是它。
const newScope = '__new-scope__';

const selectClass =
  'w-full rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 py-1.5 type-value text-idpxyz-text focus:outline-none focus:border-idpxyz-accent';

/**
 * 对象范围从已有的里选，下拉里写的是名称；要归进一个还没有的范围才新建。新建时编号由系统给出（改得掉——阶段评审已经定过
 * 编号的照评审记录填），人要想的只是它叫什么：让人照着一串引用手敲，敲错的那一行登得进去却永远对不上区间。
 * 名称那一格只在 onNewName 给了时才有：起名要放行写入的授予，没有这项授予的人新建的范围先没有名称。
 */
export function ScopeSelect({
  scopes,
  value,
  onChange,
  newName,
  onNewName,
}: {
  scopes: readonly string[];
  value: string;
  onChange: (next: string) => void;
  newName?: string;
  onNewName?: (next: string) => void;
}) {
  const names = useScopeNames();
  const [typing, setTyping] = useState(scopes.length === 0);
  const startNew = () => {
    setTyping(true);
    onChange(generateReadableId('PILOT-SCOPE'));
  };
  // 一个范围都还没有时一上来就是新建，编号同样先给出一个。只在挂上时做一次：之后人清空了就由他清空。
  useEffect(() => {
    if (scopes.length === 0 && value === '') onChange(generateReadableId('PILOT-SCOPE'));
  }, []);
  return (
    <>
      {scopes.length > 0 ? (
        <select
          className={selectClass}
          value={typing ? newScope : value}
          onChange={(event) => {
            if (event.target.value === newScope) {
              startNew();
            } else {
              setTyping(false);
              onChange(event.target.value);
            }
          }}
        >
          <option value="">请选择…</option>
          {scopes.map((scope) => (
            <option key={scope} value={scope}>
              {scopeText(names, scope)}
            </option>
          ))}
          <option value={newScope}>新建一个范围…</option>
        </select>
      ) : null}
      {typing ? (
        <span className={`grid gap-2 sm:grid-cols-2 ${scopes.length > 0 ? 'mt-2' : ''}`}>
          {onNewName ? (
            <span className="block">
              <span className="block type-caption text-idpxyz-textMuted">名称</span>
              <Input value={newName ?? ''} placeholder="例如：运营决定 第二版" className="mt-0.5 type-value" onChange={(event) => onNewName(event.target.value)} />
            </span>
          ) : null}
          <span className="block">
            <span className="block type-caption text-idpxyz-textMuted">编号（系统已生成，一般不用改）</span>
            <Input
              value={value}
              placeholder="pilot-scope/intake@v2"
              className="mt-0.5 font-mono type-value"
              onChange={(event) => onChange(event.target.value)}
            />
          </span>
        </span>
      ) : null}
    </>
  );
}

/** 依据一格右上角的「引用最近的 Go 决定」；没有可引的就不摆。 */
export function BasisSuggestion({ suggestion, onPick }: { suggestion?: string; onPick: (text: string) => void }) {
  if (suggestion === undefined) return undefined;
  return (
    <button type="button" className="type-caption text-idpxyz-accent hover:underline" onClick={() => onPick(suggestion)}>
      引用最近的 Go 决定
    </button>
  );
}
