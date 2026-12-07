package registrationjson

import (
	"testing"

	"go.idp.xyz/idp-parcel/referenceconfig"
)

// Covers: 列给页面的参考配置就是已发布的每一版，一版不多一版不少；每一行的引用串交回登记口时认得出、打得开，
// 与标识、版本对得上。
func TestReleasedReferenceConfigurationsListEveryReleaseWithACitationRegistrationAccepts(t *testing.T) {
	listed, err := ReleasedReferenceConfigurations()
	if err != nil {
		t.Fatalf("列参考配置：%v", err)
	}
	released := referenceconfig.Released()
	if len(listed) != len(released) {
		t.Fatalf("列出 %d 份，已发布 %d 份", len(listed), len(released))
	}
	for at, entry := range listed {
		reference, claimed, err := referenceconfig.OpenCitation(entry.Citation)
		if !claimed || err != nil {
			t.Fatalf("%q 交回登记口认不出或打不开：%v", entry.Citation, err)
		}
		if reference != released[at] || entry.Identifier != reference.Identifier() || entry.Version != reference.Version() {
			t.Fatalf("第 %d 行 %+v 与已发布的 %s 对不上", at, entry, released[at])
		}
		if entry.Title == "" {
			t.Fatalf("%s 没有标题", entry.Citation)
		}
	}
}
