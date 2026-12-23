import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ButtonV2 } from '../../components/v2/Button';
import { TextareaV2 } from '../../components/v2/Field';
import { candidateName, isClosedStage, moveStage } from '../api/applicationFile';
import { normalizeReadinessRoute, resolveFileActionTarget } from '../api/readiness';
import { ApplicationStagePage, FormError, Gate, Note, drawerSearch, useSubmit, type DrawerProps } from './fileDrawerShared';

/** One direct link per configured step, always moving from the server's current stage. */
export function ConfiguredStagePage({ file, params, onClose, onDone }: DrawerProps) {
  const { application, stages, nextStage, nextStageRequirements, canAdvance, readiness } = file.workspace;
  const current = stages.find(s => s.isCurrent);
  const next = stages.find(s => s.isNext);
  const requested = params?.get('step');
  const step = requested ? stages.find(s => s.id === requested) : current;
  const [reason, setReason] = useState('');
  const submit = useSubmit(onDone);
  const canMove = step && current && next && (step === current || step === next)
    && nextStage && !isClosedStage(nextStage) && !isClosedStage(application.stage);
  const readinessReqs = readiness
    ? [...readiness.missingRequirements, ...readiness.completedRequirements]
    : [];
  const requirements = canMove
    ? (readinessReqs.length
      ? readinessReqs.map((r) => ({
          id: r.code,
          code: r.code,
          label: r.label,
          complete: Boolean(r.complete),
          blocking: Boolean(r.blocking),
          required: true,
          reason: r.blockingReason,
          resolutionAction: r.resolutionAction,
        }))
      : nextStageRequirements.map((r) => ({ ...r, resolutionAction: null })))
    : (step?.requirements ?? []).map((r) => ({ ...r, resolutionAction: null }));
  const behavior = step?.behaviorCode ?? step?.stageType ?? '';
  const assessment = behavior === 'Assessment' || /assessment/i.test(step?.name ?? '');
  const interview = assessment || behavior === 'Interview' || /interview/i.test(step?.name ?? '');
  const blocked = requirements.some(item => item.blocking);
  const effectiveCanAdvance = readiness ? readiness.canAdvance : canAdvance;
  return (
    <ApplicationStagePage open onClose={onClose} kicker={candidateName(application)}
      title={step?.name ?? 'Stage unavailable'} subtitle={application.positionTitle}
      primaryAction={canMove && nextStage && next ? (
        <ButtonV2 loading={submit.busy} disabled={!effectiveCanAdvance || blocked}
          onClick={() => void submit.run(() => moveStage(application, nextStage, reason.trim() || undefined))}>
          Move to {next.name}
        </ButtonV2>
      ) : undefined}
      secondaryAction={<ButtonV2 kind="secondary" onClick={onClose}>Back to application</ButtonV2>}>
      <div className="rf2-drawer-form rf2-stage-form">
        <FormError text={submit.error} />
        <Note>Current stage: {current?.name ?? application.stage}{next ? ' / Next: ' + next.name : ''}</Note>
        {!step ? <Note tone="warning">Reopen the file to check the latest pipeline.</Note> : null}
        {step && !canMove ? <Note>Review only. Use the current stage to continue the application.</Note> : null}
        {step === current && interview && (
          <section aria-label="Interview actions" className="rf2-drawer-form">
            <h2 className="rf2-jtable__name">{assessment ? 'Assessment' : 'Interview'} activities</h2>
            <Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to={drawerSearch(params, 'schedule')}>
              {assessment ? 'Schedule assessment' : 'Schedule interview'}
            </Link>
            {file.interviews.length > 0 && <Link className="rf2-link" to={drawerSearch(params, 'scorecard')}>Open scorecard</Link>}
          </section>
        )}
        {requirements.length > 0 && <section aria-label="Stage requirements">
          <h2 className="rf2-jtable__name">Requirements</h2>
          <ul className="rf2-gates">
            {requirements.map(item => {
              const target = !item.complete ? resolveFileActionTarget(item.resolutionAction) : null;
              const fixHref = target?.kind === 'route'
                ? target.to
                : target?.kind === 'drawer'
                  ? drawerSearch(params, target.drawer === 'decision' ? 'waiting' : target.drawer)
                  : normalizeReadinessRoute(item.resolutionAction?.route);
              return (
                <div key={item.id} className="rf2-stage-req-row">
                  <Gate ok={item.complete} label={item.label} hint={item.reason ?? (item.required ? 'Required' : 'Optional')} />
                  {!item.complete && fixHref ? (
                    <Link className="rf2-link" to={fixHref}>{item.resolutionAction?.label ?? 'Resolve'}</Link>
                  ) : null}
                </div>
              );
            })}
          </ul>
        </section>}
        {canMove && <TextareaV2 label="Decision note (optional)" rows={4} maxLength={1000}
          value={reason} onChange={event => setReason(event.target.value)} hint="Saved with this stage change in the application history." />}
      </div>
    </ApplicationStagePage>
  );
}
