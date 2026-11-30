import type { TalentAcquisitionMetrics } from '@recruitflow/contracts';
import { BriefcaseBusiness, Layers, UserCheck, Users } from 'lucide-react';

const cutoffDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Africa/Cairo' });

export function TalentAcquisitionBreakdowns({ metrics }: { metrics: TalentAcquisitionMetrics }) {
  const { pipeline, recruiterFunnels, joinsByPosition } = metrics;
  return (
    <>
      <section className="rf2-ops-section" aria-labelledby="mm-recruiter-funnel">
        <div className="rf2-ops-section__head">
          <h3 id="mm-recruiter-funnel" className="rf2-ops-section__title">
            <Users aria-hidden="true" />
            <span>Recruiter funnel</span>
          </h3>
          <p className="rf2-ops-section__sub">Each percentage uses the preceding stage. An application cohort is shown when there are no recorded invitations.</p>
        </div>
        {recruiterFunnels.length > 0 ? (
          <div className="rf2-ops-table-wrap">
            <table className="rf2-jtable" aria-labelledby="mm-recruiter-funnel">
              <thead><tr><th scope="col">Recruiter</th><th scope="col">Stage</th><th scope="col">Count</th><th scope="col">From previous stage</th></tr></thead>
              <tbody>
                {recruiterFunnels.flatMap((r, recruiterIndex) => r.stages.map((stage) => (
                  <tr key={`${recruiterIndex}-${stage.label}`}>
                    <td>{r.recruiter}</td><td>{stage.label}</td><td className="rf2-num">{stage.count}</td>
                    <td className="rf2-num">{stage.fromPreviousPct === null ? '—' : `${stage.fromPreviousPct}%`}</td>
                  </tr>
                )))}
              </tbody>
            </table>
          </div>
        ) : <p className="rf2-ops-section__sub">No cohort records for this period.</p>}
      </section>

      <section className="rf2-ops-section" aria-labelledby="mm-active-pipeline">
        <div className="rf2-ops-section__head">
          <h3 id="mm-active-pipeline" className="rf2-ops-section__title">
            <Layers aria-hidden="true" />
            <span>Applications in process</span>
          </h3>
          <p className="rf2-ops-section__sub">
            {pipeline.active} active {pipeline.historical
              ? `through ${cutoffDate.format(new Date(new Date(pipeline.asOf).getTime() - 1))} (Cairo)`
              : 'at the time of reporting'}. Entity and recruiter use current assignments.
            {pipeline.unknownStage > 0 ? ` Stage history is insufficient for ${pipeline.unknownStage} applications.` : ''}
          </p>
        </div>
        {pipeline.byEntity.length > 0 ? (
          <div className="rf2-ops-table-wrap">
            <table className="rf2-jtable" aria-labelledby="mm-active-pipeline">
              <thead><tr><th scope="col">Entity</th><th scope="col">Recruiter</th><th scope="col">Active</th></tr></thead>
              <tbody>{pipeline.byEntity.map((r, index) => (
                <tr key={index}><td>{r.entity}</td><td>{r.recruiter}</td><td className="rf2-num">{r.active}</td></tr>
              ))}</tbody>
            </table>
          </div>
        ) : null}
      </section>

      {metrics.joinsByRecruiterAndEntity.length > 0 ? (
        <section className="rf2-ops-section" aria-labelledby="mm-recruiter-starts">
          <div className="rf2-ops-section__head">
            <h3 id="mm-recruiter-starts" className="rf2-ops-section__title">
              <UserCheck aria-hidden="true" />
              <span>Actual starts by recruiter and entity</span>
            </h3>
          </div>
          <div className="rf2-ops-table-wrap">
            <table className="rf2-jtable" aria-labelledby="mm-recruiter-starts">
              <thead><tr><th scope="col">Recruiter</th><th scope="col">Entity</th><th scope="col">Started</th></tr></thead>
              <tbody>{metrics.joinsByRecruiterAndEntity.map((r, index) => (
                <tr key={index}><td>{r.recruiter}</td><td>{r.entity}</td><td className="rf2-num">{r.joins}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="rf2-ops-section" aria-labelledby="mm-actual-roles">
        <div className="rf2-ops-section__head">
          <h3 id="mm-actual-roles" className="rf2-ops-section__title">
            <BriefcaseBusiness aria-hidden="true" />
            <span>Actual starts by entity and role</span>
          </h3>
        </div>
        {joinsByPosition.length > 0 ? (
          <div className="rf2-ops-table-wrap">
            <table className="rf2-jtable" aria-labelledby="mm-actual-roles">
              <thead><tr><th scope="col">Entity</th><th scope="col">Department</th><th scope="col">Role</th><th scope="col">Started</th></tr></thead>
              <tbody>{joinsByPosition.map((r) => (
                <tr key={JSON.stringify([r.country, r.entity, r.department, r.position])}>
                  <td>{r.entity}</td><td>{r.department}</td><td>{r.position}</td><td className="rf2-num">{r.joins}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="rf2-ops-section__sub">No recorded starts for this period.</p>}
      </section>
    </>
  );
}
