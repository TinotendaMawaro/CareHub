export type Client = {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  name?: string; // alias for fullName, used in some components
  email: string;
  dateOfBirth: string;
  diagnosis: string;
  allergies: string[];
  carePlan: string;
  notes: string;
  emergencyContact: string;
  location: {
    latitude: number;
    longitude: number;
  };
  address: string;
  phone?: string;
  ndisNumber?: string;
  siteId?: string;
  priceRegion?: 'national' | 'remote' | 'very_remote';
  state?: string;
  geofenceRadiusM?: number;
  assignedCaregivers: string[];
  preferredCaregivers: string[];
  profilePictureUrl: string;
  avatarUrl?: string; // alias for profilePictureUrl, used in some components
  createdAt: Date;
  updatedAt: Date;
  status: string;
  /** When the current status began. */
  statusChangedAt?: Date;
  /** YYYY-MM-DD: admitted / on hold from / date of passing. */
  statusStart?: string;
  /** YYYY-MM-DD: expected return. */
  statusEnd?: string;
  archivedAt?: Date;
  gender?: string;
  nextReviewDate?: string;
  /** Free text shown to staff on the client's shifts. */
  generalInfo?: string;
};

export type Caregiver = {
  id: string;
  name: string;
  email: string;
  phone: string;
  userId?: string;
  workerLevel?: string;
  qualifications: string[];
  experience: number; // years
  skills: string[];
  availability: 'Available' | 'Unavailable' | 'On Shift';
  profilePictureUrl?: string;
  fcmToken?: string;
  contractStatus: 'Active' | 'Terminated' | 'Suspended';
  /** Suggestions leave this person out once a shift would take them past it. */
  maxWeeklyHours?: number | null;
  currentShiftId?: string;
  evvCompliance: 'On Location' | 'Off Location' | 'Unknown';
  clientsWorkedWith: string[]; // client IDs
  clientsInductedFor: string[]; // client IDs
};

export type Shift = {
  id: string;
  shiftId: string; // auto-generated
  /** Empty for office shifts, which have no client. */
  clientId: string;
  /** client: care for a client. office: internal work (training, admin), never billed, clocked automatically. */
  kind?: 'client' | 'office';
  caregiverId: string | null;
  serviceType: 'aged_care' | 'ndis' | 'intercompany' | 'other';
  date: string;
  startTime: string; // timestamp as ISO string
  endTime: string; // timestamp as ISO string
  status: 'Scheduled' | 'In Progress' | 'Completed' | 'Late' | 'No Show' | 'Cancelled'; // derived by the database, never edited
  siteId?: string;
  seriesId?: string;
  splitFrom?: string;
  itemNumber?: string; // explicit cost code (price guide item); otherwise resolved from supportFamily + time band
  ratio?: string; // workers:participants, e.g. 1:2
  requiredWorkers?: number;
  geofenceRequired?: boolean; // undefined = organisation default
  pricingWarning?: string;
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  approvedAt?: Date;
  rejectReason?: string;
  cancelPay?: boolean;
  cancelReason?: string;
  workerIds?: string[]; // when queried with shift_workers
  awaitingConfirmation?: boolean; // someone on the shift has not confirmed yet
  clientIds?: string[]; // when queried with shift_clients
  clockInTime?: Date; // timestamp, written by mobile app
  clockOutTime?: Date; // timestamp, written by mobile app
  hoursWorked?: number; // auto-calculated
  createdBy: string;
  createdAt: Date;
  modifiedBy?: string;
  modifiedAt?: Date;
  allowOverlap: boolean;
  deleted: boolean; // soft delete
  supportFamily?: string;
  isSleepover?: boolean;
  notes?: string;
  // For display purposes (joined client/caregiver names, not stored)
  clientName?: string;
  caregiverName?: string;
  shiftPublishState?: 'offered' | 'viewed' | 'accepted' | 'declined';
  shiftTypeId?: string;
  bonusAmount?: number;
  plannedBreakMinutes?: number;
  breakPaid?: boolean;
  address?: string;
  dropoffAddress?: string;
  cancelledBy?: 'client' | 'provider';
  cancelNdisReason?: 'health' | 'family' | 'transport' | 'other';
  /** False while the shift is a draft that only the office can see. */
  published?: boolean;
  /** Staff may hand this shift back in the app (when the organisation allows hand-backs). */
  allowHandback?: boolean;
  /** standard: worked and billed. cover: worked, never billed (shared-living care). billing: billed, nobody works it. */
  billing?: ShiftBilling;
};

export type ShiftBilling = 'standard' | 'cover' | 'billing';

export type ShiftType = {
  id: string; name: string; colour: string; isDefault: boolean; sort: number;
  /** For payroll or accounting exports. */
  externalId?: string | null;
  /** Shifts of this type are sleepovers (priced as one). */
  sleepover?: boolean;
  /** Built in: can be renamed and recoloured, never archived. */
  isSystem?: boolean;
  active?: boolean;
};

export type IncidentReport = {
  id: string;
  shiftId?: string;
  clientId?: string;
  caregiverId: string;
  date: string;
  time: string;
  description: string;
  incidentType: string;
  status: 'Reported' | 'Resolved' | 'Unresolved' | 'Investigation';
  actionsTaken?: string;
  involvedParties?: string;
  photoUrls?: string[];
  name?: string; // Resolved client name, joined in useIncidents
  severity?: 'Low' | 'Medium' | 'High';
};

export type ShiftNote = {
  id: string;
  shiftId?: string;
  caregiverId: string;
  clientId: string;
  note: string;
  category?: 'general' | 'medication' | 'mood' | 'meal' | 'activity' | 'health' | 'handover';
  followUp?: boolean;
  timestamp: Date;
  status: 'Open' | 'Resolved' | 'Closed' | 'Unresolved';
};

export type Notification = {
  id: string;
  title: string;
  message: string;
  type: 'shift' | 'incident' | 'report' | 'note' | 'client_message' | 'service_request';
  timestamp: Date;
  read: boolean;
  data?: any; // Additional data related to the notification
};

export type TimeOffRequest = {
  id: string;
  caregiverId: string;
  startDate: string;
  endDate: string;
  reason: string;
  status: 'Pending' | 'Approved' | 'Rejected';
  requestedAt: Date;
  approvedAt?: Date;
  approvedBy?: string;
};

export type WallPost = {
  id: string;
  authorId: string;
  authorName: string;
  content: string;
  priority: 'normal' | 'important' | 'urgent';
  createdAt: Date;
  updatedAt: Date;
};

export type Location = {
  id: string;
  caregiverId: string;
  latitude: number;
  longitude: number;
  timestamp: Date;
  accuracy?: number;
};

export type Message = {
  id: string;
  senderId: string;
  recipientId: string;
  content: string;
  timestamp: Date;
  read: boolean;
  type: 'text' | 'group';
  groupId?: string; // For group messages
};

export type Expense = {
  id: string;
  caregiverId: string;
  clientId?: string;
  shiftId?: string;
  category: 'Travel' | 'Supplies' | 'Equipment' | 'Meals' | 'Other';
  description: string;
  amount: number;
  currency: string;
  date: Date;
  receiptUrl?: string;
  status: 'Pending' | 'Approved' | 'Rejected';
  approvedBy?: string;
  approvedAt?: Date;
  createdAt: Date;
  modifiedAt?: Date;
};

export type NewExpense = {
  id?: string;
  caregiverId: string;
  clientId?: string;
  planId?: string;
  categoryNo?: number;
  shiftId?: string;
  kind: 'transport_km' | 'activity_cost' | 'consumables' | 'purchase' | 'other';
  description: string;
  incurredOn: string;
  amount: number;
  reimburseWorker: boolean;
  receiptUrl?: string;
  status: 'pending' | 'approved' | 'rejected';
  createdBy?: string;
  createdAt?: Date;
};

export type Mileage = {
  id: string;
  caregiverId: string;
  clientId?: string;
  shiftId?: string;
  startLocation: {
    latitude: number;
    longitude: number;
    address?: string;
  };
  endLocation: {
    latitude: number;
    longitude: number;
    address?: string;
  };
  distance: number; // in kilometers or miles
  unit: 'km' | 'miles';
  date: Date;
  purpose: string;
  vehicleType?: string;
  createdAt: Date;
  modifiedAt?: Date;
};

export type CarePlan = {
  id: string;
  clientId: string;
  title: string;
  description: string;
  goals: {
    id: string;
    description: string;
    targetDate?: Date;
    status: 'Active' | 'Completed' | 'Cancelled';
  }[];
  tasks: {
    id: string;
    description: string;
    frequency: 'Daily' | 'Weekly' | 'Monthly' | 'As Needed';
    assignedCaregiverId?: string;
    status: 'Active' | 'Completed' | 'Cancelled';
  }[];
  startDate: Date;
  endDate?: Date;
  status: 'Active' | 'Completed' | 'Cancelled';
  createdBy: string;
  createdAt: Date;
  modifiedBy?: string;
  modifiedAt?: Date;
};

export type Assessment = {
  id: string;
  clientId: string;
  caregiverId: string;
  type: 'Initial' | 'Periodic' | 'Discharge' | 'Other';
  date: Date;
  results: {
    category: string;
    score?: number;
    notes: string;
  }[];
  overallNotes: string;
  recommendations: string[];
  nextAssessmentDate?: Date;
  status: 'Draft' | 'Completed' | 'Reviewed';
  reviewedBy?: string;
  reviewedAt?: Date;
  createdAt: Date;
  modifiedAt?: Date;
};

export type Billing = {
  id: string;
  clientId: string;
  invoiceNumber: string;
  period: {
    startDate: Date;
    endDate: Date;
  };
  services: {
    description: string;
    quantity: number;
    rate: number;
    amount: number;
  }[];
  subtotal: number;
  tax: number;
  total: number;
  currency: string;
  dueDate: Date;
  status: 'Draft' | 'Sent' | 'Paid' | 'Overdue' | 'Cancelled';
  paymentDate?: Date;
  paymentMethod?: string;
  notes?: string;
  createdAt: Date;
  modifiedAt?: Date;
};

export type Payroll = {
  id: string;
  caregiverId: string;
  period: {
    startDate: Date;
    endDate: Date;
  };
  hoursWorked: number;
  regularHours: number;
  overtimeHours: number;
  hourlyRate: number;
  overtimeRate: number;
  grossPay: number;
  deductions: {
    description: string;
    amount: number;
  }[];
  netPay: number;
  currency: string;
  status: 'Pending' | 'Processed' | 'Paid';
  paymentDate?: Date;
  paymentMethod?: string;
  notes?: string;
  createdAt: Date;
  modifiedAt?: Date;
};

export type CostCode = {
  id: string;
  code: string;
  description: string;
  supportCategory?: string;
  weekdayRate?: number;
  eveningRate?: number;
  saturdayRate?: number;
  sundayRate?: number;
  publicHolidayRate?: number;
  ndisPrice?: number;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type Form = {
  id: string;
  title: string;
  description?: string;
  type: 'Assessment' | 'Incident' | 'Care Plan' | 'Other';
  clientId?: string;
  caregiverId?: string;
  shiftId?: string;
  fields: {
    id: string;
    label: string;
    type: 'text' | 'textarea' | 'select' | 'checkbox' | 'radio' | 'date' | 'number';
    required: boolean;
    options?: string[]; // for select, checkbox, radio
    placeholder?: string;
  }[];
  responses: {
    fieldId: string;
    value: any;
  }[];
  status: 'Draft' | 'Submitted' | 'Reviewed' | 'Approved';
  submittedAt?: Date;
  reviewedBy?: string;
  reviewedAt?: Date;
  createdBy: string;
  createdAt: Date;
  modifiedAt?: Date;
};

export type PayrollSettings = {
  id: string;
  fortnightAnchor: string;
  timezone: string;
  varianceFlagMinutes: number;
  ordinaryHoursFlag: number;
  cancellationBillablePercent: number;
  /** Extra paid on hours tagged as overtime, e.g. 50 = time and a half. */
  overtimePercent: number;
  overtimeCode?: string | null;
  /** Paid back per km for trips in a person's own car. */
  kmRate: number;
  /** Superannuation added to wages in shift costing. */
  superPercent: number;
  /** Overtime estimate on costings: hours past these in a day or week; the first otFirstHours at 1.5x, then 2x. */
  estimateOvertime: boolean;
  dailyOtHours: number;
  weeklyOtHours: number;
  otFirstHours: number;
  /** Approve a shift automatically when everyone clocked in and out within this many minutes of the roster (0 = off). */
  autoApproveMinutes: number;
  createdAt: Date;
  updatedAt: Date;
};

export type PayPeriod = {
  id: string;
  periodStart: string;
  periodEnd: string;
  status: 'open' | 'closed' | 'paid';
  createdAt: Date;
};

export type Timesheet = {
  id: string;
  payPeriodId: string;
  caregiverId: string;
  status: 'draft' | 'submitted' | 'approved' | 'rejected' | 'exported' | 'paid';
  submittedAt?: Date;
  approvedAt?: Date;
  approvedBy?: string;
  rejectReason?: string;
  createdAt: Date;
  updatedAt: Date;
};

export type TimesheetAdjustment = {
  id: string;
  timesheetId: string;
  shiftId?: string;
  kind: 'unpaid_break' | 'travel_time' | 'allowance' | 'correction';
  hours: number;
  amount: number;
  reason: string;
  createdBy?: string;
  createdAt: Date;
};

export type TimesheetTotal = {
  timesheetId: string;
  caregiverId: string;
  payPeriodId: string;
  status: string;
  completedShifts: number;
  inProgressShifts: number;
  pendingShifts: number;
  approvedHours: number;
  grossPaySegments: number;
  adjustments: number;
  totalGross: number;
  /** Own-car travel on approved shifts, paid back with the timesheet (included in totalGross). */
  travelKm: number;
  travelPay: number;
};

export type SupportCategory = {
  categoryNo: number;
  name: string;
  budgetGroup: 'Core' | 'Capacity Building' | 'Capital';
};

export type ParticipantPlan = {
  id: string;
  clientId: string;
  ndisNumber?: string;
  managementType: 'ndia' | 'plan_managed' | 'self_managed';
  planManagerName?: string;
  startDate: string;
  endDate: string;
  status: 'draft' | 'active' | 'ended';
  notes?: string;
  /** PACE plans run for life; SAP plans have a number. */
  planType?: 'pace' | 'sap' | null;
  planNumber?: string | null;
  firstStartDate?: string | null;
  nomineeName?: string | null;
  nomineeContact?: string | null;
  consentOn?: string | null;
  planGoals?: { term: 'short' | 'long' | 'active'; text: string }[];
  createdAt: Date;
  updatedAt: Date;
};

export type PlanBudget = {
  id: string;
  planId: string;
  categoryNo: number;
  allocated: number;
  createdAt: Date;
  updatedAt: Date;
};

export type BudgetSummary = {
  planId: string;
  categoryNo: number;
  name: string;
  budgetGroup: string;
  allocated: number;
  spent: number;
  committed: number;
  remaining: number;
  percentUsed: number;
};

export type BudgetAdjustment = {
  id: string;
  planId: string;
  categoryNo?: number;
  amount: number;
  reason: string;
  createdBy?: string;
  createdAt: Date;
};


// ---------------------------------------------------------------------------
// Organisation, invoicing, chat, onboarding
// ---------------------------------------------------------------------------
export type Organisation = {
  name: string;
  legalName?: string;
  abn?: string;
  email?: string;
  phone?: string;
  address?: string;
  website?: string;
  logoUrl?: string;
  brandColor: string;
  accentColor: string;
  timezone: string;
  state?: string;
  currency: string;
  invoicePrefix: string;
  invoiceTermsDays: number;
  gstRate: number;
  invoiceFooter?: string;
  bankDetails?: string;
  xeroAccountCode: string;
  xeroTaxType: string;
  /** NDIS provider registration number (the portal's Organisation ID), for bulk claims. */
  ndisRegistrationNumber?: string;
  defaultGeofenceRequired: boolean;
  defaultGeofenceRadiusM: number;
  enforceGeofenceOnEnd: boolean;
  clockInEarlyMinutes: number;
  requireNoteOnEnd: boolean;
  requireMfa: boolean;
  minuteInterval: 1 | 5 | 15;
  showTypeTags: boolean;
  /** Who qualifies for an open shift unless the shift says otherwise, and who may change the matching setup. */
  matchDefault: "strict" | "partial" | "none";
  matchEditors: "admin" | "office";
  /** Staff read the need-to-know information before each shift starts. */
  clockInNeedToKnow: boolean;
  /** Staff can ask to change their own shifts from the app. */
  staffShiftEdits: boolean;
  /** Staff can ask for new shifts from the app. */
  staffShiftCreate: boolean;
  /** review: requests wait in the inbox; auto: they go straight on the schedule. */
  staffRequestMode: "review" | "auto";
  /** Staff can pick which service (support family) a requested shift is billed under. */
  staffChooseService: boolean;
  /** Check the client's remaining plan budget when staff request or start shifts. */
  fundingCheck: "off" | "warn" | "block";
  /** How many days back staff can send hours they already worked (0 = not allowed). */
  staffPastDays: number;
  /** Which notices are emailed as well as shown in the app. */
  emailNotices: EmailNotice[];
  /** Categories the office picks from on each client and staff member. */
  clientTypes: string[];
  jobTitles: string[];
  /** The first person to say yes to an advertised shift is put on it straight away. */
  advertAutoAssign: boolean;
  /** New shifts start as drafts only the office can see, until they are published. Changed with set_draft_rostering. */
  draftRostering: boolean;
  /** Staff can hand back a shift in the app, up to handbackHours before it starts. */
  handbackEnabled: boolean;
  handbackHours: number;
  /** A handed-back shift goes straight onto the job board (open to everyone). */
  handbackToBoard: boolean;
  /** Staff must enter odometer readings for every trip. */
  tripOdometerRequired: boolean;
  /** Clock staff over between connected sleepover shifts at the rostered changeover. */
  autoClockSleepover: boolean;
  /** Staff can be double-booked on purpose; overlaps are still marked everywhere. */
  allowStaffOverlap: boolean;
  /** Office shifts (no client) can be created. */
  officeShifts: boolean;
  /** Margin % below which a shift is low margin, and below which it is loss-making. */
  lowMarginPct: number;
  lossMarginPct: number;
  /** What managers and office users see of shift costing. Admins always see full figures. */
  costingAccess: { manager: CostingAccess; office: CostingAccess };
};

export type CostingAccess = "full" | "indicator" | "none";

export type EmailNotice = "requests" | "cancellations" | "shifts";

export type Invoice = {
  id: string;
  number: string;
  clientId: string;
  clientName?: string;
  periodStart: string;
  periodEnd: string;
  issueDate: string;
  dueDate: string;
  status: 'draft' | 'approved' | 'sent' | 'paid' | 'void';
  subtotal: number;
  gstAmount: number;
  total: number;
  reference?: string;
  externalId?: string;
  exportedAt?: Date;
  voidReason?: string;
};

export type InvoiceLine = {
  id: string;
  invoiceId: string;
  shiftId?: string;
  itemNumber?: string;
  description: string;
  quantity: number;
  unitPrice: number;
  amount: number;
};

export type ChatChannel = {
  channelId: string;
  name?: string;
  kind: 'channel' | 'group' | 'dm';
  isPrivate: boolean;
  description?: string;
  unread: number;
  lastMessageAt?: Date;
  dmUserId?: string;
};

export type ChatMessage = {
  id: string;
  channelId: string;
  senderId: string;
  body: string;
  attachmentUrl?: string;
  createdAt: Date;
  editedAt?: Date;
  deleted: boolean;
};

export type LegalDocument = {
  id: string;
  kind: string;
  title: string;
  audience: 'staff' | 'office' | 'client' | 'all';
  version: number;
  body: string;
  active: boolean;
};

export type OnboardingTask = {
  id: string;
  subjectType: 'staff' | 'office' | 'client';
  profileId?: string;
  clientId?: string;
  stepKey: string;
  title: string;
  description?: string;
  kind: 'accept_document' | 'form' | 'upload' | 'info';
  documentKind?: string;
  required: boolean;
  status: 'todo' | 'submitted' | 'approved' | 'rejected';
  data: Record<string, unknown>;
  fileUrl?: string;
  reviewNote?: string;
};

export type SupportItem = {
  itemNumber: string;
  name: string;
  familyKey: string;
  timeBand: string;
  ratio: string;
  unit: 'Hour' | 'Each' | 'Day' | 'Week';
  isSleepover: boolean;
  priceNational: number;
  priceRemote?: number;
  priceVeryRemote?: number;
  active: boolean;
};

export type SupportFamily = { familyKey: string; label: string; category?: string };
