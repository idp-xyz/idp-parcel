package domain

import (
	"testing"
	"time"
)

func TestSupplierEligibilityIsPerBuyerAndInstant(t *testing.T) {
	start := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	eligible := SupplierEligibility{Company: "company", Supplier: "supplier", CompanyRegistered: true, SupplierRegistered: true, Windows: []SupplyWindow{{From: start, Until: start.Add(time.Hour)}}}
	if eligible.Check(start) != nil || eligible.Check(start.Add(-time.Second)) == nil || eligible.Check(start.Add(time.Hour)) == nil {
		t.Fatal("采购资格应遵循左闭右开的合作区间")
	}
	for _, f := range []func(*SupplierEligibility){
		func(e *SupplierEligibility) { e.Supplier = e.Company }, func(e *SupplierEligibility) { e.CompanyRegistered = false }, func(e *SupplierEligibility) { e.SupplierRegistered = false }, func(e *SupplierEligibility) { e.Windows = nil },
	} {
		invalid := eligible
		f(&invalid)
		if invalid.Check(start) == nil {
			t.Fatal("同一方、自身未登记或没有有效合作均不能采购")
		}
	}
}
func TestPurchasePlanTerms(t *testing.T) {
	for _, v := range [][]string{{"A", "B@v2"}, {"SYN-CN@1"}, {"A"}} {
		if err := CheckPurchasePlans(v, false); err != nil {
			t.Fatal(err)
		}
	}
	for _, v := range [][]string{{"A", "A"}, {"A@v1", "A"}, {"A", "A@v2"}, {"A@"}, {"@1"}, {"A@@2"}, {" A "}, {"A", "A@v1"}, {"A@v1", "A@v1"}} {
		if CheckPurchasePlans(v, false) == nil {
			t.Fatalf("不能接受 %v", v)
		}
	}
	if CheckPurchasePlans([]string{"A", "B"}, true) == nil {
		t.Fatal("报关计费必须能唯一确定采购价卡")
	}
}
func TestPurchaseCardDirectionScopeAndSelection(t *testing.T) {
	at := time.Now()
	c := PurchaseCard{Version: "v2", Direction: "BUY", Scope: "CN", From: at}
	if CheckPurchaseCard("A", "CN", at, nil) != nil || CheckPurchaseCard("A@v2", "CN", at, []PurchaseCard{c}) != nil {
		t.Fatal("未导入可待配置，已导入要匹配")
	}
	prior := c
	prior.Version = "v1"
	if CheckPurchaseCard("A", "CN", at, []PurchaseCard{prior, c}) == nil || CheckPurchaseCard("A@v1", "CN", at, []PurchaseCard{prior, c}) != nil {
		t.Fatal("版本重叠时必须指定版本")
	}
	if CheckPurchaseCard("A@v1", "CN", at, []PurchaseCard{c}) == nil {
		t.Fatal("禁止错误锁价版本")
	}
	for _, change := range []func(*PurchaseCard){func(p *PurchaseCard) { p.Direction = "SELL" }, func(p *PurchaseCard) { p.Scope = "US" }, func(p *PurchaseCard) { p.Until = at }, func(p *PurchaseCard) { p.Retired = true }} {
		bad := c
		change(&bad)
		if CheckPurchaseCard("A", "CN", at, []PurchaseCard{bad}) == nil {
			t.Fatal(bad)
		}
	}
}
