import type { TalentAcquisitionMetrics } from '@recruitflow/contracts';

const cutoffDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Africa/Cairo' });

export function TalentAcquisitionBreakdowns({ metrics }: { metrics: TalentAcquisitionMetrics }) {
  const { pipeline, recruiterFunnels, joinsByPosition } = metrics;
  return (
    <>
      <section aria-labelledby="mm-recruiter-funnel">
        <h3 id="mm-recruiter-funnel" className="rf2-card__title">Recruiter funnel</h3>
        <p className="rf2-jtable__sub">Each percentage uses the preceding stage. An application cohort is shown when there are no recorded invitations.</p>
        {recruiterFunnels.length > 0 ? (
          <div className="rf2-jscroll">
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
        ) : <p className="rf2-jtable__sub">No cohort records for this period.</p>}
      </section>

      <section aria-labelledby="mm-active-pipeline">
        <h3 id="mm-active-pipeline" className="rf2-card__title">Applications in process</h3>
        <p className="rf2-jtable__sub">
          {pipeline.active} active {pipeline.historical
            ? `through ${cutoffDate.format(new Date(new Date(pipeline.asOf).getTime() - 1))} (Cairo)`
            : 'at the time of reporting'}. Entity and recruiter use current assignments.
          {pipeline.unknownStage > 0 ? ` Stage history is insufficient for ${pipeline.unknownStage} applications.` : ''}
        </p>
        {pipeline.byEntity.length > 0 ? (
          <div className="rf2-jscroll">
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
        <section aria-labelledby="mm-recruiter-starts">
          <h3 id="mm-recruiter-starts" className="rf2-card__title">Actual starts by recruiter and entity</h3>
          <div className="rf2-jscroll">
            <table className="rf2-jtable" aria-labelledby="mm-recruiter-starts">
              <thead><tr><th scope="col">Recruiter</th><th scope="col">Entity</th><th scope="col">Started</th></tr></thead>
              <tbody>{metrics.joinsByRecruiterAndEntity.map((r, index) => (
                <tr key={index}><td>{r.recruiter}</td><td>{r.entity}</td><td className="rf2-num">{r.joins}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section aria-labelledby="mm-actual-roles">
        <h3 id="mm-actual-roles" className="rf2-card__title">Actual starts by entity and role</h3>
        {joinsByPosition.length > 0 ? (
          <div className="rf2-jscroll">
            <table className="rf2-jtable" aria-labelledby="mm-actual-roles">
              <thead><tr><th scope="col">Entity</th><th scope="col">Department</th><th scope="col">Role</th><th scope="col">Started</th></tr></thead>
              <tbody>{joinsByPosition.map((r) => (
                <tr key={JSON.stringify([r.country, r.entity, r.department, r.position])}>
                  <td>{r.entity}</td><td>{r.department}</td><td>{r.position}</td><td className="rf2-num">{r.joins}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="rf2-jtable__sub">No recorded starts for this period.</p>}
      </section>
    </>
  );
}
