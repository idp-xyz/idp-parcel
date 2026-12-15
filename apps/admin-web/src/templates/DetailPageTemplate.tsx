import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import {
  PageHeader,
  PageHeaderContent,
  PageHeaderTitle,
  PageHeaderDescription,
  PageHeaderActions,
} from '@idpxyz/ui-patterns';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Timeline,
} from '@idpxyz/ui-primitives';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { reportObjectTabName } from '../shell/object-tab-names';
import { StateSlot, type TemplateViewState, type StateSlotProps } from './state-slot';
import type { DetailField, AuditEntry } from './types';
import {
  resolveWorkspaceTabs,
  type ResolvedWorkspaceTab,
  type WorkspaceTabId,
  type WorkspaceTabInput,
} from './workspace-tabs';
import { WorkspaceTabLabel } from './workspace-tab-icons';
import { TabCountBadge } from '../components/TabCountBadge';

/** 业务区块：一个区块渲染成一个 Panel（Card），内容由调用方组装。 */
export interface DetailSection {
  id: string;
  title: string;
  description?: string;
  content: ReactNode;
}

/**
 * 对象头区第二行的一格元信息（如「最后更新」「提交方」「修订」）。只显调用方给的：
 * 手册把「负责人」「风险」也列在头区，本仓没有这两样的领域来源，模板不为它们留格（票面裁决 2）。
 */
export interface DetailMeta {
  label: string;
  value: ReactNode;
}

/**
 * 指标带的一格。value 只放对象自身从读口原样来的值（件数、修订号、金额已确认与否），
 * 不放派生 KPI——目录读口一次拉全量且有截断上限，从截断列表数出来的数是假的（spec「不做」第一条）。
 * value 收 ReactNode 与 `status` / `DetailField.value` 同一约定：要带色调的值由调用方放徽章，
 * 色调 → 徽章变体的翻译只在 `domain/status.tsx` 一处，模板不另立一张表。
 */
export interface DetailSummaryStat {
  label: string;
  value: ReactNode;
}

/** 调用方给的一签：id 只能取稳定命名，词与顺序由 workspace-tabs 的固定表钉住。 */
export type DetailWorkspaceTab = WorkspaceTabInput<ReactNode>;

export interface DetailPageTemplateProps {
  /** 页面标题（如「托运申报单」）。 */
  title: string;
  /** 业务标识（如申报单号），展示在标题旁，等宽字体便于比对抄录。 */
  identifier?: string;
  /**
   * 对象的名称。公司、往来单位这类对象，人认的是名称，编号只是抄录用的：给了它，标题位摆名称（大一档、放不下截断、悬停看全），
   * 模块名不再占标题位——壳层的标签与面包屑已经写着它。编号这时由调用方摆进 meta，不再传 identifier。只在对象头区起作用；
   * 不传时渲染逐字节同。
   */
  name?: string;
  /** 标题行右侧的状态展示，通常是 StatusBadge；语义归调用方。 */
  status?: ReactNode;
  /** 对象的小标记（公司标志、头像一类），摆在标题前，高度不超过标题行；只在对象头区画。不传不占位，渲染逐字节同。 */
  avatar?: ReactNode;
  description?: string;
  headerActions?: ReactNode;
  /**
   * 对象头区元信息行。对象工作区头区（两行、主编号可复制）随 meta 或 tabs **任一**传入而启用——
   * 传空数组也算传了，首用页正是靠 `tabs={[]}` + meta 切成头区形态；两者都不传才沿用单行头，
   * 另两张详情页因此一字节不变。
   */
  meta?: DetailMeta[];
  /** 指标带（手册 Summary Strip，4–6 格一排）。不传或传空不渲染，不显「—」占位格。 */
  summary?: DetailSummaryStat[];
  /** 「基本信息」区字段。两列栅格排布，字段多时自动换行。 */
  basicFields: DetailField[];
  /** 基本信息区标题，默认「基本信息」。 */
  basicTitle?: string;
  /** 业务区块（如包裹明细、判定翻译结果），按序渲染为独立 Panel。 */
  sections?: DetailSection[];
  /** 审计留痕；不传则不渲染审计区（区别于「传空数组=有区但暂无记录」）。 */
  auditTrail?: AuditEntry[];
  /** 审计区标题，默认「审计留痕」。 */
  auditTitle?: string;
  /**
   * 对象工作区的签。传了（哪怕是空数组）内容区就按签分：基本信息进「概要」顶部、区块跟在其后、
   * 审计留痕进「审计」，调用方同 id 的内容接在模板内容之后；没有内容的签不出（票面裁决 1）。
   * 传了它也同时把页头切成对象工作区头区（与 meta 同一开关，见上）。
   * 不传仍叠 Card——另两张详情页不改，母版与旧形态并存到它们各自的票再换（票面裁决 3）。
   */
  tabs?: DetailWorkspaceTab[];
  /**
   * 当前签（可选受控）。不传由模板自己记，与此前一致；传了由调用方记，签切换经 onActiveTabChange 报回。要它的是
   * 「页头动作要把人带到某一签」那种页面，模板自己记的话调用方够不着。
   * 传进来的签此刻没有内容时照旧退回第一签。
   */
  activeTab?: WorkspaceTabId;
  onActiveTabChange?: (tab: WorkspaceTabId) => void;
  /**
   * 可选右侧上下文（手册「可选右侧上下文」）：关联对象、说明一类由调用方组装的内容，宽 280px，
   * 只在 xl 及以上显示——窄屏上它会把主列挤没，藏起来比挤着好。不传不占位。
   * 放进来的东西在窄屏上看不见，所以只放「看不见也不缺」的辅助内容，正文归签。
   */
  aside?: ReactNode;
  /**
   * 正文列宽。缺省 `'fixed'` 是 960px 居中的一列（有右栏时多出右栏）；`'fluid'` 让正文贴左、随屏幕放宽到 1760px，右栏在
   * 2xl 起宽到 320px 并吸在签栏下——超宽屏上固定列两侧各空出六七百像素，而页头与签栏贴着左边，正文对不上它们。
   * 放宽之后一栏到底会太宽，所以只给内容自己会按宽度分栏的页面用（容器查询）。只在分签形态下起作用。
   */
  contentWidth?: 'fixed' | 'fluid';
  /**
   * 页脚动作条（Fiori 对象页的 footer toolbar，票 company-subject-section-edit/03）：对象进入编辑态时「保存 / 取消」钉在
   * 这里，不随内容滚、不被分区挤走；内容归调用方。只在 ready 态渲染——非 ready 态没有东西可保存。不传不渲染，渲染逐字节同。
   */
  footer?: ReactNode;
  viewState: TemplateViewState;
  stateOverride?: StateSlotProps['override'];
}

// 详情页模板：PageHeader + Panel 分区（基本信息 / 业务区块 / 审计区）。
// 非 ready 态替换整个内容区——详情页没有「部分可看」的中间态，
// 半份详情比没有详情更误导复核判断。
export function DetailPageTemplate({
  title,
  identifier,
  name,
  status,
  avatar,
  description,
  headerActions,
  meta,
  summary,
  basicFields,
  basicTitle = '基本信息',
  sections,
  auditTrail,
  auditTitle = '审计留痕',
  tabs,
  activeTab,
  onActiveTabChange,
  aside,
  contentWidth = 'fixed',
  footer,
  viewState,
  stateOverride,
}: DetailPageTemplateProps) {
  // 手册「对象工作区」的 Object Header 随 meta 或 tabs 任一启用；旧形态那一支的 JSX
  // 原样保留而不抽成共用片段，是为了让「不传新 prop 时渲染逐字节同」能对着代码读出来。
  const objectHeader = meta !== undefined || tabs !== undefined;

  // 给了名称的对象把它递给外壳，标签上写名称而不是编码（shell/object-tab-names.ts）。名称读到、改了各递一次；
  // 外壳只认开着的对象标签，这张模板摆在别处（模块标签里的预览）递了也不会盖掉模块名。
  const panelTabId = useWorkspaceTabPanel()?.tabId;
  useEffect(() => {
    if (panelTabId && name) reportObjectTabName(panelTabId, name);
  }, [panelTabId, name]);

  // 三类模板内容各造一次，叠 Card 与分签两种形态共用同一份元素——两边渲染的是同一个东西，
  // 差别只在装进哪个容器。
  const basicCard = (
    <Card>
      <CardHeader>
        <CardTitle>{basicTitle}</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-1 gap-x-8 gap-y-2.5 sm:grid-cols-2">
          {basicFields.map((field) => (
            <div key={field.label} className="flex gap-3 type-body leading-5">
              <dt className="w-[96px] shrink-0 text-idpxyz-textMuted">{field.label}</dt>
              <dd className="min-w-0 flex-1 break-words text-idpxyz-text">
                {field.value}
              </dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
  const sectionCards = sections?.map((section) => (
    <Card key={section.id}>
      <CardHeader>
        <CardTitle>{section.title}</CardTitle>
        {section.description && (
          <CardDescription>{section.description}</CardDescription>
        )}
      </CardHeader>
      <CardContent>{section.content}</CardContent>
    </Card>
  ));
  const auditCard = auditTrail && (
    <Card>
      <CardHeader>
        <CardTitle>{auditTitle}</CardTitle>
      </CardHeader>
      <CardContent>
        {auditTrail.length === 0 ? (
          <p className="type-body text-idpxyz-textMuted">暂无审计记录。</p>
        ) : (
          <Timeline items={auditTrail} />
        )}
      </CardContent>
    </Card>
  );

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
      {objectHeader ? (
        <PageHeader className="items-start">
          <PageHeaderContent className="flex-col items-start gap-1">
            <div className="flex min-w-0 max-w-full items-center gap-3">
              {avatar}
              {name ? (
                // 不借 PageHeaderTitle：它把字号写死在类里，大一档的标题要另起一个 h2。
                <h2 className="min-w-0 truncate type-title font-semibold leading-6 text-idpxyz-textBright" title={name}>
                  {name}
                </h2>
              ) : (
                <PageHeaderTitle>{title}</PageHeaderTitle>
              )}
              {identifier && (
                <span className="inline-flex items-center gap-1">
                  <span className="select-all font-mono type-body text-idpxyz-accent">
                    {identifier}
                  </span>
                  <CopyIdentifierButton text={identifier} />
                </span>
              )}
              {status}
              {description && <PageHeaderDescription>{description}</PageHeaderDescription>}
            </div>
            {meta !== undefined && meta.length > 0 && (
              <dl className="flex flex-wrap gap-x-4 gap-y-0.5 type-caption leading-4">
                {meta.map((item) => (
                  <div key={item.label} className="flex gap-1">
                    <dt className="text-idpxyz-textMuted">{item.label}</dt>
                    <dd className="text-idpxyz-text">{item.value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </PageHeaderContent>
          {headerActions && <PageHeaderActions>{headerActions}</PageHeaderActions>}
        </PageHeader>
      ) : (
        <PageHeader>
          <PageHeaderContent>
            <PageHeaderTitle>{title}</PageHeaderTitle>
            {identifier && (
              <span className="font-mono type-body text-idpxyz-accent">{identifier}</span>
            )}
            {status}
            {description && <PageHeaderDescription>{description}</PageHeaderDescription>}
          </PageHeaderContent>
          {headerActions && <PageHeaderActions>{headerActions}</PageHeaderActions>}
        </PageHeader>
      )}

      {viewState.kind === 'ready' && summary !== undefined && summary.length > 0 && (
        <SummaryStrip stats={summary} />
      )}

      {viewState.kind === 'ready' ? (
        tabs !== undefined ? (
          <WorkspaceTabs
            tabs={resolveWorkspaceTabs<ReactNode>(
              {
                // 基本信息是必传 prop，空数组分不出「不适用」与「暂无」，只能按有没有字段判有没有内容；
                // 审计留痕沿旧语义：传了空数组仍是「有区但暂无记录」，那句话本身是内容。
                summary: [...(basicFields.length > 0 ? [basicCard] : []), ...(sectionCards ?? [])],
                audit: auditTrail ? [auditCard] : [],
              },
              tabs.filter((tab) => hasRenderableContent(tab.content)),
            )}
            aside={aside}
            fluid={contentWidth === 'fluid'}
            activeTab={activeTab}
            onActiveTabChange={onActiveTabChange}
          />
        ) : (
          <div className="flex-1 overflow-auto">
            <ContentColumns aside={aside}>
              {basicCard}

              {sectionCards}

              {auditCard}
            </ContentColumns>
          </div>
        )
      ) : (
        <div className="flex-1 flex items-center justify-center overflow-auto">
          <StateSlot state={viewState} override={stateOverride} />
        </div>
      )}
      {viewState.kind === 'ready' && hasRenderableContent(footer) ? <FooterBar>{footer}</FooterBar> : null}
    </div>
  );
}

/** 页脚动作条的容器：一道上边线、页面底色，内容由调用方摆（左边说话、右边动作，主动作靠右是调用方的事）。 */
function FooterBar({ children }: { children: ReactNode }) {
  return <div className="shrink-0 border-t border-idpxyz-border bg-idpxyz-bg px-4 py-2.5">{children}</div>;
}

// React 会把 null / undefined / 布尔 / 空串渲染成空，调用方给了这样一签等于没给——
// 归并前先剔掉，免得出一个点进去空白的签（票面裁决 1）。
function hasRenderableContent(node: ReactNode): boolean {
  return node !== null && node !== undefined && typeof node !== 'boolean' && node !== '';
}

// 内容列：不传 aside 时就是今天那一列（960px 居中），传了才在 xl 及以上多出右侧 280px 一列，
// 主列宽度不变、容器随之放宽。两种形态（叠 Card / 分签）都从这里过，右栏只在一处定义。
function ContentColumns({
  aside,
  fluid = false,
  children,
}: {
  aside: ReactNode;
  fluid?: boolean;
  children: ReactNode;
}) {
  // 放宽的那一支另写、不与下面两支共用类名串：不传 fluid 时下面两支一字不动。上限按正文 1760px 算——再宽，两栏的卡
  // 每张也超过一行好读的长度。不居中、贴着左边起：页头与签栏都贴左，居中的正文在超宽屏上与它们对不上。右栏吸在滚动
  // 容器顶下一个内边距的地方：签栏在滚动容器外面，不用让它。
  if (fluid) {
    if (!hasRenderableContent(aside)) {
      return <div className="flex max-w-[1792px] flex-col gap-4 p-4">{children}</div>;
    }
    return (
      <div className="flex max-w-[1792px] gap-4 p-4 xl:max-w-[2088px] 2xl:max-w-[2128px]">
        <div className="flex min-w-0 flex-1 flex-col gap-4">{children}</div>
        <aside className="sticky top-4 hidden w-[280px] shrink-0 flex-col gap-4 self-start xl:flex 2xl:w-[320px]">{aside}</aside>
      </div>
    );
  }
  if (!hasRenderableContent(aside)) {
    return <div className="mx-auto flex max-w-[960px] flex-col gap-4 p-4">{children}</div>;
  }
  return (
    <div className="mx-auto flex max-w-[960px] gap-4 p-4 xl:max-w-[1256px]">
      <div className="flex min-w-0 flex-1 flex-col gap-4">{children}</div>
      <aside className="hidden w-[280px] shrink-0 flex-col gap-4 xl:flex">{aside}</aside>
    </div>
  );
}

// 分签内容区。签的词与顺序来自 workspace-tabs 的固定表，这里只管装容器。
// 受控而不用 defaultValue：签随内容有无出没，当前签消失时退回第一签，不留一个选中了却没内容的空区。
function WorkspaceTabs({
  tabs,
  aside,
  fluid,
  activeTab,
  onActiveTabChange,
}: {
  tabs: ResolvedWorkspaceTab<ReactNode>[];
  aside: ReactNode;
  fluid: boolean;
  activeTab?: WorkspaceTabId;
  onActiveTabChange?: (tab: WorkspaceTabId) => void;
}) {
  const [ownActive, setOwnActive] = useState<WorkspaceTabId | undefined>(undefined);
  const active = activeTab ?? ownActive;
  const scrollRef = useRef<HTMLDivElement>(null);
  const value = active !== undefined && tabs.some((tab) => tab.id === active) ? active : tabs[0]?.id;
  // 各签共用一个滚动容器：换签不回到顶上的话，在长的一签里滚到半截再换，新的一签就从半截开始显。
  useLayoutEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [value]);
  if (tabs.length === 0) return <div className="flex-1 overflow-auto" />;
  return (
    <Tabs
      value={value}
      onValueChange={(next) => {
        setOwnActive(next as WorkspaceTabId);
        onActiveTabChange?.(next as WorkspaceTabId);
      }}
      className="flex-1 flex flex-col overflow-hidden gap-0"
    >
      <TabsList className="px-4 shrink-0">
        {tabs.map((tab) => (
          <TabsTrigger key={tab.id} value={tab.id}>
            {/* 词取归并结果的 label 而不让 WorkspaceTabLabel 自己再查一遍表：签上显什么由 resolveWorkspaceTabs 一处定。 */}
            <WorkspaceTabLabel id={tab.id}>{tab.label}</WorkspaceTabLabel>
            {tab.count !== undefined && (
              tab.id === 'contacts'
                ? <TabCountBadge count={tab.count} />
                : <span className="type-caption font-normal text-idpxyz-textMuted">{tab.count}</span>
            )}
          </TabsTrigger>
        ))}
      </TabsList>
      {/* data-tab-scroller：签内容里要「落到某一段」的件凭它找到滚动区，量着滚，不用 scrollIntoView 连外层一起带动。 */}
      <div ref={scrollRef} data-tab-scroller className="flex-1 overflow-auto">
        <ContentColumns aside={aside} fluid={fluid}>
          {tabs.map((tab) => (
            <TabsContent
              key={tab.id}
              value={tab.id}
              forceMount={tab.keepMounted || undefined}
              className="flex flex-col gap-4 data-[state=inactive]:hidden"
            >
              {tab.contents.map((content, index) => (
                <Fragment key={index}>{content}</Fragment>
              ))}
            </TabsContent>
          ))}
        </ContentColumns>
      </div>
    </Tabs>
  );
}

// 指标带：结构照 ui-primitives StatCard（小写标签 + 大数），没有直接用它——它的 value 只收
// string | number、p-5 / text-2xl 是 Dashboard 尺度，对象头区下要的是能放徽章的格与更紧的密度。
// auto-fit 栅格让 4 格与 6 格都占满一排，不为凑数留空格。
function SummaryStrip({ stats }: { stats: DetailSummaryStat[] }) {
  return (
    <div className="grid shrink-0 grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3 border-b border-idpxyz-border px-4 py-3">
      {stats.map((stat) => (
        <Card key={stat.label} className="px-4 py-3 shadow-none hover:shadow-none">
          <div className="type-caption font-medium uppercase tracking-wider text-idpxyz-textMuted">
            {stat.label}
          </div>
          <div className="mt-1 type-title leading-7 font-semibold text-idpxyz-textBright">{stat.value}</div>
        </Card>
      ))}
    </div>
  );
}

// 主编号复制：抄录比对是操作员对主编号最常做的事。反馈只换图标一下，不走 Toast——
// 模板不该要求调用方套 ToastProvider。剪贴板 API 只在安全上下文存在，没有就只留 select-all 那条路。
function CopyIdentifierButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      aria-label="复制主编号"
      title="复制主编号"
      onClick={() => {
        if (!navigator.clipboard) return;
        void navigator.clipboard.writeText(text).then(() => setCopied(true));
      }}
      className="rounded p-0.5 text-idpxyz-textMuted hover:bg-idpxyz-hover hover:text-idpxyz-text"
    >
      {copied ? <Check size={12} /> : <Copy size={12} />}
    </button>
  );
}
