import { z } from 'zod';

/**
 * How each age is known and when the participants first made contact, taken
 * by detect_grooming and by grooming items of batch_analyze (Tuteliq/api#1905).
 *
 * The values and descriptions mirror the API's grooming schema. A value the
 * API does not know is rejected there with a 400, so keep the two in step.
 */
export const AGE_SOURCES = ['verified', 'estimated', 'self_declared', 'unknown'] as const;

const AGE_SOURCE_DESCRIPTION = 'Optional: `verified`, `estimated`, `self_declared` or `unknown`. Only an age of 18 or more that is verified, '
  + 'or sent with no source, is taken as showing that the person is an adult. An estimated, self-declared or unknown age of 18 or more is not: '
  + 'the conversation is analysed as if that age had not been sent. An age under 18 is always used. Send only with the age it describes.';

const FIRST_CONTACT_FORMAT = 'a date and time with a time zone, such as 2026-12-22T10:00:00Z or 2026-12-22T11:00:00+01:00';
const FIRST_CONTACT_EFFECT = 'When it is under 7 days before the latest message time (or the time of the request, when the messages carry none), '
  + 'an alert is not lowered on the grounds that the people seem to know each other already. It never lowers anything; leave it out and nothing changes.';

/**
 * The shape of time the API accepts: seconds and fraction optional, and a time zone required (Z or an offset). A first
 * contact in any other shape is refused here, with the same hint, instead of after a round trip. A message `timestamp`
 * is not checked: the API reads it only beside a first contact, so a request that sends one in another shape works as before.
 */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

const ageSource = (age: string, extra = '') => z.enum(AGE_SOURCES).optional().describe(`How \`${age}\` is known. ${AGE_SOURCE_DESCRIPTION}${extra}`);

/** Per-message fields of a grooming message. */
export const groomingMessageFields = {
  senderAgeSource: ageSource('senderAge'),
  timestamp: z.string().optional().describe(
    `Optional time this message was sent: ${FIRST_CONTACT_FORMAT}. Read only with a first contact, to measure the time from first contact to the latest message; then a time in another format is refused.`,
  ),
};

/** Request-level fields next to `childAge` and `participantAge`. */
export const groomingAgeAndContactFields = {
  childAgeSource: ageSource('childAge'),
  participantAgeSource: ageSource('participantAge', ' An unproven adult `participantAge` is still used to read the age gap.'),
  firstContactAt: z.string().regex(INSTANT, `Must be ${FIRST_CONTACT_FORMAT}`).optional().describe(`Optional. When the participants first made contact: ${FIRST_CONTACT_FORMAT}. ${FIRST_CONTACT_EFFECT} Send this or \`firstContactElapsedSeconds\`, not both.`),
  firstContactElapsedSeconds: z.number().min(0).optional().describe(`Optional, instead of \`firstContactAt\`: the seconds from first contact to the last message in this request. ${FIRST_CONTACT_EFFECT}`),
};
