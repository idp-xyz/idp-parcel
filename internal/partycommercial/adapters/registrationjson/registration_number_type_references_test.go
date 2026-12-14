package registrationjson

import (
	"strings"
	"testing"
	"time"

	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/referenceconfig"
)

// Covers: 给页面列「采用」候选的那一口——已发布的每一份注册号类型参考配置都列出来（旧版不丢），别的目录的参考配置不混进来；
// 列出来的每一类，拿它的 reference 当 adopt 交给登记翻译，译得出与列表逐格相同的名称、层与格式，依据格是那一份的引用串。
// 列得出来的就是采用得了的。
func TestReleasedRegistrationNumberTypeReferencesAreExactlyWhatAdoptionAccepts(t *testing.T) {
	listed, err := ReleasedRegistrationNumberTypeReferences()
	if err != nil {
		t.Fatalf("列参考配置：%v", err)
	}
	released := 0
	for _, reference := range referenceconfig.Released() {
		if strings.HasPrefix(reference.Identifier(), registrationNumberTypeReferenceDirectory) {
			released++
		}
	}
	if len(listed) != released || released == 0 {
		t.Fatalf("列了 %d 份，已发布 %d 份", len(listed), released)
	}

	tenant, err := pcdomain.NewTenantID("tenant-1")
	if err != nil {
		t.Fatal(err)
	}
	versions := map[string][]int{}
	for _, entry := range listed {
		versions[entry.CountryCode] = append(versions[entry.CountryCode], entry.Version)
		if entry.Reference != registrationNumberTypeReferenceDirectory+entry.CountryCode+"@"+itoa(entry.Version) || entry.Title == "" || entry.Source == "" || len(entry.Types) == 0 {
			t.Fatalf("这一份的头不全：%+v", entry)
		}
		for _, item := range entry.Types {
			if len(item.Samples) == 0 {
				t.Errorf("%s/%s 没带样例", entry.Reference, item.TypeCode)
			}
			command, adoptedFrom, err := RegistrationNumberTypeCommand(tenant, RegistrationNumberTypeDocument{
				CountryCode: entry.CountryCode, TypeCode: item.TypeCode, Revision: 1, Adopt: entry.Reference,
				EffectiveFrom: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
			})
			if err != nil {
				t.Fatalf("%s/%s 列得出来却采用不了：%v", entry.Reference, item.TypeCode, err)
			}
			if adoptedFrom.String() != entry.Reference || command.Spec.Name.String() != item.Name || command.Spec.Layer.String() != item.Layer ||
				command.Spec.Format.Pattern() != item.Format || command.Spec.CheckDigit.String() != item.CheckDigit ||
				command.Spec.Basis.String() != adoptedFrom.Citation() {
				t.Fatalf("%s/%s 列的与采用到的不是同一份：%+v", entry.Reference, item.TypeCode, command.Spec)
			}
		}
	}
	// 发过不止一版的国家 / 地区每一版都在：页面才能让人照旧引旧版，已采用旧版的类型也才读得回它的样例。
	for country, got := range versions {
		for index, version := range got {
			if version != index+1 {
				t.Errorf("%s 的版本：%v", country, got)
			}
		}
	}
	for country, want := range map[string]int{"CN": 4, "SG": 3, "JP": 2, "GB": 2, "HK": 2, "FR": 2, "US": 1} {
		if len(versions[country]) != want {
			t.Errorf("%s 的版本：%v", country, versions[country])
		}
	}
	// 校验位算法只在点了名的那一版、那一类上：旧版与同版的别的类型都不带。
	checked := map[string]string{}
	for _, entry := range listed {
		for _, item := range entry.Types {
			if item.CheckDigit != "" {
				checked[entry.Reference+" "+item.TypeCode] = item.CheckDigit
			}
		}
	}
	wantChecked := map[string]string{
		"party-commercial/registration-number-types/CN@3 USCC":         "CN_UNIFIED_SOCIAL_CREDIT",
		"party-commercial/registration-number-types/CN@4 USCC":         "CN_UNIFIED_SOCIAL_CREDIT",
		"party-commercial/registration-number-types/JP@2 CORPORATE_NO": "JP_CORPORATE_NUMBER",
		"party-commercial/registration-number-types/FR@2 SIREN":        "LUHN",
		"party-commercial/registration-number-types/FI@2 BUSINESS_ID":  "FI_BUSINESS_ID",
		"party-commercial/registration-number-types/HR@2 OIB":          "ISO_7064_MOD_11_10",
		"party-commercial/registration-number-types/HR@2 MBS":          "ISO_7064_MOD_11_10",
		"party-commercial/registration-number-types/SI@2 MATICNA":      "SI_REGISTRATION_NUMBER",
	}
	if len(checked) != len(wantChecked) {
		t.Errorf("带校验位算法的类型：%v", checked)
	}
	for key, want := range wantChecked {
		if checked[key] != want {
			t.Errorf("%s 的校验位算法 = %q, want %q", key, checked[key], want)
		}
	}
}

func itoa(number int) string {
	digits := ""
	for number > 0 {
		digits = string(rune('0'+number%10)) + digits
		number /= 10
	}
	return digits
}
