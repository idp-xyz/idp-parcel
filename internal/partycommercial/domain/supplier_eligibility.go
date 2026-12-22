package domain

import (
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"
)

// SupplyWindow 是双方身份、签约主体和一条已确认供货关系的共同有效期。
type SupplyWindow struct{ From, Until time.Time }
type SupplierEligibility struct {
	Company, Supplier                     string
	CompanyRegistered, SupplierRegistered bool
	Windows                               []SupplyWindow
}

// Check 按采购发生时点判定。终止后的新采购不可用，既有业务仍按原时点回查。
func (e SupplierEligibility) Check(at time.Time) error {
	switch {
	case !e.CompanyRegistered || e.Company == "":
		return errors.New("签约主体或其对应单位未登记")
	case !e.SupplierRegistered || e.Supplier == "":
		return errors.New("供应商未登记，请先核对往来单位")
	case e.Company == e.Supplier:
		return errors.New("签约主体和供应商不能是同一单位")
	}
	for _, w := range e.Windows {
		if !w.From.IsZero() && !at.Before(w.From) && (w.Until.IsZero() || at.Before(w.Until)) {
			return nil
		}
	}
	return errors.New("所选时间内双方没有有效的供应商或承运商代理关系，请核对主体、单位状态和合作期限")
}

// 只填方案时随价，指名版本时锁价。同一方案同时出现两种写法会让锁价失去约束。
func CheckPurchasePlans(refs []string, customs bool) error {
	if len(refs) == 0 {
		return errors.New("请指定采购价格表")
	}
	if customs && len(refs) > 1 {
		return errors.New("报关计费须唯一确定采购价格表，请只选一张或单独签订报关协议")
	}
	seen := map[string]bool{}
	for _, raw := range refs {
		id, v, pinned := strings.Cut(raw, "@")
		if id == "" || pinned && (v == "" || strings.Contains(v, "@")) || strings.IndexFunc(raw, func(c rune) bool { return unicode.IsSpace(c) || unicode.IsControl(c) }) >= 0 {
			return fmt.Errorf("采购价格表 %q 格式错误，请填写方案编号或方案编号@版本", raw)
		}
		if seen[id] {
			return fmt.Errorf("采购价格表 %s 重复，同一方案只能约定一种价格方式和一个版本", id)
		}
		seen[id] = true
	}
	return nil
}

type PurchaseCard struct {
	Version, Direction, Scope string
	From, Until               time.Time
	Retired                   bool
}

// 完全没有价卡的方案可以先签约，业务发生时仍须匹配真实价卡。已有方案须核对方向、范围与约定版本。
func CheckPurchaseCard(ref, scope string, at time.Time, cards []PurchaseCard) error {
	if len(cards) == 0 {
		return nil
	}
	_, version, pinned := strings.Cut(ref, "@")
	found, buy, match := false, false, false
	available := 0
	for _, c := range cards {
		if pinned && version != c.Version {
			continue
		}
		found = true
		if c.Direction != "BUY" {
			continue
		}
		buy = true
		if scope != c.Scope {
			continue
		}
		match = true
		if !c.Retired && !at.Before(c.From) && (c.Until.IsZero() || at.Before(c.Until)) {
			available++
		}
	}
	switch {
	case available == 1:
		return nil
	case available > 1:
		return fmt.Errorf("采购价格表 %s 存在重叠版本，请指定版本", ref)
	case !found:
		return fmt.Errorf("采购价格表 %s 指定的版本不存在", ref)
	case !buy:
		return fmt.Errorf("%s 不是采购价格表，请选择成本价卡", ref)
	case !match:
		return fmt.Errorf("采购价格表 %s 与协议的适用范围不同", ref)
	default:
		return fmt.Errorf("采购价格表 %s 在协议适用时间不可用，请核对生效时间、截止时间与退役状态", ref)
	}
}
