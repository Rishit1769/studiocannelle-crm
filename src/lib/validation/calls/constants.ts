export const CALL_OUTCOMES = [
  "NO_ANSWER",
  "CALL_BACK",
  "INTERESTED",
  "MEETING_BOOKED",
  "NOT_INTERESTED",
  "WRONG_NUMBER",
] as const;
export type CallOutcomeValue = (typeof CALL_OUTCOMES)[number];

/** Outcomes counted as a connected conversation for reporting definitions. */
export const CONNECTED_CALL_OUTCOMES = [
  "CALL_BACK",
  "INTERESTED",
  "MEETING_BOOKED",
  "NOT_INTERESTED",
] as const;

export const DEFAULT_CALL_NOTES_PAGE_SIZE = 20;
export const MAX_CALL_NOTES_PAGE_SIZE = 100;
export const DEFAULT_COMMENTS_PAGE_SIZE = 50;
export const MAX_COMMENTS_PAGE_SIZE = 100;

export const CALL_TEXT_MAX_LENGTH = 4000;
export const CALL_NEXT_ACTION_MAX_LENGTH = 2000;
export const COMMENT_BODY_MAX_LENGTH = 4000;
export const MAX_COMMENT_MENTIONS = 20;
