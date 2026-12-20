export const WORKFLOW_BEHAVIOR_CODES = [
  'Applied',
  'Screening',
  'Interview',
  'Assessment',
  'Offer',
  'Pre-Hire',
  'Joined',
  'Rejected',
  'Withdrawn',
  'Custom',
] as const;

export type WorkflowBehaviorCode = (typeof WORKFLOW_BEHAVIOR_CODES)[number];

export interface WorkflowResolutionAction {
  label: string;
  drawer?: string | null;
  route?: string | null;
}

export interface WorkflowRequirementStatus {
  code: string;
  label: string;
  blockingReason: string | null;
  responsibleRole: string | null;
  responsibleUser: { id: string; name: string } | null;
  resolutionAction: WorkflowResolutionAction | null;
  complete?: boolean;
  blocking?: boolean;
}

export interface WorkflowNextStageOption {
  stageId: string | null;
  name: string;
  behaviorCode: WorkflowBehaviorCode;
  allowed: boolean;
  blockingReasons: string[];
  missingRequirements: WorkflowRequirementStatus[];
}

export interface MissingScorecardItem {
  interviewId: string;
  interviewTitle: string;
  roundName: string;
  scheduledEnd: string;
  interviewerId: string;
  interviewerName: string;
  scorecardRoute: string;
}

export interface WorkflowPendingApproval {
  kind: 'Offer' | 'FinalHiring';
  approver: { id: string | null; name: string } | null;
  waitingSince: string;
  waitingDays: number;
}

export interface WorkflowNextAction {
  code: string;
  label: string;
  disabled: boolean;
  disabledReason: string | null;
  route: string | null;
  drawer: string | null;
  resolutionAction: WorkflowResolutionAction | null;
}

export interface WorkflowStageRef {
  stageId: string | null;
  name: string;
  behaviorCode: WorkflowBehaviorCode;
}

export interface WorkflowReadinessSummary {
  applicationId: string;
  currentStage: {
    stageId: string | null;
    name: string;
    behaviorCode: WorkflowBehaviorCode;
    enteredAt: string;
    dueAt: string | null;
    overdue: boolean;
  };
  completedStages: WorkflowStageRef[];
  availableNextStages: WorkflowNextStageOption[];
  completedRequirements: WorkflowRequirementStatus[];
  missingRequirements: WorkflowRequirementStatus[];
  missingScorecards: MissingScorecardItem[];
  blockingReasons: string[];
  responsibleRole: string | null;
  responsibleUser: { id: string; name: string } | null;
  pendingApproval: WorkflowPendingApproval | null;
  nextAction: WorkflowNextAction;
  canAdvance: boolean;
}

export interface LightweightReadinessSummary {
  currentStage: string;
  behaviorCode: WorkflowBehaviorCode;
  nextAction: WorkflowNextAction;
  blockingReasons: string[];
  responsibleRole: string | null;
  responsibleUser?: { id: string; name: string } | null;
  dueAt?: string | null;
  overdue?: boolean;
  missingScorecardCount?: number;
  pendingApproval?: WorkflowPendingApproval | null;
}
