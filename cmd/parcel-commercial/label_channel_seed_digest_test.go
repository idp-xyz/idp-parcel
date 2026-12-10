package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	pcapplication "go.idp.xyz/idp-parcel/internal/partycommercial/application"
)

// 面单渠道演示产品的发布批，声明的摘要必须与按正文算出的那一串相同。证据只记 S。
func TestTheLabelChannelSeedDigestsMatchTheCanonicalBodies(t *testing.T) {
	seedDigestsMatch(t, "publish-label-channel-product.json")
}

// 演示接单规则包重发的那份发布批同上：正文去掉合同绑定、摘要跟着重算，两处漂开就灌不进去。
func TestTheRulePackageReissueSeedDigestsMatchTheCanonicalBodies(t *testing.T) {
	seedDigestsMatch(t, "publish-rule-package-reissue.json")
}

func seedDigestsMatch(t *testing.T, file string) {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "scripts", "demo-seeds", "data", "commercial", file))
	if err != nil {
		t.Fatalf("读种子：%v", err)
	}
	commands, err := publishCommandsFromJSON(raw)
	if err != nil {
		t.Fatalf("翻译：%v", err)
	}
	handler := pcapplication.NewPublishCommercialAuthorityHandler(stopAfterDigest{}, nil, nil)
	for _, command := range commands {
		result, err := handler.Handle(context.Background(), command)
		if err != nil {
			if strings.Contains(err.Error(), "digest matched; stop") {
				continue
			}
			t.Fatalf("%s：%v", command.Spec.ObjectID, err)
		}
		_, computed, ok := result.DigestReconciliation()
		if ok {
			t.Fatalf("%s 声明 %s，算出 %s", command.Spec.ObjectID, command.Spec.ContentDigest, computed)
		}
		t.Fatalf("%s 没有比摘要，也没有停在读册之前：%s", command.Spec.ObjectID, result.Outcome())
	}
}
