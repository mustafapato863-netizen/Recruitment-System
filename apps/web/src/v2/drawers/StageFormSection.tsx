import { useId, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import './stage-form.css';

/** A named field group with one semantic colour, shared by the stage forms. */
export function StageFormSection({ title, icon: Icon, tone = 'info', headingLevel = 3, children }: {
  title: string; headingLevel?: 2 | 3; icon: LucideIcon; tone?: 'info' | 'success' | 'warning' | 'danger' | 'neutral'; children: ReactNode;
}) {
  const id = useId();
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  return <section className="rf2-stage-section" data-tone={tone} aria-labelledby={id}>
    <Heading className="rf2-stage-section__title" id={id}><span aria-hidden="true"><Icon /></span>{title}</Heading>
    <div className="rf2-stage-section__body">{children}</div>
  </section>;
}
