import { useAnswer } from '../../query/answers';
import { readMasterRules } from './master-api';

// 编码预览会随其他人的取号改变。首次打开必须核对最新流水，已挂载的预览共用后续更新。
export function useMasterRules(enabled: boolean) {
  return useAnswer(['master-codes', 'rules'], readMasterRules, { enabled, fresh: true });
}
