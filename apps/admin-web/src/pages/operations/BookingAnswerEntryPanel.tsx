import { useMemo, useState } from 'react';
import { Input } from '@idpxyz/ui-primitives';
import { RegistrationPanel } from '../../components/registration';
import {
  answerableBookings,
  bookingAnswerEntryEndpoint,
  bookingAnswerEntryForm,
  bookingAnswerEntryFormHint,
  bookingAnswerEntryHint,
  bookingAnswerEntryOutcomeLabels,
  bookingAnswerEntryProblemNote,
  bookingAnswerEntryTitle,
  bookingOptionLabel,
  submitBookingAnswerEntry,
} from './booking-answer-entry';
import { listTransportFulfillmentRecords, transportFulfillmentConditions, type BookingRequestRecord } from './records-api';
import { usePickerRows } from './use-picker-rows';

function readAnswerableBookings(q: string): Promise<BookingRequestRecord[] | null> {
  return listTransportFulfillmentRecords(transportFulfillmentConditions('booking-request', q === '' ? { pageSize: 50 } : { q, pageSize: 50 })).then(
    (answer) => (answer.kind === 'outcome' ? answerableBookings(answer.body.bookings) : null),
  );
}

/** 订舱格下面的挑选框：人认的是订舱号，录入口认的是订舱标识。读不到时照样能手填。 */
function BookingPicker({ value, onChange }: { value: string; onChange: (booking: string) => void }) {
  const [keyword, setKeyword] = useState('');
  const state = usePickerRows(readAnswerableBookings, keyword);
  const rows = state.kind === 'rows' ? state.rows : [];
  const placeholder =
    state.kind === 'loading'
      ? '读取中…'
      : state.kind === 'unavailable'
        ? '读不到订舱，请手填标识'
        : rows.length === 0
          ? '这一批里没有等答复的订舱，换个词再找'
          : '挑一份等答复的订舱…';
  return (
    <div className="mt-1 flex flex-wrap gap-2">
      <Input className="w-56" value={keyword} placeholder="按订舱号找" aria-label="按订舱号找" onChange={(event) => setKeyword(event.target.value)} />
      <select
        aria-label="等答复的订舱"
        className="min-w-0 flex-[1_1_320px] rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 py-1.5 type-value text-idpxyz-text focus:outline-none focus:border-idpxyz-accent"
        value={rows.some((row) => row.booking === value) ? value : ''}
        onChange={(event) => {
          if (event.target.value !== '') onChange(event.target.value);
        }}
      >
        <option value="">{placeholder}</option>
        {rows.map((row) => (
          <option key={row.booking} value={row.booking}>
            {bookingOptionLabel(row)}
          </option>
        ))}
      </select>
    </div>
  );
}

export function BookingAnswerEntryPanel() {
  const form = useMemo(bookingAnswerEntryForm, []);
  return (
    <RegistrationPanel
      moduleId="transport-fulfillment-review"
      title={bookingAnswerEntryTitle}
      endpoint={`POST ${bookingAnswerEntryEndpoint}`}
      snapshotHint={bookingAnswerEntryFormHint}
      form={form}
      snapshotFallback={bookingAnswerEntryHint}
      fieldCompanion={(path, value, onChange) =>
        path === 'booking' ? <BookingPicker value={typeof value === 'string' ? value : ''} onChange={onChange} /> : null
      }
      submit={submitBookingAnswerEntry}
      outcomeLabels={bookingAnswerEntryOutcomeLabels}
      problemNote={bookingAnswerEntryProblemNote}
    />
  );
}
