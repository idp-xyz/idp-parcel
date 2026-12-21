# parcel-admin-web — 租户管理台

产品自带的租户管理界面（[ADR-0021](../../docs/adr/0021-frontline-operations-client-is-part-of-the-product.md) 定序先行的那一端），与后端同仓、同版本发布；落位依据 [ADR-0018](../../docs/adr/0018-product-clients-share-release-boundary-under-apps.md) 经 ADR-0020/0021 保留的结论：产品内客户端落顶层 `apps/`，每端一个子目录。`packages/` 等出现第二个端且确有共享物时才建。

**这里不建两类界面**：租户的锚点货主客户走 `PAR-INT-01` 登记的租户既有渠道；开发方跨租户运维后台是显式未决，禁止顺手建立（均见 ADR-0020/0021）。

## 现状

外壳（主题、导航、路由）可用，其上已有四层多会话并行交付的产出：

- `src/domain/status.tsx` — 领域状态词表（47 词，词取权威文档原词）与 `StatusBadgeFor`；
- `src/components/states/` — 页面状态组件（加载/空/错误/接入那一格），接入那一格按恢复动作分**未配置**（403 `ACCESS_CHANNEL_NOT_CONFIGURED`）、**需要登录**（401 `OPERATOR_CREDENTIAL_REJECTED`，带一颗重新登录）、**没有授予**（403 `OPERATOR_NOT_GRANTED`），判据在 `src/auth/access-refusal.ts`（[ADR-0022](../../docs/adr/0022-http-status-carries-answer-formed-not-business-verdict.md) 语义：HTTP 状态只表示答案是否形成；三态之分见 [ADR-0100](../../docs/adr/0100-operator-identity-is-a-product-owned-access-channel-family.md) 决定四）；
- `src/templates/` — 列表页/详情页/复核工作流三个页面模板（演示数据隔离在 `demo.ts`，标注合成 `S`，不进桶导出）；
- `src/pages/shipment-request/` — UC-PS-001 提交、UC-PS-005 决定前撤回、委托查阅（列表/详情，对 `GET /shipment-request-views` 真实查询契约取数，统一不可见结果按 CONTEXT 语义呈现）与 UC-PS-006 取消与收寄后处置（对 `POST /shipment-requests/parcel-cancellations` 逐件受理、逐件呈现，三种已提交走向同为有效业务答案），对 `parcel-api` 真实端点形状；接入渠道未配置时如实呈现「未配置」态；
- `src/pages/governance/` — 试点治理页（阶段决定）；曾一并放在这里的接受前人工复核、异常分诊、对账单、收付款核销已按 `src/navigation.ts` 声明的主责上下文归位到 `shipment-request/`、`visibility/`、`settlement/`——页面目录按限界上下文分，不按「治理与复核」这个呈现分组分；模板骨架按各自 CONTEXT 语义搭好，数据区以「未配置」态如实呈现，不含合成数据；
- 导航按 CONTEXT-MAP 业务价值链分区覆盖全部十个限界上下文：全部模块条目均已登记页面（已接线/骨架/演示三档、零规划占位，条目清单与各自档位以 `src/navigation.ts` 与 `src/page-registry.tsx` 为准，不在此复述计数），带主责与出处的 `UnwiredModule` 占位机制保留但当前无消费者——「导航先于页面」的外壳设计行为已走完它的占位期；
- `src/pages/template-preview/` — 模板预览页（导航「演示」区）：用隔离合成 `S` 数据实例化三套模板并带状态切换器，是 `templates/demo.ts` 的唯一合法消费者。

治理页的业务编排接线按 [ADR-0017](../../docs/adr/0017-admission-gates-judged-by-blocking-cause.md) 的闸门推进，页面不含未确认参数的默认值。

## 列表页上列通则

下列约定在主数据七页接线时逐页裁出（`.scratch/master-data-wiring/issues/07-admin-web-pages.md` 的「七项裁决」总则部分），但它们不是那七页专有的——每张对着查阅端点取数的列表页都会撞到，新页照此办、不必重裁；页面专有的裁决留在各自票面。

- **列面向已提交的读面收敛。** 骨架期的占位列不是设计目标，以端点真实答出的字段为准。
- **读面有、骨架无 → 上列。** 列名用 CONTEXT 原词的中文化说法；JSON 字段名不改，收编形状时照抄端点。
- **骨架有、读面无 → 不上列。** 用如实说明交代它为什么不在，不留空列也不填假值——先例是服务区域的地理覆盖列按 `PAR-NET-14` 说明「尚不存在」，并且不为它发请求。
- **展示层合成允许。** 并列、截断、`id@version` 这类合显是呈现手法，不构成第二套口径。
- **筛选与检索：已迁到 [ADR-0144](../../docs/adr/0144-catalogue-reads-share-one-cursor-pagination-sort-and-filter-contract.md) 的读口下推，未迁的只在已取回的数据上做。** 迁没迁看端点是否经 `cataloguepage` 解码查询参数，这里不列名单。已迁的：检索词（地址上的 `?q=`）与筛选维原样下推，接模板的游标翻页（`pagination` 的 `mode: 'cursor'`，取数走 `pages/use-catalogue-cursor.ts`），不在答回来的那一页上再筛再排——截断之后再筛，答出的「没有」可能是假的；带条件答出零行是「这组条件下没有」，不是册为空（`catalogueViewState` 的 `narrowed`）。未迁的：读口答满一页就停、不校验多给的键，页面照旧只在已取回的数据上筛，不自造查询参数——被静默忽略的参数会让屏上的筛选条件与答出的列表对不上。
- **计数摘要必须带 outcome 守卫。** 接入那一格（未配置、需要登录、没有授予）与错误态下不得显示「0 个版本／0 条」：那与状态区「这不是目录为空」直接矛盾，非就绪各态里只有空态配显示零。这条是接线时五页同时踩中后补上的，新页容易原样再犯。

## 字段帮助与界面文案

管理台的表单、详情和弹窗共用 [FieldHelp、FieldLabel 和 LabeledField](src/components/FieldHelp.tsx)。帮助只解释当前字段，读完应能判断填什么或从哪里取值。用户无需打开帮助也应能完成常规录入。

| 场景 | 呈现与措辞 |
| --- | --- |
| 标签 | 使用业务名词，如「登记依据」「适用范围」「生效时间」。必填项使用红色星号，成组字段提供可访问名称。 |
| 辅助说明 | 仅在有歧义时添加信息图标。优先一句话，通常不超过 60 字。示例放占位符，复杂规则放使用说明。 |
| 校验与风险 | 在对应字段下显示原因和解决方式。保留必填、保存失败、缺少配置、开票限制和不可撤回的后果。操作按钮和链接放在浮层外。 |
| 状态与空值 | 格式检查成功用「格式正确」，同时验证校验位后用「校验通过」。无记录用「暂无…」，未能读取时提示重试。 |
| 登记记录 | 文件或审批单号用「登记依据」，身份纠错用「更正依据」，终止使用用「停用依据」。长依据放在可展开的资料来源或版本记录中。 |

```tsx
import { FieldHelp, FieldLabel, LabeledField } from '../../components/FieldHelp';

<LabeledField label="公司编码" required help="登记前可修改，登记后固定。">
  <Input value={code} onChange={onChange} />
</LabeledField>
<FieldLabel label="关联业务" help={description} />
<FieldHelp label="资料版本" help={versionHelp} />
```

- 表单的直接输入控件优先使用 `LabeledField`。已有的参与方表单可传 `<Field help={…}>`。自定义控件用 `FieldLabel` 的 `htmlFor` 对应控件 ID。复合控件需分别命名。重复行的名称带序号。
- `FieldHelp` 放在标签旁，避免嵌入 `label`、按钮或链接。图标 14px，交互区域 24px。鼠标悬停 300ms 或键盘聚焦时显示，可移入浮层阅读。点击或轻触可固定，重复点按、点外部或按 Esc 关闭。提示宽度上限 320px。
- 业务解释集中在所属模块，如 [公司主体字段文案](src/pages/party/legal-entity-help.ts)。使用常见中文术语和明确动词，避免内部模型名、技术路径及重复页面标题的说明。

## 技术栈

Vite + React 19 + TypeScript + Tailwind CSS 3，UI 组件来自 [`idpxyz/idp-ui`](https://github.com/idpxyz/idp-ui) 的 `@idpxyz/*` 包（TypeScript 源码形态发布，消费方自行编译——因此 `tailwind.config.js` 要扫描 `node_modules/@idpxyz/*/src`）。外壳形态参考 myshop-web 的多标签工作区（品牌头 + 左侧导航 + `EditorGroup` 多标签主区 + 右侧检查器栏 + 底部状态栏；hash 仍是位置权威，标签集是它的镜像——取舍见 `src/Layout.tsx` 文件头）。

`@idpxyz/*` 七个包**不从注册表装**：tarball 随仓放在 `vendor/idpxyz-ui/`（idp-ui `master` 构建，0.1.23 / 0.1.25），`package.json` 的 `pnpm.overrides` 把每个包——包括只作传递依赖出现的 `ui-icons`——钉到对应文件。这样任何一次全新检出都能 `pnpm install --frozen-lockfile`，不需要读包凭据；`.npmrc` 里那行 scope 注册表只标明上游发布在哪，overrides 之下不会被访问。换版本的动作是三件一起：替换 tarball、改 overrides 那几行、不带 `--frozen-lockfile` 重装一次让 lockfile 跟上。

`@idpxyz/ui-workspace` 0.1.25 另带一份本地补丁 `patches/@idpxyz__ui-workspace@0.1.25.patch`（`package.json` 的 `pnpm.patchedDependencies` 登记，装包时自动打上）：标签条 `EditorGroup` 原先按「收窄之后还溢不溢出」决定要不要收窄标签，开着的标签恰好「不收窄放不下、收窄放得下」时会自己来回翻、整条闪烁；补丁改按各标签的自然宽度合计判（票 workspace-tab-bar-flicker/01）。`dist` 与 `src` 两份同改。这是上游 idp-ui 的缺陷，修复应回到上游；换 `ui-workspace` 版本时先看上游是否已含此修，含了就删掉补丁文件与 `patchedDependencies` 那一行，没含就把补丁改到新版本号上重打。

## 前置与安装

- Node 20+、pnpm 10（`package.json` 的 `packageManager` 钉 `10.32.1`，pnpm 10 默认会自行切到该版本）

```bash
cd apps/admin-web
pnpm install --frozen-lockfile
pnpm dev        # 开发服务器
pnpm build      # tsc 类型检查 + vite 构建
pnpm test       # scripts/run-tests.mjs
```

## 与后端联调

前端一律带 `/api` 前缀发起，`vite.config.ts` 的开发代理剥前缀转发到 `cmd/parcel-api`（代理缺省目标 `:19080`；parcel-api 自身缺省监听 `:8080`，起后端时用 `IDP_PARCEL_HTTP_ADDR=:19080` 对齐，前端用 `PARCEL_API_TARGET` 改目标）。代理链已烟测：穿过代理后端收到 `/v1/shipment-requests`（前缀已剥），403 未配置包封原样穿回。

登录发行方也是部署取值：`PARCEL_OIDC_ISSUER` 给发行方地址（要与 parcel-api 的 `IDP_PARCEL_OPERATOR_OIDC_ISSUER` 逐字相同），没给落到演示发行方 `http://127.0.0.1:5556/dex`。它与 `PARCEL_API_TARGET` 都可以写在本目录下不进仓的 `.env.local` 里，环境变量优先；换环境不改源码（落点与代理路径的推法见 `src/auth/oidc-issuer.ts`）。构建时同样读它，产物里的发行方就是构建那一刻给的值。

本机暗礁：
- **8080 被 Windows 服务（svchost）占用**（实测 2026-08-24）——本机起 parcel-api 需 `IDP_PARCEL_HTTP_ADDR` 换端口，并给前端配同值 `PARCEL_API_TARGET`；
- **vite dev 只监听一个回环地址**，是哪一个随本机 `localhost` 的解析而定：2026-08-24 实测是 IPv6 `::1`（那时用 `127.0.0.1` 会被拒），2026-11-03 实测是 `127.0.0.1`。用 `ss -ltn | grep 5173` 看当下是哪个。
- **Windows 浏览器经 WSL 打开时用 `http://127.0.0.1:5173`**，不用 `localhost`（2026-11-03 实测，WSL 镜像网络）：Windows 把 `localhost` 先投 IPv6 `::1`，这一跳到不了 WSL、也不被拒，挂到超时才回落 IPv4，每条新连接白等约 200–300ms；换标签要开几条新连接时就成了偶发的近一秒。演示发行方两个源都登了回调（`scripts/demo-seeds/operator-channel/dex.yaml`）。两个源的浏览器本地存储各一份，换源后打开的标签从头来。

## 版本与验证口径

`@idpxyz/*` 版本以 `vendor/idpxyz-ui/` 里的 tarball 为准（对齐 idp-ui `master` 当时的包版本 0.1.23 / 0.1.25）。门禁三道：`node node_modules/typescript/bin/tsc -b --noEmit`、`node scripts/run-tests.mjs`、`pnpm exec vite build`；CI 的 `admin-web` job（`.github/workflows/ci.yml`）在全新检出上按同一顺序跑，本机验证口径与它一致。走 TypeScript 入口文件而不是 `npx tsc`，是因为后者在缺包时会落到同名占位包上、退 0 却什么都没编。

## 已知跟进
- 产品色：`ui-tokens` 的 `productAccent` 尚未登记 parcel，`App.tsx` 暂用默认色；登记属上游 idp-ui 仓的改动。
- 产物体积：`vendor` 块超过 Vite 的 500 kB 告警线。主因是 `@idpxyz/ui-primitives` 主入口里的 `IconPicker`：它以 `import *` 引整套 `lucide-react` 与 `country-flag-icons`，并在模块顶层遍历，本应用用不到也摇不掉。根治是上游把它挪到子路径入口，本仓换装新包时把超线改成构建失败（`.scratch/admin-web-bundle-size/` 票 02）。页面已按域懒加载（`src/page-registry.tsx`），入口块在告警线内；`react-vendor`/`ui-kit`/`vendor` 三块仍按变更频率拆以保缓存。

### 工作区的视图恢复

操作台按服务端确认的租户、登录发行方及账号区分视图。浏览器刷新时仍走登录流程，登录成功后重新读取业务数据。标签布局、最近对象和手动保存的视图按身份分开。旧版没有归属的本机记录保留原样，不自动分配给登录者。

- 页内可分享的入口沿用地址。其他选项用 `useTabViewState` 登记，每个工作区标签内的不同册、页签、详情使用独立且稳定的键。筛选、排序、单行定位和滚动位置只在当前浏览器标签的会话期保留。关闭应用内标签释放该标签的自动快照。
- 可输入姓名等个人信息的检索框使用 `useAddressKeyword('private')` 或仅内存的 `useTabViewState(key, initial, false)`。表单、审批选择、批量勾选、业务行和接口答复不用视图持久化。对象形状在 `view-memory.ts` 中逐项校验。
- 目录分页以稳定的列表键区分。只保存页码和用于比对条件的摘要，重新从第一页取游标。条件或页大小变化时回到第一页，数据减少时停在可达的末页。
- 状态栏的「重置视图」恢复当前工作区标签的初始入口和局部布局。已经登记的未保存输入会阻止重置。操作不修改手动保存的视图。

### 管理台数据请求

所有业务 HTTP 请求共用 `query/client.ts` 里的 TanStack Query 客户端，登录协议和令牌续期仍由认证模块处理。查询结果只在本次页面加载的内存内使用，刷新后重新核实身份和数据。

- 页面读模型用 `useAnswer`。目录分页用 `useCatalogueCursor`，选择与实际读口一致的业务域，键中包含列表名、查询条件和游标。只有成功形成的业务答案享有 30 秒新鲜期。需要当前时点版本的表单使用 `fresh`。定时启停、审批入口和工作台保留各自刷新时机。
- 业务请求由 `pages/catalogue-api.ts` 发出。命令式读取、下载和用户主动重读通过 `readRequest` 合并同租户、同地址、同格式、同一轮的在途请求。该层不延长业务缓存有效期。下载保留文件名、字节和原有拒绝语义。
- 写入、表单上传、作业事实、预览和试算由 `executeCommand` 按次执行。禁止自动重试和断网排队。写后在 `query/resources.ts` 维护相关业务域，确认成功后隔开写前慢读并重新查询活跃订阅。预览不作废现有数据。已有业务幂等键仍由调用方管理。
- 使用显式查询键区分会影响结果的参数。不要将令牌、设备头、文件、表单正文放入查询键或 Mutation 变量。异常和业务拒绝继续按 `ApiResult` 区分。
