package ports

import "go.idp.xyz/idp-parcel/internal/platform/cataloguepage"

// 本文件是本上下文列表读口的查询声明（ADR-0144 决定三、四、七；票 catalogue-read-pagination-rollout/10）：可排维按答复体的
// JSON 字段名点名，查询对象由端点按它解出，各维落到哪一列在 postgres 读面里。缺省序保迁移前的次序
// （该票 spec「缺省序保今天的次序」）。

// CodSubledgerPages 是代收分户账册（GET /collection-subledgers）的声明。
//
// 缺省序是货主客户正序，不是决定三的登记时刻倒序：迁移前按分户账四维键升序上列，同一客户名下的几本账（分责任法人、币种、
// 代收渠道）挨在一起，第一页与迁移前屏上看到的那一页同口径。行标识是四维键（客户、责任法人、币种、代收渠道），即开立面主键
// 去掉租户；按客户排时第一段与排序维重合，次序仍是迁移前的四维升序。
//
// 可排维只放缺省序这一维（该票 spec「可排维、筛选维从小放」）：开立时刻只是答复里的一格，操作者没有按它换序的需要；放出去的
// 维再收回，已在用它的调用方就开始吃 400，等确有需要时再开。筛选维 customer（客户账户）与 channel（代收渠道）
// 点名账的两边。named 是按名称找账用的：客户、责任法人、代收渠道叫什么都不在本册的列上，人搜的那个词先认成编号，哪一边是其中之一
// 都算，与 q 一起给时取并。q 在四维键与保管依据上做字面包含。各位置余额是按记账现算的派生值，不作可排维也不作筛选维：拿它排序或
// 筛选，就得为翻不到的行也扫一遍记账。
var CodSubledgerPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name:        "collection-subledgers",
	Sorts:       []cataloguepage.SortDimension{{Name: "customer", Kind: cataloguepage.Text}},
	DefaultSort: cataloguepage.Sort{Field: "customer"},
	Identity: []cataloguepage.ValueKind{
		cataloguepage.Text, cataloguepage.Text, cataloguepage.Text, cataloguepage.Text,
	},
	Filters: []cataloguepage.FilterDimension{{Name: "customer"}, {Name: "channel"}, {Name: "named"}},
})
