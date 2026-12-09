package domain

import (
	"fmt"
	"regexp"
	"strings"
)

var currencyCodePattern = regexp.MustCompile(`^[A-Z]{3}$`)

// OperatingConversion 是经营核算换算册上的一行：这一户的本位币，与某一种外币折成本位币时用哪条汇率参考序列。
// 序列取值的约定是 1 单位外币折多少本位币。本位币与汇率来源都是租户取值，产品不预选。
type OperatingConversion struct {
	from      string
	reporting string
	series    string
}

func NewOperatingConversion(from, reporting, series string) (OperatingConversion, error) {
	from, reporting, series = strings.TrimSpace(from), strings.TrimSpace(reporting), strings.TrimSpace(series)
	if !currencyCodePattern.MatchString(from) || !currencyCodePattern.MatchString(reporting) {
		return OperatingConversion{}, fmt.Errorf("%w: operating conversion currency", ErrBlankValue)
	}
	if from == reporting {
		return OperatingConversion{}, fmt.Errorf("%w: operating conversion from the reporting currency itself", ErrBlankValue)
	}
	if series == "" {
		return OperatingConversion{}, fmt.Errorf("%w: operating conversion series", ErrBlankValue)
	}
	return OperatingConversion{from: from, reporting: reporting, series: series}, nil
}

func (conversion OperatingConversion) From() string      { return conversion.from }
func (conversion OperatingConversion) Reporting() string { return conversion.reporting }
func (conversion OperatingConversion) Series() string    { return conversion.series }
