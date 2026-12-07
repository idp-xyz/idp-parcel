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
				command.Spec.Format.Pattern() != item.Format || command.Spec.Basis.String() != adoptedFrom.Citation() {
				t.Fatalf("%s/%s 列的与采用到的不是同一份：%+v", entry.Reference, item.TypeCode, command.Spec)
			}
		}
	}
	// 中国大陆与新加坡各发过两版：两版都在，页面才能让人照旧引第 1 版。
	for _, country := range []string{"CN", "SG"} {
		if got := versions[country]; len(got) != 2 || got[0] != 1 || got[1] != 2 {
			t.Errorf("%s 的版本：%v", country, got)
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
