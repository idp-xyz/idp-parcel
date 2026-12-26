package domain

import (
	"errors"
	"fmt"
	"sort"
	"strings"
	"unicode/utf8"
)

// ErrInvalidChargeCodeName 说明登进计价费用代码目录的名称不成形。
var ErrInvalidChargeCodeName = errors.New("parcel pricing: invalid charge code name")

// maxChargeCodeNameRunes 是名称的字数上限：价卡的费用行、试算与账单上都要一行放得下。
const maxChargeCodeNameRunes = 40

// ChargeCodeName 是计价费用代码的名称，租户自己起。只去掉首尾空白，不改写字面。
type ChargeCodeName struct{ value string }

func NewChargeCodeName(value string) (ChargeCodeName, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return ChargeCodeName{}, fmt.Errorf("%w: blank", ErrInvalidChargeCodeName)
	}
	if utf8.RuneCountInString(trimmed) > maxChargeCodeNameRunes {
		return ChargeCodeName{}, fmt.Errorf("%w: longer than %d characters", ErrInvalidChargeCodeName, maxChargeCodeNameRunes)
	}
	return ChargeCodeName{value: trimmed}, nil
}

func (name ChargeCodeName) String() string { return name.value }

// ChargeCodeRegistration 是计价费用代码目录的一次登记：代码与名称。代码只在目录这一处定义，价卡、仓储计费方案与结算的
// 费用项目映射都只从目录里选；代码登了不变，改名是给同一个代码追加一版名称，已落的卡与评价一行不碰。
type ChargeCodeRegistration struct {
	code ChargeCode
	name ChargeCodeName
	seen ChargeCodeSeenRevision
}

// ChargeCodeSeenRevision 是登记的人照着这个代码的哪一版来登的：零版即他看到目录上还没有。别人在这以后又登过的，不能悄悄盖掉。
// 没说的不核——受控登记口照目录上最新一版往后追加。
type ChargeCodeSeenRevision struct {
	revision int
	stated   bool
}

func NewChargeCodeSeenRevision(revision int) (ChargeCodeSeenRevision, error) {
	if revision < 0 {
		return ChargeCodeSeenRevision{}, fmt.Errorf("%w: seen revision %d", ErrInvalidChargeCode, revision)
	}
	return ChargeCodeSeenRevision{revision: revision, stated: true}, nil
}

// Allows 答照着这一版来登，此刻最新是 latest 版时还作不作数。
func (seen ChargeCodeSeenRevision) Allows(latest int) bool {
	return !seen.stated || seen.revision == latest
}

func NewChargeCodeRegistration(code ChargeCode, name ChargeCodeName) (ChargeCodeRegistration, error) {
	if !code.valid() {
		return ChargeCodeRegistration{}, ErrInvalidChargeCode
	}
	if name.value == "" {
		return ChargeCodeRegistration{}, fmt.Errorf("%w: blank", ErrInvalidChargeCodeName)
	}
	return ChargeCodeRegistration{code: code, name: name}, nil
}

func (registration ChargeCodeRegistration) Code() ChargeCode     { return registration.code }
func (registration ChargeCodeRegistration) Name() ChargeCodeName { return registration.name }

// Seeing 带上登记的人照着哪一版。
func (registration ChargeCodeRegistration) Seeing(seen ChargeCodeSeenRevision) ChargeCodeRegistration {
	registration.seen = seen
	return registration
}
func (registration ChargeCodeRegistration) Seen() ChargeCodeSeenRevision { return registration.seen }

// BuiltInChargeCodes 是引擎自己出的费用行用的码（总额上下限的补足与冲减，ADR-0348）。它们不由哪张卡声明，所以每个租户的
// 目录里都算有，不用登；登了只是给它起租户自己的名称。
func BuiltInChargeCodes() []ChargeCode {
	return []ChargeCode{MinimumChargeCode(), MaximumChargeCode()}
}

// IsBuiltInChargeCode 说这个码是不是产品内置的那几个。
func IsBuiltInChargeCode(code string) bool {
	for _, builtIn := range BuiltInChargeCodes() {
		if builtIn.value == code {
			return true
		}
	}
	return false
}

// ChargeCodes 列出这张卡用到的全部计价费用代码：基础运费、固定费、附加费，以及费用依赖里的被依赖码与点名的各码。
// 去重后按字面升序，目录核对与迁移收码都照这一份；漏一处，那一处的码就能绕过目录。
func (plan PricingPlanVersion) ChargeCodes() []string {
	codes := []string{plan.baseChargeCode.value}
	for _, rule := range plan.rules {
		codes = append(codes, rule.chargeCode.value)
	}
	for _, rule := range plan.structures.surchargeRules {
		codes = append(codes, rule.chargeCode.value)
	}
	for _, dependency := range plan.structures.dependencies {
		codes = append(codes, dependency.dependent.value)
		for _, code := range dependency.includes {
			codes = append(codes, code.value)
		}
		for _, code := range dependency.excludes {
			codes = append(codes, code.value)
		}
	}
	return distinctSortedCodes(codes)
}

// SettledChargeCodes 列出这张卡算出的费用可能带的全部代码：ChargeCodes 之外，再加总额上下限占用的内置码（只占声明了的那一端）。
// 结算按码找费用项目映射，要映射的就是这一份；目录核对仍按 ChargeCodes，内置码不必登记。
func (plan PricingPlanVersion) SettledChargeCodes() []string {
	codes := plan.ChargeCodes()
	for _, code := range plan.structures.reservedChargeCodes() {
		codes = append(codes, code.value)
	}
	return distinctSortedCodes(codes)
}

// ChargeCodes 列出这张仓储计费方案各条规则的计价费用代码，去重后升序。
func (plan WarehousePlan) ChargeCodes() []string {
	codes := make([]string, 0, len(plan.Rules))
	for _, rule := range plan.Rules {
		codes = append(codes, rule.Code)
	}
	return distinctSortedCodes(codes)
}

func distinctSortedCodes(codes []string) []string {
	seen := make(map[string]struct{}, len(codes))
	kept := make([]string, 0, len(codes))
	for _, code := range codes {
		if code == "" {
			continue
		}
		if _, ok := seen[code]; ok {
			continue
		}
		seen[code] = struct{}{}
		kept = append(kept, code)
	}
	sort.Strings(kept)
	return kept
}
