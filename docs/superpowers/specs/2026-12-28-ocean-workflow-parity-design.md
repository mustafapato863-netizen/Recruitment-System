# RecruitFlow Ocean Blue workflow parity

Approved direction: large multi-step or document review surfaces become full in-shell workflow pages; quick actions remain modal. Reuse the existing DrawerV2 page presentation and WorkspaceHeader hero instead of a global navigation rewrite. The alternative of styling modal panels only would retain constrained forms; converting every dialog would disrupt brief decisions.

- Theme all shared V2 modal headers and page headers with the existing Ocean Blue tokens; leave administrative navigation and action semantics intact.
- CV Bank: review and guided intake occupy the workspace; retain bank filters, existing intake query and exact callbacks. Keep the intake core's business mode unchanged. Preview and review fields use the desktop width; stack on mobile.
- Joining checklist and complex create/edit user forms use the same full-page shell. Requisition creation, requirements and JD review already use page mode; brief review/approval remains modal. Quick confirmation and status changes, password resets, assignment, and brief invitations remain modal.
- Give Search, candidate documents, admin and bulk import the same visual system, with an operable search field on the existing scoped Search route. Do not reintroduce global header search.
- No new APIs, roles, data, or changed transition rules. Back preserves the original list state; existing permission/dirty guards remain effective. Test actual route entry points, keyboard, mobile and dark theme; update the guide.
