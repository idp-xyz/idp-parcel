// 列表和详情共用业务域前缀。只读预览与试算不影响已登记数据。
const resources = {
  party: ['commercial'],
  pricing: ['pricing'],
  'document-numbering': ['document-numbering'],
  'master-codes': ['master-codes'],
  'reference-data': ['reference-data'],
  'operator-access': ['operator', 'operators'],
  'work-devices': ['work-device'],
  warehouse: ['warehouse'],
  customs: ['customs'],
  operations: ['node', 'transport'],
  visibility: ['claim', 'claims', 'customer', 'eta', 'evidence', 'exception', 'recovery', 'tracking', 'visibility'],
  governance: ['admission', 'governance'],
  network: ['network', 'route'],
  'channel-selection': ['channel-selection'],
  'shipment-request': ['acceptance', 'authorized', 'cancellation', 'control', 'label', 'post-intake', 'shipment', 'stalled', 'unlabelled'],
  collection: ['collection'],
  settlement: ['settlement'],
  'event-deliveries': ['event'],
} as const;
export type QueryDomain = keyof typeof resources;

export function affectedDomains(path: string): QueryDomain[] {
  const resource = path.split('?')[0].slice(1);
  if (/(?:^|[-/])previews$/.test(resource) || resource === 'pricing-estimates') return [];
  const domains = (Object.keys(resources) as QueryDomain[]).filter(domain =>
    resources[domain].some(prefix => resource === prefix || resource.startsWith(prefix + '-') || resource.startsWith(prefix + '/')));
  // 建档、导入与发布也可能推进主数据流水。取号本身不重读目录。
  if (domains.some(domain => ['party', 'network', 'warehouse'].includes(domain))) domains.push('master-codes');
  if (domains.includes('party')) domains.push('reference-data');
  if (domains.includes('shipment-request')) domains.push('document-numbering', 'visibility');
  // 出面单会替货比一次渠道，另记一条择优决定。
  if (resource.startsWith('label-transactions/')) domains.push('channel-selection');
  return domains;
}
