package domain

import (
	"fmt"
	"slices"
)

// PartyServiceCategory 是往来单位的服务类型：我们向这家单位买的是哪一类服务。它是供应商目录上的分类，登在参与方资料上，
// 给名录的筛选与找人用；不是参与方角色（角色说的是一段关系里谁对谁是客户、供应商），也不是履约段——某一件包裹的某一段
// 实际由谁承运，由运输履约按段判，不读这一格。
//
// 词按「单独卖给我们的是什么」取，不按货经过哪几段取：一家负责到底的供应商登全程服务，不把揽收、干线、报关、派送逐个
// 勾上——它不单卖其中一段，勾上会让它出现在找那一段的人的名单里。
type PartyServiceCategory string

const (
	// EndToEndService：门到门、专线小包一类，一家对整票负责。各段实际由谁做另记。
	EndToEndService PartyServiceCategory = "END_TO_END"
	// ExpressPostalService：快递公司与邮政，自己的网络从收寄做到投递。
	ExpressPostalService PartyServiceCategory = "EXPRESS_POSTAL"
	AirLinehaulService   PartyServiceCategory = "AIR_LINEHAUL"
	OceanLinehaulService PartyServiceCategory = "OCEAN_LINEHAUL"
	RoadLinehaulService  PartyServiceCategory = "ROAD_LINEHAUL"
	RailLinehaulService  PartyServiceCategory = "RAIL_LINEHAUL"
	// PickupDrayageService：上门揽收、拖车与短途转运。
	PickupDrayageService PartyServiceCategory = "PICKUP_DRAYAGE"
	// LastMileService：只做目的地派送。
	LastMileService         PartyServiceCategory = "LAST_MILE"
	CustomsBrokerageService PartyServiceCategory = "CUSTOMS_BROKERAGE"
	WarehousingService      PartyServiceCategory = "WAREHOUSING"
	// ChannelProviderService：用自己的账号转卖承运商服务的渠道商。卖的仍是某个承运商的一项服务，与全程服务不同。
	ChannelProviderService PartyServiceCategory = "CHANNEL_PROVIDER"
	InsuranceService       PartyServiceCategory = "INSURANCE"
	OtherService           PartyServiceCategory = "OTHER"
)

// partyServiceCategories 是词表，次序即名录筛选与读出的次序。
var partyServiceCategories = []PartyServiceCategory{
	EndToEndService, ExpressPostalService,
	AirLinehaulService, OceanLinehaulService, RoadLinehaulService, RailLinehaulService,
	PickupDrayageService, LastMileService,
	CustomsBrokerageService, WarehousingService, ChannelProviderService, InsuranceService, OtherService,
}

// PartyServiceCategoryWords 按词表次序列出服务类型的全部词。读口的筛选维词表、分面与答复行上的次序都取这一份。
func PartyServiceCategoryWords() []string {
	words := make([]string, len(partyServiceCategories))
	for index, category := range partyServiceCategories {
		words[index] = string(category)
	}
	return words
}

// NewPartyServiceCategories 复核一组服务类型：词要在词表里、同一组内不重复，交回的照词表次序排——同一组类型只有一种
// 写法，资料修订的内容摘要才不随勾选的先后变。空组交回 nil。
func NewPartyServiceCategories(words []string) ([]PartyServiceCategory, error) {
	if len(words) == 0 {
		return nil, nil
	}
	chosen := make(map[PartyServiceCategory]bool, len(words))
	for _, word := range words {
		category := PartyServiceCategory(word)
		if !slices.Contains(partyServiceCategories, category) {
			return nil, fmt.Errorf("%w: unknown service category %q", ErrInvalidBusinessPartyProfile, word)
		}
		if chosen[category] {
			return nil, fmt.Errorf("%w: duplicate service category %s", ErrInvalidBusinessPartyProfile, word)
		}
		chosen[category] = true
	}
	result := make([]PartyServiceCategory, 0, len(chosen))
	for _, category := range partyServiceCategories {
		if chosen[category] {
			result = append(result, category)
		}
	}
	return result, nil
}

// PartyServiceCategoryStrings 把一组服务类型写成词，给快照与在线口原样搬。空组交回 nil。
func PartyServiceCategoryStrings(categories []PartyServiceCategory) []string {
	if len(categories) == 0 {
		return nil
	}
	words := make([]string, len(categories))
	for index, category := range categories {
		words[index] = string(category)
	}
	return words
}
