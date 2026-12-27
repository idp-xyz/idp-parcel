import type { ReactNode } from 'react';
import { Building2, ChevronDown, CircleUser, Menu, Moon, Package, Rows3, Rows4, Search, Sun, Warehouse } from 'lucide-react';
import { Button, DropdownMenu, MenuItem, MenuLabel, MenuSeparator, Tag, Tooltip } from '@idpxyz/ui-primitives';
import { useDensity, useTheme } from '@idpxyz/ui-theme-runtime';
import { workspaceModeLabels, type WorkspaceMode } from './workspace-mode';
import {
  ATTRIBUTION_SEPARATOR,
  COMMAND_PALETTE_ARIA_KEYSHORTCUTS,
  COMMAND_PALETTE_HINT,
  COMMAND_PALETTE_SHORTCUT_KEYS,
  COMMAND_PALETTE_TRIGGER_LABEL,
  COMMAND_PALETTE_UNWIRED_REASON,
  PRODUCT_ATTRIBUTION,
  SCOPE_CHIP_HINT,
  SIGN_OUT_LABEL,
  densityToggleLabel,
  scopeChipLabel,
  themeToggleLabel,
  userMenuLabel,
} from './top-bar-model';

// 顶栏（票 admin-web-ux-alignment/01）：手册「顶栏规范」把它定为全局能力的固定位置，黄金标准「Top Bar 黄金标准」要求
// 高度固定、全产品位置一致——所以它从 Layout 里抽成自己的件，页面层不再各自长头部。高度沿 loms-web console/Layout
// 的品牌头：h-12（48px），本票不动。
//
// 左侧是手册「Top Bar 归属信息规范」的 `{产品} / IDP · {模块名称}`：归属两段弱化色、模块名称主色。模块名称就是当前页名，
// 由 Layout 从 pageTitleById 取了传进来——顶栏不认识路由，只认字。产品图标沿用 Package。
//
// 右侧四个位从左到右：全局搜索、作用域、主题 + 密度切换、用户菜单。手册「顶栏规范」里的「Alerts / Notifications」
// 故意没有：没有面向 UI 的通知读口，一只永远为 0 的铃铛是假位，spec「红线」只允许禁用态 + 说明、不允许假动作假计数。
// 全局搜索位是命令面板的入口（票 admin-web-workspace-form/03）：点它或按 Ctrl/⌘+K 开面板，面板搜的是本机已知的事实
// ——导航词表、本机打开过的最近对象、壳层开关——一条动作都不发请求；跨对象搜索仍无读口，悬停说明里写着。
// 作用域今天仍是「留位」——黄金标准要功能未完整时也保留视觉占位与结构位置，位留下了，动作没有编。
//
// 主题与密度直接读上游两个 Provider 的 hook，不经 props：它们是壳层自己的全局开关，Layout 不该替它转手。默认值与持久化
// 归 shell/preference-sync，这里只切。

export interface TopBarProps {
  /** 模块名称：当前页在 pageTitleById 里的名字，归属信息的第三段。 */
  moduleTitle: string;
  /** 会话主体的显示名。auth/oidc.ts 的读口是异步的，读到之前为 undefined，触发按钮那一段就先不显。 */
  principal?: string;
  /**
   * 本会话绑定的租户标识。ADR-0100 把绑定放在服务端的操作者册，id_token 不带租户声明，Layout 经 `GET /operator-binding`
   * 取（pages/use-operator-binding.ts，票 group-legal-entities-uiux/11）；产品没有登记租户显示名的地方，显的是标识。
   * 答出之前与答不出（未配置、拒绝、依赖故障）时为 undefined，chip 显「由服务端按会话判定」。
   */
  tenantName?: string;
  /** 「退出」走 auth/oidc.ts 既有的 logout，这里不自己清会话。 */
  onSignOut: () => void;
  /**
   * 打开命令面板。面板的 open 态由 Layout 持有（理由见 shell/CommandPaletteHost 文件头），顶栏只报「有人点了」。
   * 可选是为了让 Layout 在接线前也能编译；没接时这一位退回留位（aria-disabled + 说明），不做一个点了没反应的按钮。
   */
  onOpenCommandPalette?: () => void;
  /** 业务工作区切换：国际小包 | 仓配系统。两个工作区各自使用独立的左侧菜单。 */
  workspaceMode?: WorkspaceMode;
  onWorkspaceModeChange?: (mode: WorkspaceMode) => void;
  /** 窄屏给：左栏收在这枚钮后面。给了它，顶栏只留菜单、页名、搜索、主题与用户，工作区切换随左栏走，密度在底栏。 */
  menu?: { open: boolean; toggle: () => void };
}

export function TopBar({
  moduleTitle,
  principal,
  tenantName,
  onSignOut,
  onOpenCommandPalette,
  workspaceMode = 'parcel',
  onWorkspaceModeChange,
  menu,
}: TopBarProps) {
  if (menu) {
    return (
      <header className="h-12 flex items-center gap-2 px-2 border-b border-idpxyz-border bg-idpxyz-titleBar shrink-0">
        <Button type="button" variant="ghost" size="icon" aria-label={menu.open ? '收起菜单' : '打开菜单'} aria-expanded={menu.open} aria-controls="navigation-drawer" onClick={menu.toggle}>
          <Menu className="h-5 w-5" aria-hidden="true" />
        </Button>
        <span className="min-w-0 truncate type-section font-bold text-idpxyz-textBright">{moduleTitle}</span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {onOpenCommandPalette ? (
            <IconButton label={COMMAND_PALETTE_TRIGGER_LABEL} onClick={onOpenCommandPalette}>
              <Search className="h-4 w-4" aria-hidden="true" />
            </IconButton>
          ) : null}
          <ThemeToggle />
          <UserMenu principal={principal} tenantName={tenantName} onSignOut={onSignOut} narrow />
        </div>
      </header>
    );
  }
  return (
    <header className="h-12 flex items-center gap-2 px-4 border-b border-idpxyz-border bg-idpxyz-titleBar shrink-0">
      {workspaceMode === 'warehouse' ? (
        <Warehouse className="h-5 w-5 shrink-0 text-idpxyz-accent" aria-hidden="true" />
      ) : (
        <Package className="h-5 w-5 shrink-0 text-idpxyz-accent" aria-hidden="true" />
      )}
      <div className="flex min-w-0 items-baseline gap-1.5">
        <span className="whitespace-nowrap type-body text-idpxyz-textMuted">{PRODUCT_ATTRIBUTION}</span>
        {/* 分隔符只是视觉断句，读屏念「Parcel / IDP 工作台」比念出一个间隔号清楚。 */}
        <span className="type-body text-idpxyz-textMuted" aria-hidden="true">
          {ATTRIBUTION_SEPARATOR}
        </span>
        <span className="truncate type-section font-bold text-idpxyz-textBright">{moduleTitle}</span>
      </div>

      {onWorkspaceModeChange ? (
        <div className="ml-3 shrink-0">
          <WorkspaceModeSwitch mode={workspaceMode} onChange={onWorkspaceModeChange} />
        </div>
      ) : null}

      <div className="ml-auto flex shrink-0 items-center gap-2">
        <GlobalSearchSlot onOpen={onOpenCommandPalette} />
        <ScopeChip tenantName={tenantName} />
        <ThemeToggle />
        <DensityToggle />
        <UserMenu principal={principal} onSignOut={onSignOut} />
      </div>
    </header>
  );
}

export function WorkspaceModeSwitch({ mode: current, onChange }: { mode: WorkspaceMode; onChange: (mode: WorkspaceMode) => void }) {
  return (
    <div role="group" aria-label="切换业务工作区" className="inline-flex items-center rounded-md border border-idpxyz-border bg-idpxyz-bg p-0.5">
      {(['parcel', 'warehouse'] as const).map((mode) => {
        const active = current === mode;
        return (
          <button
            key={mode}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(mode)}
            className={
              active
                ? 'rounded px-2.5 py-0.5 type-body font-medium bg-idpxyz-accent text-white transition-colors'
                : 'rounded px-2.5 py-0.5 type-body text-idpxyz-textMuted hover:text-idpxyz-text transition-colors'
            }
          >
            {workspaceModeLabels[mode]}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 全局搜索位 = 命令面板入口。上游 ui-workspace 的 TitleBar 里这一位也是一个按钮形的外壳（点了才弹 CommandPalette），
 * 这里照那个形。可访问名就是可见文案「搜索或跳转…」（WCAG「标签在名称中」），键帽 aria-hidden 免得念成
 * 「搜索或跳转 Ctrl K」；快捷键按 ARIA 的法子挂在 aria-keyshortcuts 上。悬停说明写面板能搜什么与仍缺什么。
 *
 * 没接线（Layout 未传 onOpen）时退回第一轮 01 的留位形：aria-disabled + 说明。用 aria-disabled 而不用原生 disabled——
 * 原生 disabled 的按钮不发指针与焦点事件，Tooltip 永远弹不出来，「为什么不能用」就没人看得到。
 */
function GlobalSearchSlot({ onOpen }: { onOpen?: () => void }) {
  if (!onOpen) {
    return (
      <Tooltip content={COMMAND_PALETTE_UNWIRED_REASON} side="bottom">
        <Button
          type="button"
          variant="outline"
          aria-disabled="true"
          className="w-[240px] cursor-not-allowed justify-start gap-1.5 font-normal opacity-70 hover:bg-transparent hover:text-idpxyz-textMuted"
        >
          <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{COMMAND_PALETTE_TRIGGER_LABEL}</span>
        </Button>
      </Tooltip>
    );
  }
  return (
    <Tooltip content={COMMAND_PALETTE_HINT} side="bottom">
      <Button
        type="button"
        variant="outline"
        aria-keyshortcuts={COMMAND_PALETTE_ARIA_KEYSHORTCUTS}
        onClick={onOpen}
        className="w-[240px] justify-start gap-1.5 font-normal text-idpxyz-textMuted"
      >
        <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">{COMMAND_PALETTE_TRIGGER_LABEL}</span>
        {/* 键帽的形沿 vendor CommandPalette 面板右上角那枚 ESC 的样式，两处一个长相。 */}
        <kbd
          aria-hidden="true"
          className="ml-auto shrink-0 rounded bg-idpxyz-hover px-1.5 py-0.5 font-sans type-caption text-idpxyz-textMuted"
        >
          {COMMAND_PALETTE_SHORTCUT_KEYS.join(' ')}
        </kbd>
      </Button>
    </Tooltip>
  );
}

/** 公司只读 chip：不是切换器，所以是 Tag 不是按钮；悬停说明为什么没有切换。 */
function ScopeChip({ tenantName }: { tenantName?: string }) {
  return (
    <Tooltip content={SCOPE_CHIP_HINT} side="bottom">
      <Tag variant="outline" size="md" className="whitespace-nowrap hover:shadow-none">
        <Building2 className="h-3 w-3 shrink-0" aria-hidden="true" />
        {scopeChipLabel(tenantName)}
      </Tag>
    </Tooltip>
  );
}

/**
 * 图标按钮：aria-label 与 Tooltip 用同一句（手册「可访问性规范」——图标按钮有 accessible name），两处不会各自漂。
 * Tooltip 的触发器 asChild 落到 Button 上，Button 是 forwardRef 且把 props 全透传给 <button>，Radix 要挂的事件与 ref 都到得了。
 */
function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip content={label} side="bottom">
      <Button type="button" variant="ghost" size="icon" aria-label={label} onClick={onClick}>
        {children}
      </Button>
    </Tooltip>
  );
}

function ThemeToggle() {
  const { theme, toggleTheme } = useTheme();
  return (
    <IconButton label={themeToggleLabel(theme)} onClick={toggleTheme}>
      {theme === 'dark' ? <Sun className="h-4 w-4" aria-hidden="true" /> : <Moon className="h-4 w-4" aria-hidden="true" />}
    </IconButton>
  );
}

function DensityToggle() {
  const { density, toggleDensity } = useDensity();
  return (
    <IconButton label={densityToggleLabel(density)} onClick={toggleDensity}>
      {density === 'compact' ? <Rows4 className="h-4 w-4" aria-hidden="true" /> : <Rows3 className="h-4 w-4" aria-hidden="true" />}
    </IconButton>
  );
}

/**
 * 用户菜单。触发按钮带可见的主体名而不是纯图标：ui-primitives 的 Tooltip 与 DropdownMenu 各自把 Radix 的 Root + Trigger
 * 包成一个件、两个 Trigger 的 asChild 没法套在同一个 button 上（外层 Trigger 的 props 会被内层的包装件吞掉），所以这一位不走
 * 「图标 + Tooltip」，走上游 TitleBar 用户按钮的形：图标 + 名字 + 下拉箭头，名字本身就是说明。
 * 主体名未到（读口异步）的那一拍只有图标，aria-label 仍是「用户菜单」。
 */
function UserMenu({ principal, tenantName, onSignOut, narrow = false }: { principal?: string; /** 顶栏上没地方摆公司时给，写在菜单里。 */ tenantName?: string; onSignOut: () => void; narrow?: boolean }) {
  return (
    <DropdownMenu
      align="right"
      trigger={
        <Button type="button" variant="ghost" aria-label={userMenuLabel(principal)} className="gap-1.5 px-2">
          <CircleUser className="h-4 w-4 shrink-0" aria-hidden="true" />
          {principal && !narrow ? <span className="max-w-[160px] truncate type-caption">{principal}</span> : null}
          <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
        </Button>
      }
    >
      {principal ? (
        <>
          {/* MenuLabel 缺省把字转成大写、拉开字距，那是给分组小标题用的；这里摆的是登录的账号，照原样显。 */}
          <MenuLabel className="max-w-[280px] truncate normal-case tracking-normal">{principal}</MenuLabel>
          {narrow ? <MenuLabel className="max-w-[280px] truncate normal-case tracking-normal">{scopeChipLabel(tenantName)}</MenuLabel> : null}
          <MenuSeparator />
        </>
      ) : null}
      <MenuItem destructive onSelect={() => onSignOut()}>
        {SIGN_OUT_LABEL}
      </MenuItem>
    </DropdownMenu>
  );
}
