package postgres_test

import (
	"fmt"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
)

// Covers: 决定种类目录（accessidentity.DecisionKinds）里的每一种都登得进操作者册。目录与库上决定种类那条 CHECK 是两处写的同一个
// 封闭集，Go 这边加了种类而迁移漏了，在线登这一种授予就被库拒、答没形成答复；各票自己的授予测试只登它那几种，漏不出来。这里逐种
// 经真登记册登一笔，并读回持有。
func TestEveryCatalogueDecisionKindIsGrantableInTheRegister(t *testing.T) {
	register := newOperatorRegister(t)
	subject := subjectOf(t, "https://id.syn.example/dex", "SYN-OPERATOR-CATALOGUE")
	expectOutcome(t, "bind", register.bind(t, bindingOf(t, subject, "SYN-TENANT-01", "SYN-BIND-BASIS")), accessidentity.OperatorRegistrationRecorded)
	interval, err := accessidentity.NewEffectiveInterval(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	kinds := accessidentity.DecisionKinds()
	for index, kind := range kinds {
		grant, err := accessidentity.NewOperationDecisionGrant("SYN-TENANT-01", fmt.Sprintf("SYN-DECISION-CATALOGUE-%03d", index), subject,
			kind, interval, "SYN-GRANT-BASIS")
		if err != nil {
			t.Fatalf("%s：%v", kind, err)
		}
		expectOutcome(t, kind.String(), register.grant(t, grant), accessidentity.OperatorRegistrationRecorded)
	}
	standing := register.standing(t, subject)
	at := time.Date(2026, 10, 26, 0, 0, 0, 0, time.UTC)
	for _, kind := range kinds {
		if !standing.HoldsDecisionAt(kind, at) {
			t.Errorf("%s 登了却读不回持有", kind)
		}
	}
}
