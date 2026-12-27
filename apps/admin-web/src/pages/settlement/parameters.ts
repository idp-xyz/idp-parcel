// 结算参数的读面（GET /settlement-parameters）一次交回各本册登了什么，连同停着的计费。各页都从这一份里取自己要的那几本册。

export interface SettlementParameterRow {
  register: string;
  fields: Record<string, string>;
}

export function rowsOfRegister(rows: readonly SettlementParameterRow[], register: string): SettlementParameterRow[] {
  return rows.filter((row) => row.register === register);
}
