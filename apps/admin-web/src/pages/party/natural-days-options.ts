import { supportedTimeZones, timeZoneOptionsOf } from '../document-numbering/rows';
import { currentDisplayTimeZone, zoneLabel, zoneOffsetMinutes } from '../moment';
import { naturalDaysCalendar } from './claim-deadline-terms';
import type { PickerOption } from './PublicationFormFields';

// 时区候选全表有几百项，每行每次渲染重算太费，按操作者显示时区算一次留着。操作者自己的时区排最前：多半就是它，但不预选。
let calendarOptionsFor: { zone: string; options: PickerOption[] } | null = null;

export function calendarOptions(): PickerOption[] {
  const present = currentDisplayTimeZone();
  if (calendarOptionsFor?.zone === present) return calendarOptionsFor.options;
  const now = new Date();
  const zones = timeZoneOptionsOf(
    supportedTimeZones(present),
    (zone) => zoneLabel(zone, now),
    (zone) => zoneOffsetMinutes(now, zone),
  );
  const options = [...zones.filter(({ zone }) => zone === present), ...zones.filter(({ zone }) => zone !== present)].map(({ zone, label }) => ({
    value: naturalDaysCalendar(zone),
    label,
  }));
  calendarOptionsFor = { zone: present, options };
  return options;
}
