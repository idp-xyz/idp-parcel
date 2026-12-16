import { useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { Field, ProblemText, SearchableSelect, selectClass, type PickerOption } from './PublicationFormFields';
import { fieldProblemText } from './field-problem-text';
import { splitPicked, withOwnLines, withPicked } from './picked-lines';

// 候选是随产品发布的参考配置、而租户也可以写自己的说法的那种格：勾几项（PickMany）或选一项（PickOrWrite），都留一处自己写。存的是
// 引用串，显的是标题。交付条件与客户服务规则两张表单共用。

const note = 'block type-body text-idpxyz-breadcrumb mt-1';

/** 服务端对某一项的话落在 `items[i]`；勾选框没有「第几项」，所以点名说是哪一种。 */
export function PickedItemProblems({
  items,
  pathOf,
  problems,
  titleOf,
}: {
  items: readonly string[];
  pathOf: (index: number) => string;
  problems: Record<string, string[]>;
  titleOf: (item: string) => string;
}) {
  return (
    <>
      {items.flatMap((item, index) =>
        (problems[pathOf(index)] ?? []).map((line) => (
          <span key={`${index}:${line}`} className="block type-caption text-idpxyz-danger mt-1">
            {titleOf(item)}：<ProblemText problem={fieldProblemText(line)} />
          </span>
        )),
      )}
    </>
  );
}

/**
 * 一组勾选框，外加自己写的那几行。`own`：`always` 总给自己写的地方；`leftover` 只在已经有不在候选里的内容时才给，好让人看见并
 * 删掉它，不请人去写候选之外的。
 */
export function PickMany({
  options,
  text,
  locked,
  own,
  words,
  onChange,
}: {
  options: readonly PickerOption[];
  text: string;
  locked: boolean;
  own: 'always' | 'leftover';
  /** 自己写的那一处：按钮上的字，与输入框的名字。 */
  words: { button: string; label: string };
  onChange: (text: string) => void;
}) {
  const offered = options.map((option) => option.value);
  const { picked, ownText } = splitPicked(text, offered);
  const [writing, setWriting] = useState(false);
  const showOwn = ownText !== '' || (own === 'always' && (writing || options.length === 0));
  return (
    <div className="flex flex-col gap-2">
      {options.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {options.map((option) => (
            <label key={option.value} className="inline-flex items-center gap-1 type-value text-idpxyz-text">
              <input
                type="checkbox"
                checked={picked.includes(option.value)}
                disabled={locked}
                onChange={(event) => onChange(withPicked(text, offered, option.value, event.target.checked))}
              />
              {option.label}
            </label>
          ))}
          {own === 'always' && !showOwn && !locked ? (
            <Button variant="ghost" size="sm" type="button" onClick={() => setWriting(true)}>
              {words.button}
            </Button>
          ) : null}
        </div>
      ) : null}
      {showOwn ? (
        <textarea
          className={`${selectClass} min-h-[56px]`}
          aria-label={words.label}
          value={ownText}
          disabled={locked}
          placeholder={own === 'always' ? words.label : undefined}
          onChange={(event) => onChange(withOwnLines(text, offered, event.target.value))}
        />
      ) : null}
    </div>
  );
}

const ownChoice = 'OWN';

/** 从候选里选一项，或选「自己写」再写一句。候选读不到时只剩自己写。 */
export function PickOrWrite({
  label,
  path,
  options,
  titleOf,
  loading,
  unread,
  ownOption,
  emptyOption,
  placeholder,
  value,
  problems,
  locked,
  onChange,
}: {
  label: string;
  path: string;
  options: readonly PickerOption[];
  titleOf: (value: string) => string | undefined;
  loading: boolean;
  unread: string;
  /** 「自己写」那一项的字。 */
  ownOption: string;
  /** 空值那一项的字；空着本身有意思的格给，不给就是「未选」。 */
  emptyOption?: string;
  placeholder: string;
  value: string;
  problems: Record<string, string[]>;
  locked: boolean;
  onChange: (value: string) => void;
}) {
  const [writing, setWriting] = useState(false);
  // 引用的是候选里已有更新一版的旧版：名称认得，照原样留着一项，不当成自己写的。
  const known = value === '' || options.some((option) => option.value === value) || titleOf(value) !== undefined;
  const own = !loading && (writing || options.length === 0 || !known);
  return (
    <Field label={label} path={path} problems={problems} as="div">
      {loading || options.length > 0 ? (
        <SearchableSelect
          ariaLabel={label}
          options={loading ? [] : [...options, { value: ownChoice, label: ownOption }]}
          value={own ? ownChoice : value}
          disabled={locked || loading}
          emptyLabel={emptyOption}
          unknownLabel={loading ? '正在读取候选…' : `${titleOf(value)}（旧版）`}
          onChange={(next) => {
            setWriting(next === ownChoice);
            onChange(next === ownChoice ? '' : next);
          }}
        />
      ) : null}
      {own ? (
        <Input
          value={value}
          readOnly={locked}
          aria-label={`${label}：自己写`}
          className={`type-value${options.length > 0 ? ' mt-1' : ''}`}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : null}
      {own && options.length === 0 && unread ? <span className={note}>{unread}</span> : null}
    </Field>
  );
}
