import { useState } from 'react';
import { ButtonV2 } from '../../components/v2/Button';
import { TextareaV2 } from '../../components/v2/Field';
import { candidateName, requestWhatsAppLink, type FileApplication } from '../api/applicationFile';

export function InformationWhatsApp({ app, request }: { app: FileApplication; request: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [edited, setEdited] = useState<string | null>(null);
  const draft = `Hello ${candidateName(app)}, thank you for your application${app.positionTitle ? ' for ' + app.positionTitle : ''}. Could you please provide the following information?\n\n${request.trim()}\n\nThank you.`;
  const message = (edited ?? draft).trim();
  async function open() {
    setBusy(true);
    setError('');
    try {
      const { waLink } = await requestWhatsAppLink(app.id, { message });
      if (!waLink?.startsWith('https://wa.me/')) throw new Error('WhatsApp link unavailable.');
      window.open(waLink, '_blank', 'noopener,noreferrer');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open WhatsApp. Try again.');
    } finally { setBusy(false); }
  }
  return (
    <div className="rf2-drawer-form">
      <TextareaV2 label="WhatsApp message (optional)" rows={5} value={edited ?? draft}
        onChange={event => setEdited(event.target.value)} disabled={busy}
        error={message.length > 2000 ? 'Shorten the message to 2,000 characters.' : undefined}
        hint="Review and send in WhatsApp. Save the information request separately." />
      {edited !== null && <ButtonV2 kind="tertiary" type="button" onClick={() => setEdited(null)}>Refresh from request</ButtonV2>}
      <ButtonV2 type="button" kind="secondary" loading={busy} onClick={() => void open()}
        disabled={request.trim().length < 3 || !message || message.length > 2000}>Open WhatsApp</ButtonV2>
      {error && <p role="alert" className="rf2-drawer-form__error">{error}</p>}
    </div>
  );
}
