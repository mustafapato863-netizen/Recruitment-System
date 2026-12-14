export interface OpenAssistantDetail {
  question?: string;
  errorCode?: string;
  autoSubmit?: boolean;
}

export const OPEN_ASSISTANT_EVENT = 'rf2:open-assistant';

/** Opens the lazy-loaded RecruitFlow AI Guide drawer from any V2 screen or blocked error banner. */
export function openGuideAssistant(detail: OpenAssistantDetail = {}): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<OpenAssistantDetail>(OPEN_ASSISTANT_EVENT, { detail }));
}
