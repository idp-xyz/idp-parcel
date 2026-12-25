package application_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"slices"
	"strconv"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// Covers: 读面拿来分「要人补」与「等着」的那一份原因词，与编排写下的原因词一个不多一个不少。编排多了一种而那边没跟上，那一种会全算成要人补、
// 也筛不出来。词从源文件里认：手抄一份清单，漏的恰是新加的那一个。
func TestEveryDirectOperatingReasonIsPlaced(t *testing.T) {
	sources := func(file fs.FileInfo) bool { return !strings.HasSuffix(file.Name(), "_test.go") }
	packages, err := parser.ParseDir(token.NewFileSet(), ".", sources, 0)
	if err != nil {
		t.Fatal(err)
	}
	written := []string{}
	for _, file := range packages["application"].Files {
		ast.Inspect(file, func(node ast.Node) bool {
			spec, ok := node.(*ast.ValueSpec)
			if !ok {
				return true
			}
			if kind, ok := spec.Type.(*ast.Ident); !ok || kind.Name != "DirectOperatingReason" {
				return true
			}
			for _, value := range spec.Values {
				word, err := strconv.Unquote(value.(*ast.BasicLit).Value)
				if err != nil {
					t.Fatal(err)
				}
				written = append(written, word)
			}
			return true
		})
	}
	placed := ports.DirectOperatingReasonWords()
	slices.Sort(written)
	slices.Sort(placed)
	if len(written) == 0 || !slices.Equal(written, placed) {
		t.Fatalf("编排写下的 %v\n读面认得的 %v", written, placed)
	}
	if !slices.Contains(ports.DirectOperatingReasonsAt(ports.OperatingParcelToFix), ports.DirectOperatingAwaitsConfirmation) {
		t.Fatal("预估口径上缺客户一侧应算要人补")
	}
}
