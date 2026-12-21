package docnumber

import "context"

type registrantKey struct{}

// WithRegistrant 携带已经认证的操作者引用，仅用于核对首次登记和取号是否为同一人。
// 没有登记人列的旧登记册也需要这项核对。租户、权限和业务载荷仍由各自的登记口处理。
func WithRegistrant(ctx context.Context, subject string) context.Context {
	return context.WithValue(ctx, registrantKey{}, subject)
}

func Registrant(ctx context.Context) string {
	subject, _ := ctx.Value(registrantKey{}).(string)
	return subject
}
