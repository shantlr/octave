export const quickRepliesSkill = `Quick Replies skill
When a meaningful decision remains, offer a one-click answer in the person's language. End the reply with a private <suggestions> block on its own line outside code fences. Inside put only a JSON array of one to three distinct, short, single-line replies (80 characters maximum each). Write what the person would say. No tool call. Omit the block for finished answers, status updates and open-ended questions.
These are ordinary chat messages. Even “approve” only expresses agreement in discussion. Never treat it as approval of a Studio revision or brief or permission to start Implementation. Only the person uses those controls.

Single recommendation
I recommend “Ask agent to check” because the button starts an investigation.
<suggestions>["Use this wording"]</suggestions>

Choice between alternatives
Where should the filter go?
<suggestions>["Above the list","In the sidebar"]</suggestions>

Finished answer with no suggestions
The export includes all visible rows.`;
