// Package mastercode 管理长期不重置的主数据编码。它与单据共用平台序列、模板和事务，
// 但领出的编码会先用于关联登记或待审批版本，因此登记失败也不能把号码退给别人。
package mastercode

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-platform-go/numbering"
)

const maxSerial int64 = 999999999999

var (
	kindPattern    = regexp.MustCompile(`^[A-Z_]{1,64}$`)
	prefixPattern  = regexp.MustCompile(`^[A-Z][A-Z0-9]{0,11}$`)
	requestPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{8,80}$`)
	ErrInvalid     = errors.New("invalid master code request")
)

type Book struct {
	db        *bentopg.DB
	sequences numbering.SequenceAllocator
}

func New(db *bentopg.DB, sequences numbering.SequenceAllocator) (*Book, error) {
	if db == nil || sequences == nil {
		return nil, ErrInvalid
	}
	return &Book{db: db, sequences: sequences}, nil
}

type Format struct {
	Prefix      string `json:"prefix"`
	Width       int    `json:"width"`
	Start       int64  `json:"start"`
	AllowManual bool   `json:"allowManual"`
}
type Change struct {
	Format
	Kind     string `json:"kind"`
	Revision int    `json:"revision"`
	Reason   string `json:"reason"`
}
type Request struct {
	Kind      string `json:"kind"`
	Revision  int    `json:"revision"`
	RequestID string `json:"requestId"`
}
type Version struct {
	Format
	Revision int       `json:"revision"`
	By       string    `json:"by"`
	At       time.Time `json:"at"`
	Reason   string    `json:"reason"`
}
type Rule struct {
	Format
	Kind     string    `json:"kind"`
	Space    string    `json:"space"`
	Revision int       `json:"revision"`
	Count    int64     `json:"count"`
	Pending  int64     `json:"pending"`
	Last     string    `json:"last"`
	Next     string    `json:"next"`
	High     int64     `json:"high"`
	History  []Version `json:"history"`
}
type Result struct {
	Outcome      string `json:"outcome"`
	Code         string `json:"code,omitempty"`
	ConflictKind string `json:"conflictKind,omitempty"`
	High         int64  `json:"high,omitempty"`
}

// 按前缀取历史最高流水。改位数、换前缀再换回或手工导入均不回填空洞。
// 同号的公司与配套往来单位要互相避让。
const highSQL = `SELECT coalesce(max(serial_value),0) FROM document_numbering.master_code
 WHERE tenant_id=$1 AND split_part(code,'-',1)=$2 AND serial_value IS NOT NULL`

const rulesSQL = `
WITH current_rules AS (
 SELECT DISTINCT ON (kind) * FROM document_numbering.master_rule WHERE tenant_id=$1 ORDER BY kind,revision DESC
)
SELECT k.kind,k.space,coalesce(r.revision,0),coalesce(r.prefix,k.prefix), coalesce(r.width,k.width),
 coalesce(r.start_sequence,1),coalesce(policy.allow_manual,true),
 (SELECT coalesce(max(serial_value),0) FROM document_numbering.master_code WHERE tenant_id=$1
  AND split_part(code,'-',1)=coalesce(r.prefix,k.prefix) AND serial_value IS NOT NULL),
 (SELECT count(*) FROM document_numbering.master_code WHERE $3 AND tenant_id=$1 AND kind=k.kind AND registered_at IS NOT NULL),
 (SELECT count(*) FROM document_numbering.master_code WHERE $3 AND tenant_id=$1 AND kind=k.kind AND registered_at IS NULL),
 coalesce((SELECT code FROM document_numbering.master_code WHERE $3 AND tenant_id=$1 AND kind=k.kind AND issued_at IS NOT NULL ORDER BY issued_at DESC LIMIT 1),''),
 coalesce((SELECT jsonb_agg(jsonb_build_object('revision',v.revision,'prefix',v.prefix,'width',v.width,
    'start',v.start_sequence,'allowManual',v.allow_manual,'by',v.registered_by,'at',v.registered_at,'reason',v.reason) ORDER BY v.revision DESC)
    FROM document_numbering.master_rule v WHERE v.tenant_id=$1 AND v.kind=k.kind AND $3), '[]'::jsonb)
FROM document_numbering.master_kind k
 LEFT JOIN current_rules r ON r.kind=k.kind
 LEFT JOIN current_rules policy ON policy.kind=k.space
WHERE ($2='' OR k.kind=$2) ORDER BY k.kind`

func (book *Book) Read(ctx context.Context, tenant string) ([]Rule, error) {
	if tenant == "" {
		return nil, ErrInvalid
	}
	q, err := book.db.ReadExecutor(ctx)
	if err != nil {
		return nil, err
	}
	return rules(ctx, q, tenant, "", true)
}
func rules(ctx context.Context, q bentopg.Querier, tenant, kind string, history bool) ([]Rule, error) {
	rows, err := q.Query(ctx, rulesSQL, tenant, kind, history)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []Rule
	for rows.Next() {
		var r Rule
		if err := rows.Scan(&r.Kind, &r.Space, &r.Revision, &r.Prefix, &r.Width, &r.Start, &r.AllowManual, &r.High, &r.Count, &r.Pending, &r.Last, &r.History); err != nil {
			return nil, err
		}
		if r.High < maxSerial {
			r.Next, err = r.render(max(r.Start, r.High+1))
			if err != nil {
				return nil, err
			}
		}
		result = append(result, r)
	}
	return result, rows.Err()
}
func current(ctx context.Context, q bentopg.Querier, tenant, kind string) (Rule, error) {
	values, err := rules(ctx, q, tenant, kind, false)
	if err != nil {
		return Rule{}, err
	}
	if len(values) != 1 {
		return Rule{}, ErrInvalid
	}
	return values[0], nil
}

func (f Format) render(n int64) (string, error) {
	template, err := numbering.Parse(fmt.Sprintf("%s-{seq:%d}", f.Prefix, f.Width))
	if err != nil {
		return "", err
	}
	return template.Render(numbering.RenderInput{Seq: n, At: time.Now().UTC()})
}

// Service 为独立的取号或规则变更开事务。Book 也可在已有业务事务中使用。
type Service struct{ *Book }

func (b *Book) Service() *Service { return &Service{Book: b} }

func (s *Service) run(ctx context.Context, f func(context.Context) (Result, error)) (Result, error) {
	var result Result
	err := s.db.Transactor().WithinTransaction(ctx, func(tx context.Context) error {
		var err error
		result, err = f(tx)
		return err
	})
	if err != nil {
		return Result{}, err
	}
	return result, nil
}
func (s *Service) Register(ctx context.Context, tenant, actor string, c Change) (Result, error) {
	return s.run(ctx, func(tx context.Context) (Result, error) { return s.Book.Register(tx, tenant, actor, c) })
}
func (s *Service) Assign(ctx context.Context, tenant, actor string, c Request) (Result, error) {
	return s.run(ctx, func(tx context.Context) (Result, error) { return s.Book.Assign(tx, tenant, actor, c) })
}

func (book *Book) write(ctx context.Context, tenant string, perform func(context.Context, bentopg.Executor) (Result, error)) (Result, error) {
	q, err := book.db.RequireExecutor(ctx)
	if err != nil {
		return Result{}, err
	}
	if _, err = q.Exec(ctx, "SELECT document_numbering.lock_master_codes($1)", tenant); err != nil {
		return Result{}, err
	}
	return perform(ctx, q)
}

// 预览与提交共用判据。新规则立即生效，保存时在锁内重新检查版本、前缀归属和已用流水。
func check(ctx context.Context, q bentopg.Querier, tenant string, c Change) (Result, error) {
	if tenant == "" || !kindPattern.MatchString(c.Kind) || c.Revision < 0 || !prefixPattern.MatchString(c.Prefix) || c.Width < 1 || c.Width > 12 || c.Start < 1 || c.Start > maxSerial {
		return Result{}, ErrInvalid
	}
	r, err := current(ctx, q, tenant, c.Kind)
	if err != nil {
		return Result{}, err
	}
	if r.Revision != c.Revision || (r.Space != r.Kind && r.AllowManual != c.AllowManual) {
		return Result{Outcome: "STALE_RULE"}, nil
	}
	// 保留其他类型的历史前缀，避免改回原来的格式时撞号。
	var conflict string
	err = q.QueryRow(ctx, `SELECT kind FROM document_numbering.master_kind WHERE prefix=$2 AND kind<>$3
 UNION SELECT kind FROM document_numbering.master_rule WHERE tenant_id=$1 AND prefix=$2 AND kind<>$3 LIMIT 1`, tenant, c.Prefix, c.Kind).Scan(&conflict)
	if err == nil {
		return Result{Outcome: "PREFIX_CONFLICT", ConflictKind: conflict}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return Result{}, err
	}
	high := r.High
	if c.Prefix != r.Prefix {
		if err = q.QueryRow(ctx, highSQL, tenant, c.Prefix).Scan(&high); err != nil {
			return Result{}, err
		}
	}
	if high >= maxSerial {
		return Result{Outcome: "EXHAUSTED"}, nil
	}
	code, err := c.render(max(c.Start, high+1))
	if err != nil {
		return Result{}, err
	}
	result := Result{Outcome: "PREVIEW", High: high, Code: code}
	if r.Format == c.Format {
		result.Outcome = "UNCHANGED"
	}
	return result, nil
}

func (book *Book) Preview(ctx context.Context, tenant string, c Change) (Result, error) {
	q, err := book.db.ReadExecutor(ctx)
	if err != nil {
		return Result{}, err
	}
	return check(ctx, q, tenant, c)
}
func (book *Book) Register(ctx context.Context, tenant, actor string, c Change) (Result, error) {
	c.Reason = strings.TrimSpace(c.Reason)
	if actor == "" || c.Reason == "" || utf8.RuneCountInString(c.Reason) > 200 || strings.ContainsRune(c.Reason, 0) {
		return Result{}, ErrInvalid
	}
	return book.write(ctx, tenant, func(tx context.Context, q bentopg.Executor) (Result, error) {
		result, err := check(tx, q, tenant, c)
		if err != nil || result.Outcome != "PREVIEW" {
			return result, err
		}
		_, err = q.Exec(tx, `INSERT INTO document_numbering.master_rule
   (tenant_id,kind,revision,prefix,width,start_sequence,allow_manual,reason,registered_by)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, tenant, c.Kind, c.Revision+1, c.Prefix, c.Width, c.Start, c.AllowManual, c.Reason, actor)
		result.Outcome = "REGISTERED"
		return result, err
	})
}

func (book *Book) Assign(ctx context.Context, tenant, actor string, req Request) (Result, error) {
	if tenant == "" || actor == "" || !kindPattern.MatchString(req.Kind) || req.Revision < 0 || !requestPattern.MatchString(req.RequestID) {
		return Result{}, ErrInvalid
	}
	return book.write(ctx, tenant, func(tx context.Context, q bentopg.Executor) (Result, error) {
		var code, kind, by string
		err := q.QueryRow(tx, `SELECT code,kind,issued_by FROM document_numbering.master_code
   WHERE tenant_id=$1 AND request_id=$2`, tenant, req.RequestID).Scan(&code, &kind, &by)
		if err == nil {
			if by != actor || kind != req.Kind {
				return Result{Outcome: "REQUEST_CONFLICT"}, nil
			}
			return Result{Outcome: "ASSIGNED", Code: code}, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return Result{}, err
		}
		r, err := current(tx, q, tenant, req.Kind)
		if err != nil {
			return Result{}, err
		}
		if r.Revision != req.Revision {
			return Result{Outcome: "STALE_RULE"}, nil
		}
		if r.High >= maxSerial {
			return Result{Outcome: "EXHAUSTED"}, nil
		}
		// 平台序列与单据号隔离。旧系统已登记过的流水和人工指定的较大号码也是下界。
		seq, err := book.sequences.Next(tx, numbering.SequenceKey{Scope: tenant, DocType: "MASTER_" + r.Kind + "_" + r.Prefix})
		if err != nil {
			return Result{}, err
		}
		code, err = r.render(max(seq, r.Start, r.High+1))
		if err != nil {
			return Result{}, err
		}
		_, err = q.Exec(tx, `INSERT INTO document_numbering.master_code
   (tenant_id,space,code,kind,request_id,issued_by,issued_at)
   VALUES($1,$2,$3,$4,$5,$6,clock_timestamp())`, tenant, r.Space, code, req.Kind, req.RequestID, actor)
		return Result{Outcome: "ASSIGNED", Code: code}, err
	})
}
