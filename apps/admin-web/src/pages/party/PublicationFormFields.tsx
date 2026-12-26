import { useEffect, useState, type ReactNode } from 'react';
import { loaderKey, useAnswer } from '../../query/answers';
import { partyAnswersDomain } from './party-writes';
import { FieldLabel, LabeledField } from '../../components/FieldHelp';
import { Button, Combobox, Input } from '@idpxyz/ui-primitives';
import {
  accessRefusalHeadline,
  accessRefusalStatus,
  accessRefusalTitle,
  isOperatorRefusal,
} from '../../auth/access-refusal';
import type { ApiResult } from '../catalogue-api';
import { fieldProblemText, type FieldProblemText } from './field-problem-text';
import {
  vocabularyOptions,
  type CommercialObjectKindName,
  type PublicationVocabularyResponseBody,
} from './publication-draft-api';
import {
  currentSearchKey,
  noneLabel,
  searchItemsOf,
  unknownLabelOf,
  usesSearchList,
  valueOfSearchKey,
} from './searchable-options';

/**
 * 发布表单组件件的共享层（票 admin-write-faces/22）：各册逐字段表单此前各自留一份的 Field / Problems / RowFrame /
 * useLoaded / ReferencePicker / VocabularySelect / vocabularyPlaceholder，这里各只有一份，各册表单全从这里导入。
 *
 * **为什么现在才抬**：伞票 07 让各册表单并行写，纪律是「不跨文件借私有件」——那时抬共享层会让并行的会话撞同一个文件；
 * 代价是每张表单各留一份同形副本，各票的非作者评审都点了同一条 Duplicated Code。表单落齐之后一次抬齐，就是本文件。
 *
 * **一条显示规则只在这里定**：一格 = 标签 + 控件 + 服务端点名到这条路径的问题（构造门原话，逐条列出，不改写）。标签上
 * 不挂 JSON 路径（票 group-legal-entities-uiux/02 推翻了票 22 定的「抬齐后一律显」）：票 22 要的是让操作者把公共半边
 * 列出的「未认领路径」与眼前的格对上，代价是每格都挂一串实现名；而未认领的路径按定义没有哪一格认领它，对上它靠的是
 * 子表行头的「第 n 行」与格名，不靠格旁的路径原词。路径只在未认领区随问题一起显。
 * **凡认领了的路径都要有一处渲染**（票 22 判据 3）：Field 渲染自己那条（及别名路径），RowFrame 渲染行本身
 * 那条，节根那条由表单用 Problems 直接挂在节标题下——认领了却没渲染，服务端点到那一格就被静默吞掉。
 *
 * **本文件不算摘要、不裁任何门、不内置任何一格枚举**（伞票 07 硬句）：VocabularySelect 的选项只由服务端词表的码生成，
 * 中文词表只作装饰；ReferencePicker 的候选只由读面生成，读不到退回手填。不预选：「未选」是一个空值状态，不是默认值。
 */

export const fieldLabel = 'block type-body text-idpxyz-text mb-1';

/** 可增删行的格的标签：只有一行时就是词本身；多于一行才带行号——问题清单要点得出是哪一行。 */
export function rowLabel(word: string, index: number, count: number): string {
  return count > 1 ? `${word}（第 ${index + 1} 行）` : word;
}
export const selectClass =
  'w-full rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 py-1.5 type-value ' +
  'text-idpxyz-text focus:outline-none focus:border-idpxyz-accent disabled:opacity-60';

/**
 * 一条问题：先给配置员读得懂的中文，服务端原话收进可展开的「原话」，排查时还对得上日志（译法见 field-problem-text.ts）。
 * 原话本就是中文白话时不再显第二遍。
 */
export function ProblemText({ problem }: { problem: FieldProblemText }) {
  return (
    <>
      {problem.text}
      {problem.original ? (
        <details className="inline-block ml-1 align-top text-idpxyz-breadcrumb">
          <summary className="cursor-pointer select-none">原话</summary>
          <span className="font-mono break-all">{problem.original}</span>
        </details>
      ) : null}
    </>
  );
}

/** 服务端（或本地编不进类型）点名的那一格的问题，逐条挂在格下；没有问题就不占位。 */
export function Problems({ lines }: { lines?: readonly string[] }) {
  if (!lines || lines.length === 0) return null;
  if (lines.length === 1)
    return (
      <span className="mt-1 block type-body text-idpxyz-danger">
        <ProblemText problem={fieldProblemText(lines[0])} />
      </span>
    );
  return (
    <ul className="type-body text-idpxyz-danger list-disc ml-4 mt-1">
      {lines.map((line) => (
        <li key={line}>
          <ProblemText problem={fieldProblemText(line)} />
        </li>
      ))}
    </ul>
  );
}

/**
 * 几条路径的问题合到一处显：一个控件对应服务端几个键（对象 + 版本一起选那种）时用。不再在每条前挂路径——控件只有
 * 一个，路径对配置员没有信息；两个键答同一句时只显一条。原话里仍看得到是哪个键。
 */
export function PathProblems({ problems, paths }: { problems: Record<string, string[]>; paths: readonly string[] }) {
  const lines = [...new Set(paths.flatMap((path) => problems[path] ?? []))];
  return <Problems lines={lines} />;
}

/**
 * 一格：标签、控件、服务端点名到这条路径（及 `alsoPaths` 里各别名路径）的问题。
 *
 * 路径只用来认领问题，不显在标签上：读表单的是运营配置员，`legalEntities[0].revision` 一类实现名对他没有信息。
 * 服务端点名了一条没有任何一格认领的路径时，路径才是定位信息，那时由各表单的未认领问题区连路径一起显。
 *
 * `as="div"`：几格的控件是一组按钮时用 div 不用 label——label 会把点标题读成点第一个按钮。`silent`：给「格就是行」的那种，
 * 问题已由外层 RowFrame 显在行上，这里不再显一遍；认领仍在行那条路径上，不因此少一处渲染。
 */
export function Field(props: {
  label: string;
  help?: string;
  helpLabel?: string;
  path: string;
  problems: Record<string, string[]>;
  alsoPaths?: readonly string[];
  as?: 'label' | 'div';
  silent?: boolean;
  children: ReactNode;
}) {
  const { label, help, helpLabel, path, problems, alsoPaths = [], as = 'label', silent = false, children } = props;
  const lines = silent ? [] : [path, ...alsoPaths].flatMap((candidate) => problems[candidate] ?? []);
  // 目录加载或输入时说明可能变化。保持控件结构稳定，避免首字符触发重挂而丢失焦点。
  if ('help' in props) {
    return (
      <div className="min-w-0" data-field-path={path}>
        <LabeledField label={label} help={help} helpLabel={helpLabel} labelClassName={fieldLabel}>{children}</LabeledField>
        <Problems lines={lines} />
      </div>
    );
  }
  const Wrapper = as;
  return (
    <Wrapper className="block min-w-0" data-field-path={path} data-wrong={lines.length ? '' : undefined}>
      <span className={fieldLabel}><FieldLabel label={label} /></span>
      {children}
      <Problems lines={lines} />
    </Wrapper>
  );
}

/**
 * 子表的一行：几格并排 + 删行，行本身那条路径（`rows[i]`）的问题显在行下——各格立得住而行拼不成时服务端点名整行，
 * 那条要显在行下不是显成别处的问题。
 */
export function RowFrame({
  path,
  problems,
  locked,
  columns = 'grid-cols-[1fr_2fr_auto]',
  title,
  onRemove,
  children,
}: {
  path: string;
  problems: Record<string, string[]>;
  locked: boolean;
  columns?: string;
  /** 格子多、一行排不下的给抬头：抬头那一行放「去掉」，格子在下面排两列。 */
  title?: string;
  onRemove: () => void;
  children: ReactNode;
}) {
  const remove = (
    <Button variant="outline" size="sm" type="button" disabled={locked} onClick={onRemove}>
      去掉
    </Button>
  );
  return (
    <div className="rounded border border-idpxyz-border p-3 flex flex-col gap-2">
      {title ? (
        <>
          <div className="flex items-center justify-between type-body text-idpxyz-breadcrumb">
            {title}
            {remove}
          </div>
          <div className="grid grid-cols-2 gap-3 items-start">{children}</div>
        </>
      ) : (
        <div className={`grid ${columns} gap-2 items-start`}>
          {children}
          <div className="pt-6">{remove}</div>
        </div>
      )}
      <Problems lines={problems[path]} />
    </div>
  );
}

/**
 * 读面与词表都是目录，表单打开时取一份，不随每次击键重取。经取数层读（ADR-0360）：同一个读函数在几张表单、几页之间
 * 共用一份缓存，新鲜期内再打开不再问；参与方的写口答到后整域作废（api.ts），刚发布的版本下次打开表单就在。`load` 要是
 * 稳定引用（模块级函数）：缓存按读函数本身认，写成内联箭头每次渲染都是一份新缓存、永远答不上来。
 */
export function useLoaded<Body>(
  load: () => Promise<ApiResult<Body>>,
  options?: {
    /** 读面属别的域时给那个域（价卡目录归定价），那个域的写口作废时这份才跟着过期；不给是参与方。 */
    domain?: string;
    /** 打开时必现问一遍，问到之前不给缓存那份（query/answers.ts 的同名选项）。 */
    fresh?: boolean;
  },
): ApiResult<Body> | null {
  return useAnswer(loaderKey(options?.domain ?? partyAnswersDomain, load), load, { fresh: options?.fresh }).answer;
}

export interface PickerOption {
  value: string;
  label: string;
}

/**
 * 引用候选的选单（票 party-commercial-uiux/20）：候选不多用原生下拉，多了换成带搜索框的选单，名字和标识都能搜。两种形态
 * 的行为一致：第一项是「未选」，当前值是手填的、候选里没有时保留为一项，选出来的只是引用串，在不在册仍由服务端判。
 * 判据（多少算多）与搜索键的拼法在 searchable-options.ts。
 */
export function SearchableSelect({
  options,
  value,
  onChange,
  disabled,
  unknownNote,
  unknownLabel,
  ariaLabel,
  emptyLabel = noneLabel,
}: {
  options: readonly PickerOption[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** 选单自己的读屏名。外面的格是 label 时不用给；格是 div（里面还有别的控件）时要给，不然选单没有名字。 */
  ariaLabel?: string;
  /** 当前值不在候选里时那一项的括注，例「手填，不在读面上」；不给就只显值。 */
  unknownNote?: string;
  /** 值本身不好读（对象与版本合成的键）时，那一项的整句显示；给了就压过括注。 */
  unknownLabel?: string;
  /** 空值那一项的字。空着本身有意思的格（「全部类型」）给；不给就是「未选」。 */
  emptyLabel?: string;
}) {
  if (!usesSearchList(options.length)) {
    const known = options.some((option) => option.value === value);
    return (
      <select
        className={selectClass}
        aria-label={ariaLabel}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{emptyLabel}</option>
        {!known && value !== '' ? <option value={value}>{unknownLabel ?? unknownLabelOf(value, unknownNote)}</option> : null}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }
  const items = searchItemsOf(options, value, unknownNote, unknownLabel, emptyLabel);
  const combobox = (
    <Combobox
      options={items.map((item) => ({ value: item.key, label: item.label }))}
      value={currentSearchKey(items, value)}
      onValueChange={(key) => onChange(valueOfSearchKey(items, key))}
      placeholder={emptyLabel}
      searchPlaceholder="搜索名称或标识"
      emptyText="没有匹配的候选"
      disabled={disabled}
      triggerClassName="h-[33px] type-value"
    />
  );
  // 上游的搜索选单不收读屏名，给了名字就包一层组来带。
  return ariaLabel === undefined ? (
    combobox
  ) : (
    <div role="group" aria-label={ariaLabel}>
      {combobox}
    </div>
  );
}

/** ReferencePicker 两种取数方式共有的那半：格、候选转写与各句措辞。 */
export interface ReferencePickerFaceProps<Body> {
  label: string;
  path: string;
  problems: Record<string, string[]>;
  value: string;
  locked: boolean;
  onChange: (value: string) => void;
  optionsOf: (body: Body) => PickerOption[];
  emptyNote: string;
  readFace: string;
  /** 读面不可用时手填框的占位。 */
  manualPlaceholder?: string;
  /** 候选非空时挂在选单下的一句；不给就不占位。 */
  optionsNote?: string;
  /** 当前值不在候选里时那一项的括注。 */
  unknownNote?: string;
  /**
   * 读面答了、候选却是空的：改成手填，不再只留一个空下拉。给「引用可以先占上、名册以后再登记」的格，
   * 例如价格政策的定价方案。不给则维持空下拉加 emptyNote。
   */
  manualWhenEmpty?: boolean;
}

/**
 * 从读面选一条引用。读面答了业务答案就给选单（不按状态过滤——表单不裁，状态显在选项里由人看）；读面在
 * 未配置那堵墙前或读不到时退回手填并说明原因。选出来的只是引用串，在不在册、立不立得住仍由服务端判。
 * 手填时若当前值不在候选里，选单照样保留它作一项，免得读面刷新把人填好的东西静默清掉。
 *
 * 三处可选的整句顶替（`manualPlaceholder` / `optionsNote` / `unknownNote`）只为价卡目录那一格：它的引用串有固定形状
 * （`planId@planVersion`）、候选非空时还要提醒「照目录行上的方向填」、把读面叫「目录」——都是措辞不是形状，抬共享层
 * 不改一字显示文案，所以给句子留口而不另留一份 Picker。
 *
 * 这一份自己读（`load`，读一次只读一次）；调用方手上已经有那份读面答案时用 ReferencePickerFor 把答案交进来，
 * 免得同一册在一张表单里被读两三遍（票 admin-web-group-legal-entities/13 第 5 条）。
 */
export function ReferencePicker<Body>({
  load,
  domain,
  ...face
}: ReferencePickerFaceProps<Body> & {
  load: () => Promise<ApiResult<Body>>;
  /** 读面属别的域时给那个域（useLoaded 的同名选项）。 */
  domain?: string;
}) {
  const answer = useLoaded(load, { domain });
  return <ReferencePickerFor answer={answer} {...face} />;
}

/**
 * 收一份已取回的读面答案的 ReferencePicker：候选、手填退路与各句措辞同上，只是不自己读。`answer` 为 null 即
 * 「还在读」——页面持有的列表答案首取回来之前就是它，措辞与自己读那份同一句。
 */
export function ReferencePickerFor<Body>({
  answer,
  label,
  path,
  problems,
  value,
  locked,
  onChange,
  optionsOf,
  emptyNote,
  readFace,
  manualPlaceholder = '引用串（读面不可用时手填）',
  optionsNote,
  unknownNote = '手填，不在读面上',
  manualWhenEmpty = false,
}: ReferencePickerFaceProps<Body> & { answer: ApiResult<Body> | null }) {
  if (answer?.kind === 'outcome') {
    const options = optionsOf(answer.body);
    if (options.length === 0 && manualWhenEmpty) {
      return (
        <Field label={label} path={path} problems={problems}>
          <Input
            value={value}
            disabled={locked}
            className="font-mono type-value"
            placeholder={manualPlaceholder}
            onChange={(event) => onChange(event.target.value)}
          />
          <span className="block type-body text-idpxyz-breadcrumb mt-1">{emptyNote}</span>
        </Field>
      );
    }
    const note = options.length === 0 ? emptyNote : optionsNote;
    return (
      <Field label={label} path={path} problems={problems}>
        <SearchableSelect options={options} value={value} disabled={locked} onChange={onChange} unknownNote={unknownNote} />
        {note !== undefined ? <span className="block type-body text-idpxyz-breadcrumb mt-1">{note}</span> : null}
      </Field>
    );
  }

  return (
    <Field label={label} path={path} problems={problems}>
      <Input
        value={value}
        disabled={locked || answer?.kind === 'notGranted'}
        className="font-mono type-value"
        placeholder={manualPlaceholder}
        onChange={(event) => onChange(event.target.value)}
      />
      <span className="block type-body text-idpxyz-breadcrumb mt-1">
        {answer === null
          ? `正在读${readFace}…`
          : answer.kind === 'unconfigured'
            ? `暂时读不到${readFace}（接入渠道未配置），先手填标识；标识对不对由服务端在发布时检查。`
            : answer.kind === 'notGranted'
              ? `没有查看${readFace}的权限，不能从名册里选。请管理员在「操作者与授予」里加上查阅权限。`
              : isOperatorRefusal(answer)
                ? `暂时读不到${readFace}（${accessRefusalTitle(answer.kind)}）。重新登录后再选。`
              : `${readFace}读不到，先手填；引用在不在册由服务端发布时判。`}
      </span>
    </Field>
  );
}

/**
 * 封闭集下拉：选项 = 服务端词表（票 20）那一集的码 × 本页中文词表；词表没收录的码原样示出。词表在未配置那堵墙前
 * （403）、调用方问题、未形成答案、没到达、或答复里没有这一集时都**显占位不显码**——表单不内置任何一格，内置一份
 * 就是同一封闭集的第二份写法。不预选：「未选」是一个空值状态，不是默认值。
 *
 * `codes` 为 null 即「词表里没有这一集」（缺席与空数组分开：空数组是有这一集但今天没给码）。`kind` 只用来把读口的
 * 查询串写进占位说明；某册那句说明要换措辞的，给 `unavailableNote` 整句顶替。
 */
export function VocabularySelect({
  label,
  path,
  setName,
  kind,
  codes,
  vocabulary,
  labels,
  problems,
  value,
  locked,
  onChange,
  unavailableNote,
}: {
  label: string;
  path: string;
  setName: string;
  kind: CommercialObjectKindName;
  codes: string[] | null;
  vocabulary: ApiResult<PublicationVocabularyResponseBody> | null;
  labels: Record<string, string>;
  problems: Record<string, string[]>;
  value: string;
  locked: boolean;
  onChange: (value: string) => void;
  unavailableNote?: string;
}) {
  if (codes !== null) {
    const options = vocabularyOptions(codes, labels);
    const known = options.some((option) => option.value === value);
    return (
      <Field label={label} path={path} problems={problems}>
        <select className={selectClass} value={value} disabled={locked} onChange={(event) => onChange(event.target.value)}>
          <option value="">未选</option>
          {!known && value !== '' ? <option value={value}>{value}（不在词表上）</option> : null}
          {options.map((option) => (
            // 码是给系统认的；有中文说法就只显中文，没有（词表新加了一格、页面还没配词）才显码。
            <option key={option.value} value={option.value} title={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {options.length === 0 ? (
          <span className="block type-body text-idpxyz-breadcrumb mt-1">服务端暂时没有提供这一格的可选项。</span>
        ) : null}
      </Field>
    );
  }

  return (
    <Field label={label} path={path} problems={problems}>
      <select className={selectClass} value="" disabled>
        <option value="">{vocabularyPlaceholder(vocabulary, setName)}</option>
      </select>
      <span className="block type-body text-idpxyz-breadcrumb mt-1">
        {/* 可选项只从服务端词表读口取，表单不内置枚举、不自造码；读到之前这一格选不了，留空送预览由服务端点名。 */}
        {unavailableNote ?? '可选项由服务端提供，还没读到时这一格暂时选不了。'}
      </span>
    </Field>
  );
}

/** 词表就绪前下拉里那一句占位：按五格结果代数各写一句，答了业务答案却没有这一集也算未就绪。 */
export function vocabularyPlaceholder(answer: ApiResult<PublicationVocabularyResponseBody> | null, setName: string): string {
  if (answer === null) return '正在读取可选项…';
  switch (answer.kind) {
    case 'outcome':
      return '暂无可选项';
    case 'unconfigured':
      return '暂时读不到可选项（接入渠道未配置）';
    case 'loginRequired':
    case 'notGranted':
      return `暂时读不到可选项（${accessRefusalTitle(answer.kind)}）`;
    case 'callerProblem':
      return `暂时读不到可选项（请求有误）`;
    case 'noAnswer':
      return `暂时读不到可选项（服务端出错）`;
    case 'transport':
      return '暂时读不到可选项（连不上服务）';
  }
}
