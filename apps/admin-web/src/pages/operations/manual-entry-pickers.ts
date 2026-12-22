import type { GuidedFormValues } from '../../components/guided-form/guided-forms';
import { entryLinkPrefill, type EntryLink } from '../../templates/entry-link';
import { formatInstant } from '../moment';
import { parcelNoOf } from '../shipment-request/ref-no';
import type { RegistrationTarget } from '../../components/registration';
import type { DeliveredAttemptRecord, EffectiveDeliveryRecord, OpenDeliveryTaskRecord } from './records-api';

// 手工登记签上的两个挑选框：登派送结果时从开着的末端派送任务里挑一项，登有效交付时从有妥投的派送尝试里挑一件货。
// 挑中的那一行只带标识、地点、窗口与货，结果、原因、签收人这些要照单据看的格一律不带。

/** 挑中一项开着的派送任务，派送结果那一口带上的格：任务、地点、计划窗口，逐件结果每件货一行、结果留给人选。 */
export function deliveryAttemptPrefillOf(task: OpenDeliveryTaskRecord): GuidedFormValues {
  return {
    task: task.task,
    place: task.place,
    plannedFrom: task.windowFrom,
    plannedTo: task.windowTo,
    objects: task.objects.map((object) => ({ object, outcome: '', basis: '', occurredAt: '' })),
  };
}

export interface DeliveredChoice {
  attempt: DeliveredAttemptRecord;
  object: string;
}

/** 有效交付只登妥投了的货：一次尝试里每件妥投的货各是一个选项，没妥投的那几件不给挑。 */
export function deliveredChoicesOf(attempts: readonly DeliveredAttemptRecord[]): DeliveredChoice[] {
  return attempts.flatMap((attempt) =>
    attempt.results.filter((result) => result.outcome === 'DELIVERED').map((result) => ({ attempt, object: result.object })),
  );
}

export function deliveryPrefillOf(choice: DeliveredChoice): GuidedFormValues {
  return { attempt: choice.attempt.attempt, object: choice.object };
}

/** 能撤销的只有还算数的签收：已撤销的不再给挑。 */
export function revocableDeliveriesOf(deliveries: readonly EffectiveDeliveryRecord[]): EffectiveDeliveryRecord[] {
  return deliveries.filter((delivery) => delivery.revocation === undefined);
}

/** 版本一起带：选中之后签收单又更正过，服务端据它答「先重新核对」。 */
export function deliveryRevocationPrefillOf(delivery: EffectiveDeliveryRecord): GuidedFormValues {
  return { object: delivery.object, attempt: delivery.attempt, version: delivery.version };
}

export function revocableDeliveryLabel(delivery: EffectiveDeliveryRecord): string {
  return `${parcelNoOf(delivery.object)} · ${formatInstant(delivery.occurredAt)} 签收 · 签收人 ${delivery.recipient} · 凭证 ${delivery.proof}`;
}

/** 签收记录上「撤销了没有」那一格：没撤销空着。 */
export function deliveryRevocationLine(delivery: Pick<EffectiveDeliveryRecord, 'revocation'>): string {
  const revocation = delivery.revocation;
  return revocation ? `已撤销 · ${formatInstant(revocation.revokedAt)} · ${revocation.reason}（原件 ${revocation.originalDocument}）` : '';
}

function goodsWords(objects: readonly string[]): string {
  if (objects.length === 0) return '没有货';
  const shown = objects.slice(0, 3).map(parcelNoOf).join('、');
  return objects.length > 3 ? `${shown} 等 ${objects.length} 件` : shown;
}

export function openDeliveryTaskOptionLabel(task: OpenDeliveryTaskRecord): string {
  const window = task.windowFrom && task.windowTo ? ` · 窗口 ${formatInstant(task.windowFrom)} 至 ${formatInstant(task.windowTo)}` : '';
  return `${task.task} · ${goodsWords(task.objects)}${window}`;
}

export function deliveredChoiceLabel(choice: DeliveredChoice): string {
  return `${parcelNoOf(choice.object)} · 派送尝试 ${choice.attempt.attempt} · 任务 ${choice.attempt.task} · 到场 ${formatInstant(choice.attempt.arrivedAt)}`;
}

/**
 * 别的页送来的表单链接落到手工登记签的哪一口、带哪几格：链接指名的口不在这一签就当没有链接，各格按那一口的字段落成预填。
 */
export function manualFactSeedOf(
  targets: readonly RegistrationTarget[],
  link: EntryLink | null,
): { targetId: string; values: GuidedFormValues } | null {
  if (link === null) return null;
  const target = targets.find((candidate) => candidate.id === link.targetId);
  if (!target?.form) return null;
  return { targetId: target.id, values: entryLinkPrefill(target.form.fields, link.values) };
}
