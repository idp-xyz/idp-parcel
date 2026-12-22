// Package customerscope 是运营查阅按客户收窄的公共一段：一位操作者看得见哪些客户账户，与把它落到各册查询条件上的写法。
//
// 行上直接记着客户账户的用 Account；记的是包裹、箱件或合包的用 Object，包裹归谁、箱件里是哪些包裹分别读托运与节点作业发布的
// 只读视图（parcel_shipment.customer_parcel、node_operations.work_object_parcel），不去碰那两家的表。一行牵涉几个客户的，全看得见
// 才看得见；说不出是哪家的，只有看得见全部客户的人看得见。看不见与查无同答（ADR-0385）。
package customerscope

import (
	"slices"
	"strconv"
	"strings"
)

// Visibility 的零值是什么都看不见：没授不是全部，全部要显式授。
type Visibility struct {
	all      bool
	accounts []string
}

// New 收认证信封上的客户可见范围：all 为真是显式的全部客户；为假时 accounts 是点名的客户账户，空即什么都看不见。
func New(all bool, accounts []string) Visibility {
	if all {
		return All()
	}
	return Visibility{accounts: slices.Clone(accounts)}
}

// All 是看得见全部客户。
func All() Visibility { return Visibility{all: true} }

func (visibility Visibility) All() bool { return visibility.all }

// Accounts 交回点名的客户账户，从不为 nil：它原样进库上的 `= ANY(...)`，NULL 会让整条条件答不出真假。
func (visibility Visibility) Accounts() []string {
	return append([]string{}, visibility.accounts...)
}

func (visibility Visibility) Sees(account string) bool {
	return visibility.all || slices.Contains(visibility.accounts, account)
}

// customersSlot 是条件里留给看得见的客户账户的那一格，Cut 换成参数位。
const customersSlot = "{customers}"

// Cut 把可见条件接在一册的固定条件后面，并把看得见的客户账户添进参数。看得见全部客户的不加条件。args 的头一格须是租户：
// 各条件里租户恒为 $1。condition 里的列名若不带别名，不能与本包两个视图的列同名。
func (visibility Visibility) Cut(base string, args []any, condition string) (string, []any) {
	narrowed, bound := visibility.Condition(args, condition)
	if base == "" {
		base = "TRUE"
	}
	if visibility.all {
		return base, bound
	}
	return "(" + base + ") AND " + narrowed, bound
}

// Condition 单独交回那一句，给不经 cataloguepage 的读口用；看得见全部客户的是 TRUE。
func (visibility Visibility) Condition(args []any, condition string) (string, []any) {
	if visibility.all {
		return "TRUE", args
	}
	bound := append(slices.Clone(args), visibility.Accounts())
	return "COALESCE((" + strings.ReplaceAll(condition, customersSlot, "$"+strconv.Itoa(len(bound))) + "), false)", bound
}

// Account 判记着客户账户的一列。
func Account(column string) string {
	return column + ` = ANY(` + customersSlot + `)`
}

// Accounts 判记着几个客户账户的一列（text[]）：都看得见才算。
func Accounts(column string) string {
	return `cardinality(` + column + `) > 0 AND ` + column + ` <@ ` + customersSlot + `::text[]`
}

// Parcel 判记着包裹的一列。
func Parcel(column string) string {
	return column + ` IN (SELECT owned.owned_parcel FROM parcel_shipment.customer_parcel AS owned
		WHERE owned.tenant_id = $1 AND owned.owner_account = ANY(` + customersSlot + `))`
}

// Object 判记着作业对象的一列：包裹看归属；箱件与合包看里面装过的每一件包裹，全看得见才算，认不出装着什么的不算。
func Object(column string) string {
	return `(` + Parcel(column) + ` OR (SELECT bool_and(COALESCE(` + Parcel("held.work_parcel") + `, false))
		FROM node_operations.work_object_parcel AS held
		WHERE held.tenant_id = $1 AND held.work_object = ` + column + `))`
}

// EachObject 判一组作业对象（text[] 表达式）：一件都没有的不算，有的全看得见才算。
func EachObject(array string) string {
	return `(SELECT bool_and(COALESCE(` + Object("each_object.reference") + `, false)) FROM unnest(` + array + `) AS each_object(reference))`
}
