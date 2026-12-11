package registrationjson

import (
	"encoding/json"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/referenceconfig"
)

// 随产品发布的参考配置列给页面当引用的候选：规则包里引提交条件、时点语义的那几格原先只能手敲 `REFCFG-1:` 串，
// 页面上看不到产品随附了哪几份，照占位符填一个不透明串又能发布、只是执行器永远读不懂（用户 2026-12-03 定上线全流程里
// 缺页面的都补）。哪一格该引哪个目录是页面的事；这里只列「有哪几版、叫什么、引用串怎么写」，不解释原文。

// ReferenceConfiguration 是一份已发布参考配置的一版。Citation 是登记时原样填进引用格的串。
type ReferenceConfiguration struct {
	Citation   string
	Identifier string
	Version    int
	Title      string
}

// ReleasedReferenceConfigurations 按标识、版本列出已发布的、引得着的参考配置。产品模板不在其中：它是起草的起点，不是哪一格
// 的依据，列进候选就会有人把它的引用串填进规则引用，发布收得下、执行器读不懂。任一份打不开或没有标题即交回错误：进程启动时
// 调它，一份坏掉的参考配置不该等到有人打开表单才发现；没有标题的那份在候选里只能显一串标识，人挑不出它是什么。
func ReleasedReferenceConfigurations() ([]ReferenceConfiguration, error) {
	released := referenceconfig.Released()
	listed := make([]ReferenceConfiguration, 0, len(released))
	for _, reference := range released {
		if strings.HasPrefix(reference.Identifier(), productTemplateDirectory) {
			continue
		}
		raw, err := referenceconfig.Open(reference)
		if err != nil {
			return nil, err
		}
		var document struct {
			Title string `json:"title"`
		}
		if err := json.Unmarshal(raw, &document); err != nil {
			return nil, fmt.Errorf("%s: %w", reference, err)
		}
		if document.Title == "" {
			return nil, fmt.Errorf("%s: no title", reference)
		}
		listed = append(listed, ReferenceConfiguration{
			Citation:   reference.Citation(),
			Identifier: reference.Identifier(),
			Version:    reference.Version(),
			Title:      document.Title,
		})
	}
	return listed, nil
}
