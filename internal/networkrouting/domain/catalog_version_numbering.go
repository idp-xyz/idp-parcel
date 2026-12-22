package domain

// NextCatalogVersion 是网络目录各册排下一版号的唯一一处：已占住的最大号加一，还没登过就是 1。不补空号——号是登记的
// 先后，补进中间会让后登的一版排在旧版前面。
func NextCatalogVersion(taken []int32) int32 {
	next := int32(1)
	for _, version := range taken {
		if version >= next {
			next = version + 1
		}
	}
	return next
}
