import { useEffect, useState } from 'react';
import { currentOperatorId } from '../../auth/oidc';
import { useOperatorNames } from '../operator-access/use-operator-names';

/**
 * 正在操作的这个人：「<发行方>#<sub>」与本租户给他登的姓名。姓名用来预填执行人一格（改得掉）；没登姓名就留空让人填，不拿
 * 邮箱或 sub 顶上——册上那一格是声明的执行人，不是账号标识。id 只用来认「这条提议是不是我提的」，能不能做以服务端为准。
 */
export function useActingOperator(): { id: string | null; name: string } {
  const names = useOperatorNames();
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void currentOperatorId().then((found) => {
      if (!cancelled) setId(found);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return { id, name: id === null ? '' : (names.get(id) ?? '') };
}
