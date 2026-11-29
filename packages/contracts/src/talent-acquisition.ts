export interface TalentAcquisitionMetrics {
  joinsByPosition: Array<{
    entity: string;
    country: string | null;
    department: string;
    position: string;
    joins: number;
  }>;
  joinsByRecruiterAndEntity: Array<{ entity: string; recruiter: string; joins: number }>;
  recruiterFunnels: Array<{
    recruiter: string;
    basis: 'outreach' | 'applications';
    stages: Array<{ label: string; count: number; fromPreviousPct: number | null }>;
  }>;
  pipeline: {
    asOf: string;
    historical: boolean;
    active: number;
    unknownStage: number;
    byEntity: Array<{ entity: string; recruiter: string; active: number }>;
  };
}
