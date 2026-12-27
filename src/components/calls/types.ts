export type CallOutcome =
  | "NO_ANSWER"
  | "CALL_BACK"
  | "INTERESTED"
  | "MEETING_BOOKED"
  | "NOT_INTERESTED"
  | "WRONG_NUMBER";

export type CallClientSummary = {
  id: string;
  clientCode: string;
  brandName: string;
  stage: string;
  version: number;
  doNotContact: boolean;
};

export type CallNote = {
  id: string;
  clientId: string;
  client: CallClientSummary;
  contactId: string;
  contact: { id: string; name: string; title: string | null };
  author: { id: string; name: string };
  calledAt: string;
  outcome: CallOutcome;
  businessInfo: string | null;
  discussion: string | null;
  needs: string | null;
  budgetTimeline: string | null;
  objections: string | null;
  nextAction: string | null;
  nextActionAt: string | null;
  needsTeamInput: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  isRead: boolean;
  readAt: string | null;
  commentCount: number;
};

export type CallNoteList = {
  items: CallNote[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  unreadCount: number;
};

export type CallComment = {
  id: string;
  callLogId: string;
  author: { id: string; name: string };
  body: string;
  renderedText: string;
  mentions: Array<{ userId: string; name: string }>;
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type CallCommentList = {
  items: CallComment[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};

export type CallMembers = {
  members: Array<{ id: string; name: string }>;
  viewer: { id: string; name: string; timezone: string };
};

export type CallSettingsResponse = {
  workspace: {
    introCallScript: string;
    discoveryChecklist: string[];
    version: number;
    updatedAt: string | null;
    updatedBy: { id: string; name: string } | null;
  };
};

export type CallContext = {
  client: {
    id: string;
    clientCode: string;
    brandName: string;
    stage: string;
    version: number;
    doNotContact: boolean;
    doNotContactReason: string | null;
    nextAction: string | null;
    nextActionAt: string | null;
    lastContactedAt: string | null;
    primaryContactId: string | null;
    updatedAt: string;
  };
  contacts: Array<{
    id: string;
    name: string;
    title: string | null;
    phone: string | null;
    email: string | null;
    isPrimary: boolean;
  }>;
  canInitiateCall: boolean;
  outreachBlockedReason: string | null;
  nextActionRequired: boolean;
  latestCalledAt: string | null;
  serverNow: string;
};

export type CallDraft = {
  clientId: string;
  payload: Record<string, unknown>;
  updatedAt: string;
};

export type CallDraftResponse = {
  draft: CallDraft | null;
};

export type PublishCallResult = {
  note: CallNote;
  client: {
    id: string;
    clientCode: string;
    brandName: string;
    stage: string;
    version: number;
    nextAction: string | null;
    nextActionAt: string | null;
    lastContactedAt: string | null;
    doNotContact: boolean;
  };
  status: {
    lateCall: boolean;
    nextActionDecision: "applied" | "preserved" | "override_confirmed" | "not_provided";
    clientFieldsUpdated: string[];
    latestCalledAt: string;
  };
  followUp: {
    kind: "client_next_action";
    clientId: string;
    nextAction: string | null;
    nextActionAt: string | null;
    duplicatesTaskOrEvent: false;
  } | null;
  meetingFormPrefill: {
    kind: "meeting_form_prefill";
    outcome: "MEETING_BOOKED";
    clientId: string;
    clientName: string;
    contactId: string;
    contactName: string;
    callLogId: string;
    calledAt: string;
    startsAt: null;
    endsAt: null;
    requiresExplicitTime: true;
  } | null;
};

export type ClientSearchItem = {
  id: string;
  clientCode: string;
  brandName: string;
  stage: string;
  doNotContact: boolean;
};

export type ClientSearchResponse = {
  items: ClientSearchItem[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};
