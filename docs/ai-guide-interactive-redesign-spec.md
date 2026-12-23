# RecruitFlow AI Guide interactive redesign

Implementation specification for **ADM-24 / ADM-AC27**. [Admin redesign plan](admin-redesign-and-enhancement-plan.md) · [SGH design direction](notion-inspired-design-spec.md) · [Current assistant documentation](system-guide/ai-assistant/SYSTEM_PROMPT.md)

## 1. What the Guide should help people do

Open the Guide from a page, understand the next step, and reach the right screen without searching the product again. From a workflow error, explain what is blocking progress and who can resolve it. For a live report question, show the scope and make the matching report easy to open.

The current drawer already supports the global trigger, Quick Guide handoff, selected workflow errors, Compare rating help, page-specific suggestions, answers with citations, internal links, and follow-up questions. The UI uses the existing suggestions and ask APIs. Start from those entry points and contracts. Keep this specification outside the live knowledge pack so planned behavior stays out of current answers.

## 2. Layout and visual behavior

| Surface | Presentation and interaction |
| --- | --- |
| Entry | Keep the labelled Guide button in the shell. Use **Ask AI Guide** beside a recoverable workflow error and task-specific links such as **How ratings work** where the help is directly relevant. Do not add a floating launcher over page actions. |
| Header | Show **RecruitFlow Guide**, current screen context and Close. The active seat is secondary: display it where it helps distinguish access. Offer **New topic** after the first question. |
| Start | Show up to three permission-aware, page-specific task cards and the composer. Each task card pairs a Lucide icon with an action label and a short outcome when needed. Distinguish cards that start a walkthrough from suggestions that send a question. |
| Answer | Lead with the answer or blocker, then numbered steps when needed. Show one primary destination link, optional follow-up questions and collapsed sources. Use distinct text labels for **Guide answer** and **Live report**. A live answer must identify the verified date range and scope when available. |
| Walkthrough | Show one current step, its purpose, and **Back**, **Next** or a verified **Open [destination]** link. Advance within the Guide by user choice. Only mark an actual product task done if the product verifies it. Returning from a destination should preserve the current step within the same authorized session. |
| Composer | Keep it reachable with a long answer, on phones and with the mobile keyboard open. Enter sends, Shift+Enter adds a line, and Enter during input-method composition must never submit. Show sending and recovery feedback without clearing an unsent draft. |

Use SGH semantic colors, existing Lucide outline icons and the product type scale. Keep neutral surfaces, subtle dividers, distinct focus and selected states, and semantic colors paired with labels. At wide widths use the existing side-drawer pattern, and at narrow widths use a full-height sheet with safe-area padding and an internal scroll region. Validate at 375, 768, 1024 and 1440 CSS pixels in light and dark. Target 44px touch controls. Use short transform/opacity transitions for opening the panel and revealing a step. Honor reduced motion and skip typewriter effects or blocking animations.

Localize the panel chrome, task labels, empty states and errors in English and Arabic. Use logical spacing and RTL ordering for Arabic UI. Allow each message to determine its own direction so mixed Arabic text, identifiers and exact button labels remain legible. Trap focus while modal, close with Escape, and restore focus to the launcher or a valid destination heading. Announce loading and completion once and avoid moving users away from text they are reading. Provide a **Jump to latest** control when needed.

## 3. First walkthroughs and recovery

1. **Users → Find inactive users.** Open or focus the authorized Users destination, explain the **Inactive** filter, and show how to open a matching user. A no-results state describes the active filters and how to clear them.
2. **User detail → Deactivate an account.** Explain the effect on sign-in and retained history. For `USER_OWNS_OPEN_WORK`, use verified counts when available and direct each responsibility to its authorized reassignment flow. Guide the Admin back to the user to retry after ownership is cleared. The existing screen owns confirmation and status change.
3. **User detail → Reactivate an account.** Explain which status to look for, where the action lives and what the user must do to sign in again after accepted implementation. Hide the action link when the destination or control is unavailable to the actor.
4. **User detail → Delete an unused invite.** Enable guidance only after ADM-07 deletion acceptance. Explain eligibility and permanence, link to the user detail and leave confirmation to the Users screen. Before release, answer that deletion is unavailable and describe the supported deactivation path. For a referenced account, explain the restriction without disclosing record details the actor cannot view.
5. **Application file → Resolve a hard gate.** Pass the known error code and safe page context from the existing handoff. Show the blocking condition, the exact Next action and who can take it. Preserve the underlying form draft. Never pass a pasted record or a full error payload automatically.
6. **Reports → Explain a live number.** Distinguish live totals from documentation, preserve verified scope on the link where supported, and explain when data is unavailable. Never turn a failed request into a zero.

Show working, empty, retryable, restricted and rate-limited states. A failed ask keeps the question available for retry without duplicating the transcript. A permissions change or seat switch invalidates stale suggestions and protected links. Closing, switching topic or signing out must prevent a late response from attaching to the wrong conversation. Use the existing grounded fallback when live synthesis is unavailable. After navigation, clearly identify the new page context and avoid reusing a prior error code.

## 4. Data and implementation boundaries

- Reuse the lazy-loaded AssistantDrawer, existing entry event, client API and shared design primitives. Add predictable walkthrough definitions for verified tasks. Never allow generated text to select arbitrary DOM targets, invoke commands, or create links.
- Limit automatic context to the smallest validated route signal, effective seat and supported error code. Review route parameters and search values before transmitting context. Keep drafts and walkthrough state in memory and clear protected state when identity or scope changes.
- Determine authorizations on the server. Verify links against registered, allowed internal destinations and keep route-level permission checks. Guide responses and walkthroughs cannot change stages, send messages, grant roles, deactivate users or delete users.
- Keep task cards, input and offline/error recovery responsive independently of provider latency. Fetch suggestions when opened, ignore stale results, avoid repeated requests for unchanged open context, and measure shell bundle impact, first usable open and answer rendering separately.
- Update the canonical prompt, playbooks, retrieval chunks and evaluation cases whenever a walkthrough ships. Test Arabic and English retrieval and the zero-key path. Keep future capabilities out of deployed guidance.

## 5. Delivery and acceptance

| Slice | Deliverable | Required evidence |
| --- | --- | --- |
| ADM-24a in A1 | Global entry, panel, localized layout, existing suggestions/answers and recovery states | Four widths and both themes, keyboard and touch, focus restoration, RTL, reduced motion, retry and provider-off examples. Compare cold open and shell bundle against the A0 baseline where available. |
| ADM-24b in A2 | Users walkthroughs and matching knowledge updates for accepted actions | Authorized Admin completes the walkthrough and reaches the real control. View-only Admin cannot get a mutating action link. Referenced or protected users and stale eligibility get truthful guidance. Delete stays unavailable in the Guide until its acceptance gate passes. |
| ADM-24c in A8 | Integrated employee, manager and Admin regression | Run the existing drawer/API suites plus applicable bilingual Guide evaluations. Capture a file hard gate, a permitted live report and the same report denied to a user lacking access. Check stale responses, focus, mobile keyboard, source disclosure and denied/cross-organization destinations with synthetic data. |

The implementation delegate supplies the focused test results, exact revision and evidence for each slice. Independent review checks the evidence before the work is accepted.
