package domain

import (
	"errors"
	"testing"
	"time"
)

func TestAPortCountryIsTwoUpperCaseLetters(t *testing.T) {
	if country, err := NewCustomsPortCountry("US"); err != nil || country.String() != "US" || !country.Registered() {
		t.Fatalf("US：country=%q err=%v", country.String(), err)
	}
	for _, bad := range []string{"", "us", "USA", "U", " US", "U1"} {
		if _, err := NewCustomsPortCountry(bad); !errors.Is(err, ErrCustomsPortCountryMalformed) {
			t.Fatalf("%q：err=%v，想要 ErrCustomsPortCountryMalformed", bad, err)
		}
	}
	if (CustomsPortCountry{}).Registered() {
		t.Fatal("零值该是没登国家")
	}
}

// 美国线的收件国一侧只认所经口岸在美国的进口路径：新加坡的进口路径与它无关，不替它作保。
func TestAnImportPathInAnotherCountryDoesNotCoverTheDestination(t *testing.T) {
	judgment := fold(t, candidateRef(t, "cand-cn-us"), "CN", true, "US", true, applicableEntries(t))
	if judgment.Outcome() != CustomsUnavailable || judgment.UnavailableReason() != PathDirectionNotCovered {
		t.Fatalf("outcome/reason = %q/%q，想要不可用·收件国一侧没有进口路径",
			judgment.Outcome().String(), judgment.UnavailableReason().String())
	}
	if direction, ok := judgment.UnavailableDirection(); !ok || direction != ImportManifest {
		t.Fatalf("direction = %q/%v，该指名进口一侧", direction.String(), ok)
	}

	entries := applicableEntries(t)
	entries.Ports = append(entries.Ports, portRecord(t, "SYN-PORT-LAX-01", "US", opensAt("2026-01-01"), time.Time{}))
	entries.Paths = append(entries.Paths, pathRecord(t, "SYN-PATH-US-IMPORT-01", "SYN-PORT-LAX-01", "IMPORT",
		"SYN-MODE-FORMAL-01", opensAt("2026-01-01"), time.Time{}))
	if judgment := fold(t, candidateRef(t, "cand-cn-us"), "CN", true, "US", true, entries); judgment.Outcome() != CustomsAvailable {
		t.Fatalf("outcome = %q，登了美国的进口路径之后该可用", judgment.Outcome().String())
	}
}

// 出口一侧同理：寄件国是新加坡时，经深圳口岸的出口路径不算数。
func TestAnExportPathInAnotherCountryDoesNotCoverTheOrigin(t *testing.T) {
	judgment := fold(t, candidateRef(t, "cand-sg-cn"), "SG", true, "CN", true, applicableEntries(t))
	if judgment.Outcome() != CustomsUnavailable || judgment.UnavailableReason() != PathDirectionNotCovered {
		t.Fatalf("outcome/reason = %q/%q，想要不可用·寄件国一侧没有出口路径",
			judgment.Outcome().String(), judgment.UnavailableReason().String())
	}
	if direction, ok := judgment.UnavailableDirection(); !ok || direction != ExportManifest {
		t.Fatalf("direction = %q/%v，该指名出口一侧", direction.String(), ok)
	}
}

// 口岸没登国家时判断不替它猜：这一侧找不到对得上的路径，又有路径经这个口岸，就答状态未知并指名它。
func TestAPortWithoutCountryLeavesTheSideUnknownAndNamesThePort(t *testing.T) {
	entries := applicableEntries(t)
	entries.Ports[1] = portRecord(t, "SYN-PORT-SIN-01", "", opensAt("2026-01-01"), time.Time{})
	judgment := fold(t, candidateRef(t, "cand-cn-sg"), "CN", true, "SG", true, entries)
	if judgment.Outcome() != CustomsStatusUnknown || judgment.UnknownReason() != PortCountryMissing {
		t.Fatalf("outcome/unknown = %q/%q，想要状态未知·口岸没登国家",
			judgment.Outcome().String(), judgment.UnknownReason().String())
	}
	if port, ok := judgment.UnregisteredPort(); !ok || port.String() != "SYN-PORT-SIN-01" {
		t.Fatalf("port = %q/%v，该指名没登国家的那个口岸", port.String(), ok)
	}
	if _, ok := fold(t, candidateRef(t, "cand-cn-sg"), "CN", true, "SG", true, applicableEntries(t)).UnregisteredPort(); ok {
		t.Fatal("可用的作答不该带没登国家的口岸")
	}

	// 这一侧已经有一条对得上的路径时，另一条经没登国家口岸的路径不拖累它。
	entries.Ports = append(entries.Ports, portRecord(t, "SYN-PORT-SIN-02", "SG", opensAt("2026-01-01"), time.Time{}))
	entries.Paths = append(entries.Paths, pathRecord(t, "SYN-PATH-SG-IMPORT-02", "SYN-PORT-SIN-02", "IMPORT",
		"SYN-MODE-FORMAL-01", opensAt("2026-01-01"), time.Time{}))
	if judgment := fold(t, candidateRef(t, "cand-cn-sg"), "CN", true, "SG", true, entries); judgment.Outcome() != CustomsAvailable {
		t.Fatalf("outcome = %q，有一条对得上的进口路径就该可用", judgment.Outcome().String())
	}
}

// 口岸的国家登晚了照样认：判断时点固定在委托提交那一刻，那一版没登国家，取之后最早登了国家的那一版。
func TestACountryRegisteredLaterFillsTheEarlierVersion(t *testing.T) {
	entries := applicableEntries(t)
	registeredAt := applicabilityAsOf.Add(time.Hour)
	entries.Ports = []CustomsPortRecord{
		entries.Ports[0],
		portRecord(t, "SYN-PORT-SIN-01", "", opensAt("2026-01-01"), registeredAt),
		portRecord(t, "SYN-PORT-SIN-01", "SG", registeredAt, time.Time{}),
	}
	if judgment := fold(t, candidateRef(t, "cand-cn-sg"), "CN", true, "SG", true, entries); judgment.Outcome() != CustomsAvailable {
		t.Fatalf("outcome/unknown = %q/%q，后一版登了国家就该可用", judgment.Outcome(), judgment.UnknownReason())
	}

	// 补登的是别国，这一侧就确实没有路径，不再是说不准。
	entries.Ports[2] = portRecord(t, "SYN-PORT-SIN-01", "MY", registeredAt, time.Time{})
	if judgment := fold(t, candidateRef(t, "cand-cn-sg"), "CN", true, "SG", true, entries); judgment.Outcome() != CustomsUnavailable {
		t.Fatalf("outcome = %q，口岸在别国时该不可用", judgment.Outcome())
	}
}
