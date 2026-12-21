import { OperatorRefusalNote } from '../../components/states';
import type { ApiResult } from '../catalogue-api';
import { problemNote } from './presentation';

/** 报价页上一次写入没有得到业务答案时的那一句。有业务答案的由调用方按结果码配词，这里不画。 */
export function QuotationWriteNote({ answer, what }: { answer: ApiResult<unknown>; what: string }) {
  switch (answer.kind) {
    case 'outcome':
      return null;
    case 'loginRequired':
    case 'notGranted':
      return <OperatorRefusalNote kind={answer.kind} what={what} />;
    case 'unconfigured':
      return <p className="type-body text-idpxyz-danger">没有{what}：访问通道尚未配置，请找管理员。</p>;
    case 'callerProblem':
      return <p className="type-body text-idpxyz-danger">没有{what}：{problemNote(answer.code)}</p>;
    case 'noAnswer':
      return <p className="type-body text-idpxyz-danger">这次没处理完，成没成还不确定。刷新这一页看结果，再决定要不要重来。（问题码 {answer.code}）</p>;
    case 'transport':
      return <p className="type-body text-idpxyz-danger">连不上系统，没有{what}（{answer.message}）；检查网络后重试。</p>;
  }
}
