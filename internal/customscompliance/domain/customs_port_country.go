package domain

import (
	"errors"
	"fmt"
)

// ErrCustomsPortCountryMalformed 表示登记方给了口岸所在国，却不是两位大写字母的国家 / 地区码。
var ErrCustomsPortCountryMalformed = errors.New("customs compliance: customs port country is malformed")

// CustomsPortCountry 是口岸目录一版上的所在国家 / 地区码（ISO 3166-1 alpha-2，与服务区域覆盖国同一套写法）。关务适用性
// 判断靠它把寄件国一侧对到出口路径、收件国一侧对到进口路径：一条申报路径只在它所经口岸的那个国家管用，口岸不登国家时，
// 任一国的进口路径都能替美国线作保（2026-12-08 用户定，见 dox/decisions.md「关务与贸易合规」）。
//
// 零值即这一版没登国家——迁移之前登下的版本都是这一格。判断不替它猜国家，经它的路径答状态未知、指名这个口岸。
type CustomsPortCountry struct{ code string }

// NewCustomsPortCountry 按写法收下国家码；不合格即拒，不转大写、不去空白——静默改写会让登进去的与登记方写的不是同一串字。
func NewCustomsPortCountry(code string) (CustomsPortCountry, error) {
	if len(code) != 2 || !upperLetter(code[0]) || !upperLetter(code[1]) {
		return CustomsPortCountry{}, fmt.Errorf("%w: %q", ErrCustomsPortCountryMalformed, code)
	}
	return CustomsPortCountry{code: code}, nil
}

func upperLetter(b byte) bool { return b >= 'A' && b <= 'Z' }

// Registered 说这一版登没登国家。
func (country CustomsPortCountry) Registered() bool { return country.code != "" }

func (country CustomsPortCountry) String() string { return country.code }
