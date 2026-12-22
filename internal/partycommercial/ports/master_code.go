package ports

// MasterCodeRefusedError 是编号册不收一个新编号：这一类只许系统取号，或这个号已由别人取走、还没用上。判定在写入时的触发器里
// （document_numbering 的 record_master_code），那个事务随之作废，要等它回滚以后才能答`未受理`。Error() 是给登记方看的那一句。
type MasterCodeRefusedError struct{ reason string }

func (err *MasterCodeRefusedError) Error() string { return err.reason }

var (
	ErrMasterCodeMustBeAssigned = &MasterCodeRefusedError{reason: "这一类编号由系统自动取，不能自己填"}
	ErrMasterCodeReserved       = &MasterCodeRefusedError{reason: "这个编号已经由别的同事取走，换一个"}
)
