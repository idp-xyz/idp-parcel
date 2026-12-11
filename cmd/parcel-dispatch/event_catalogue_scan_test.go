package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"io/fs"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"

	"go.idp.xyz/idp-bento-go/eventing"
)

// 本文件从源码里列出产品能发出的每一类事件：扫 internal 与 cmd 下非测试 Go 文件里构造的每一份 eventing.Envelope，取它的
// Type。事件类型没有中心目录——各上下文的交接口各自声明常量、各自装信封——所以从构造处反推，不靠谁记得往哪张表里
// 添一行。
//
// 解得出的写法：Type 直接取本包或别包的字符串常量（含 eventing.EventType(...) 转换）。解不出的写法——Type 取局部变量或
// 结构体字段（几种形状共用一处装信封）——退一步取同一文件里声明的、形如事件类型的常量：那几种形状的常量都声明在装信封
// 的同一个文件里。连这一步也取不到就报出那个文件，不静默漏掉。

const moduleImportPath = "go.idp.xyz/idp-parcel"

// eventTypeShape 是事件类型字面的形状：<上下文>.<对象>.<动作>，各段小写连字符。
var eventTypeShape = regexp.MustCompile(`^[a-z]+(-[a-z]+)*(\.[a-z]+(-[a-z]+)*){2,}$`)

type scannedFile struct {
	path    string
	syntax  *ast.File
	imports map[string]string
}

type scannedPackage struct {
	files  []*scannedFile
	consts map[string]ast.Expr
	// constFile 记每个常量声明在哪个文件：退一步时只取装信封那个文件里的。
	constFile map[string]string
}

type eventCatalogue struct {
	root     string
	packages map[string]*scannedPackage
}

func scanEventCatalogue(t *testing.T) *eventCatalogue {
	t.Helper()
	root, err := filepath.Abs(filepath.Join("..", ".."))
	if err != nil {
		t.Fatalf("仓根：%v", err)
	}
	catalogue := &eventCatalogue{root: root, packages: map[string]*scannedPackage{}}
	fset := token.NewFileSet()
	for _, top := range []string{"internal", "cmd"} {
		err := filepath.WalkDir(filepath.Join(root, top), func(path string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if entry.IsDir() {
				if entry.Name() == "testdata" || entry.Name() == "node_modules" {
					return filepath.SkipDir
				}
				return nil
			}
			if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return nil
			}
			syntax, err := parser.ParseFile(fset, path, nil, 0)
			if err != nil {
				return err
			}
			dir := filepath.Dir(path)
			pkg := catalogue.packages[dir]
			if pkg == nil {
				pkg = &scannedPackage{consts: map[string]ast.Expr{}, constFile: map[string]string{}}
				catalogue.packages[dir] = pkg
			}
			file := &scannedFile{path: path, syntax: syntax, imports: map[string]string{}}
			for _, spec := range syntax.Imports {
				importPath, _ := strconv.Unquote(spec.Path.Value)
				alias := importPath[strings.LastIndex(importPath, "/")+1:]
				if spec.Name != nil {
					alias = spec.Name.Name
				}
				file.imports[alias] = importPath
			}
			pkg.files = append(pkg.files, file)
			for _, decl := range syntax.Decls {
				gen, ok := decl.(*ast.GenDecl)
				if !ok || gen.Tok != token.CONST {
					continue
				}
				for _, spec := range gen.Specs {
					value := spec.(*ast.ValueSpec)
					for index, name := range value.Names {
						if index < len(value.Values) {
							pkg.consts[name.Name] = value.Values[index]
							pkg.constFile[name.Name] = path
						}
					}
				}
			}
			return nil
		})
		if err != nil {
			t.Fatalf("扫 %s：%v", top, err)
		}
	}
	return catalogue
}

// resolve 把一个表达式解成字符串常量的值。file 给出别包引用的导入名。
func (catalogue *eventCatalogue) resolve(dir string, file *scannedFile, expr ast.Expr, depth int) (string, bool) {
	if depth > 8 {
		return "", false
	}
	switch node := expr.(type) {
	case *ast.BasicLit:
		if node.Kind != token.STRING {
			return "", false
		}
		value, err := strconv.Unquote(node.Value)
		return value, err == nil
	case *ast.ParenExpr:
		return catalogue.resolve(dir, file, node.X, depth+1)
	case *ast.CallExpr:
		if len(node.Args) != 1 {
			return "", false
		}
		return catalogue.resolve(dir, file, node.Args[0], depth+1)
	case *ast.Ident:
		pkg := catalogue.packages[dir]
		value, ok := pkg.consts[node.Name]
		if !ok {
			return "", false
		}
		return catalogue.resolve(dir, catalogue.fileOf(dir, pkg.constFile[node.Name], file), value, depth+1)
	case *ast.SelectorExpr:
		alias, ok := node.X.(*ast.Ident)
		if !ok || file == nil {
			return "", false
		}
		importPath, ok := file.imports[alias.Name]
		if !ok || !strings.HasPrefix(importPath, moduleImportPath+"/") {
			return "", false
		}
		other := filepath.Join(catalogue.root, filepath.FromSlash(strings.TrimPrefix(importPath, moduleImportPath+"/")))
		pkg := catalogue.packages[other]
		if pkg == nil {
			return "", false
		}
		value, ok := pkg.consts[node.Sel.Name]
		if !ok {
			return "", false
		}
		return catalogue.resolve(other, catalogue.fileOf(other, pkg.constFile[node.Sel.Name], nil), value, depth+1)
	}
	return "", false
}

func (catalogue *eventCatalogue) fileOf(dir, path string, fallback *scannedFile) *scannedFile {
	for _, file := range catalogue.packages[dir].files {
		if file.path == path {
			return file
		}
	}
	return fallback
}

// emitted 交回每一类发出的事件类型与构造它的文件（相对仓根）。解不出的文件作为第二个返回值交回。
func (catalogue *eventCatalogue) emitted() (map[eventing.EventType][]string, []string) {
	found := map[eventing.EventType][]string{}
	var unresolved []string
	for dir, pkg := range catalogue.packages {
		for _, file := range pkg.files {
			relative, _ := filepath.Rel(catalogue.root, file.path)
			relative = filepath.ToSlash(relative)
			ast.Inspect(file.syntax, func(node ast.Node) bool {
				literal, ok := node.(*ast.CompositeLit)
				if !ok || literal.Type == nil || types.ExprString(literal.Type) != "eventing.Envelope" {
					return true
				}
				for _, element := range literal.Elts {
					field, ok := element.(*ast.KeyValueExpr)
					if !ok {
						continue
					}
					if key, ok := field.Key.(*ast.Ident); !ok || key.Name != "Type" {
						continue
					}
					if value, ok := catalogue.resolve(dir, file, field.Value, 0); ok {
						found[eventing.EventType(value)] = appendOnce(found[eventing.EventType(value)], relative)
						continue
					}
					shapes := catalogue.eventTypeConstsIn(dir, file)
					if len(shapes) == 0 {
						unresolved = append(unresolved, relative)
						continue
					}
					for _, value := range shapes {
						found[eventing.EventType(value)] = appendOnce(found[eventing.EventType(value)], relative)
					}
				}
				return true
			})
		}
	}
	sort.Strings(unresolved)
	return found, unresolved
}

func (catalogue *eventCatalogue) eventTypeConstsIn(dir string, file *scannedFile) []string {
	pkg := catalogue.packages[dir]
	var values []string
	for name, path := range pkg.constFile {
		if path != file.path {
			continue
		}
		if value, ok := catalogue.resolve(dir, file, pkg.consts[name], 0); ok && eventTypeShape.MatchString(value) {
			values = append(values, value)
		}
	}
	sort.Strings(values)
	return values
}

func appendOnce(list []string, item string) []string {
	for _, existing := range list {
		if existing == item {
			return list
		}
	}
	return append(list, item)
}
