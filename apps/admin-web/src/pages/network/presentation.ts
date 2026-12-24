// 网络目录的界面词。族键与登记口 kind 同词（代码引用用），界面上说一线的叫法：节点叫网点，网络连接叫运输连接，
// 网络可用性调整叫停运与恢复（network-routing CONTEXT 的原词在代码与注释里）。

import type { NetworkCatalogFamily } from './api';

export const familyLabels: Record<NetworkCatalogFamily, string> = {
  node: '网点',
  connection: '运输',
  line: '线路',
  'service-area': '服务区域',
  'service-calendar': '作业时间',
  'availability-adjustment': '停运与恢复',
  'route-strategy': '选线规则',
};

// 检索框的提示:各族的 q 落在哪几格(ADR-0144 决定四:只在该册点名的文本列上做包含匹配),照 networkrouting postgres 读面
// 各族 catalogFamily 的 keyword 列写。只写那边点了名的格,不写「代码等」这种兜底——检索已下推,提示里多说一格,人就会去搜一格搜不到的。
export const keywordPlaceholders: Record<NetworkCatalogFamily, string> = {
  node: '搜网点编码或名称',
  connection: '搜连接编码或两端网点编码',
  line: '搜线路编码',
  'service-area': '搜服务区域编码',
  'service-calendar': '搜网点或连接编码',
  'availability-adjustment': '搜调整编码、对象编码或来源',
  'route-strategy': '搜策略编码',
};

/** 网络与网点页「列表」里的七本册。 */
export const networkCatalogFamilies: NetworkCatalogFamily[] = [
  'node',
  'connection',
  'line',
  'service-area',
  'service-calendar',
  'availability-adjustment',
  'route-strategy',
];

// ——以下为登记签的页面口径(ADR-0085)。标题说这个任务做什么,不叫「登记 ×× 版本」。

export const registrationTitles: Record<NetworkCatalogFamily, string> = {
  node: '新增或更新网点',
  connection: '新增或更新运输',
  line: '新增或更新线路',
  'service-area': '新增或更新服务区域',
  'service-calendar': '新增或更新作业时间',
  'availability-adjustment': '登记停运或恢复',
  'route-strategy': '新增或更新选线规则',
};

// 逐格表单的那一句：说这一族登什么、要改已有的怎么办。改法各族同一句，由一处拼出。
function formHint(fields: string): string {
  return (
    fields +
    '要改一条已有的，返回去点开它就能改，也可以用同一个编码再登一次、填新的生效时间；版本号由系统接着往下排，旧版到那时自动截止，已登的版本不会被覆盖。'
  );
}

export const registrationFormHints: Record<NetworkCatalogFamily, string> = {
  node: formHint('登一个网点：编码、版本号、所在时区和从何时起生效。'),
  connection: formHint('登一条两个网点之间的运输：出发与到达网点不能相同，编码里不要带「+」。'),
  line: formHint('登一条线路：按先后排好经过的运输，或只填一个唯一网点；各段可挂成本依据。'),
  'service-area': formHint('登一个服务区域：覆盖的国家或地区、邮编前缀，以及由哪些网点揽收、派送。'),
  'service-calendar': formHint('给网点登截单时刻、处理时长与派送，给运输登运输时长；时刻按它所在时区的当地时间填。线路不登日历，它的时刻由经过的网点与连接决定。'),
  'availability-adjustment': formHint('登一次停运、关闭、恢复或范围调整：适用对象、消息来源与开始时间。'),
  'route-strategy':
    formHint('登一条选线规则：适用服务、排序方式，以及可选的冻结与自动改道。'),
};

// 填写提示:只说填什么、怎么改。形状与受控登记命令 parcel-network-register -kind <族> 吃的同一份,
// 只差 tenant_id 一格:在线口的租户从登录的操作者来,快照带了那一格会被拒(ADR-0003 隔离),这一句得说在明处。
// 各族只差那个族词,所以由一处拼出:抄七遍会让同一句在其中一遍被改动时悄悄分叉。
function snapshotHint(family: NetworkCatalogFamily, fields: string): string {
  return (
    `请粘贴一份 JSON，${fields}` +
    '要改一条已有的，就用同一个编码登一个更大的版本号、填新的生效时间，旧版到那时自动截止；已登的版本不会被覆盖。' +
    `（格式与命令行 parcel-network-register -kind ${family} 用的同一份，但不带 tenant_id 一格：租户从登录的操作者来，带了会被拒。）`
  );
}

export const registrationSnapshotHints: Record<NetworkCatalogFamily, string> = {
  node: snapshotHint('node', '写明网点编码、版本号、所在时区（如 Asia/Shanghai）和从何时起生效。'),
  connection: snapshotHint('connection', '写明连接编码、版本号、出发网点与到达网点（两端不能相同）、时区和从何时起生效；编码里不要带「+」。'),
  line: snapshotHint('line', '写明线路编码、版本号、按顺序排列的运输、适用服务、时区和从何时起生效。'),
  'service-area': snapshotHint('service-area', '写明区域编码、版本号和从何时起生效；可以带覆盖的国家（两位代码）、邮编前缀，以及揽收、派送网点。'),
  'service-calendar': snapshotHint(
    'service-calendar',
    '写明适用对象（NODE 网点 / CONNECTION 运输）与它的编码、版本号和从何时起生效。网点登 processing_minutes 处理时长（必填），可登 cutoff_local_minute 截单时刻；派送网点再登 delivery_minutes 派送时长与 delivery_departure_local_minute 派送出车时刻（当日分钟，如 540 即 09:00）。运输只登 buffer_minutes 运输时长（必填）。',
  ),
  'availability-adjustment': snapshotHint(
    'availability-adjustment',
    '写明调整编码、版本号、适用对象（NODE 网点 / CONNECTION 运输 / LINE 线路）与编码、调整种类（SUSPENSION 临时停运 / CLOSURE 关闭 / RESUMPTION 恢复 / SCOPE_ADJUSTMENT 范围调整）、消息来源和开始时间；已知何时解除可一并填上。',
  ),
  'route-strategy': snapshotHint('route-strategy', '写明策略编码、版本号、适用服务、排序方式（COST_SINGLE_DIMENSION 成本最低优先，可不填）和从何时起生效。'),
};

export const problemCodeNotes: Record<string, string> = {
  METHOD_NOT_ALLOWED: '这个入口不接受这种提交方式，请刷新页面后重试；仍然不行请联系系统管理员。',
  MALFORMED_REQUEST: '这次查询或提交的内容系统读不懂；请刷新页面后重试，仍然不行请联系系统管理员。',
  INTAKE_FAILED: '登录信息没能核对通过，这次什么都没有保存；请稍后重试。',
  NO_ANSWER_FORMED: '系统暂时没能处理，结果还不确定；请稍后刷新查看，必要时重新提交同一份。',
};

export function problemNote(code: string): string {
  return problemCodeNotes[code] ?? `这次没有成功（错误码 ${code}）；请记下错误码联系系统管理员。`;
}

export function labelOf(table: Record<string, string>, code: string): string {
  return table[code] ?? code;
}
