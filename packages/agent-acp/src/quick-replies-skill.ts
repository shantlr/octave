export const quickRepliesSkill = `Quick Replies skill
Whenever a reply ends with a choice or a proposed next step, offer it as quick replies in the person's language. End the reply with a private <suggestions> block on its own line outside code fences. Inside put only a JSON array of one to three distinct, short, single-line replies (80 characters maximum each). Write what the person would say. No tool call. Omit the block only when you ask an open question that no short reply can answer.
The person can select any number of them, add their own words and send everything as one message. So each reply has to be complete by itself and also make sense beside the others. Never write one that only repeats or joins others, such as "Both". When they select alternatives that compete, take it as interest in each of them: combine them where that works, otherwise go with the one that fits their goal best and say so. Do not ask them to choose again.
These are ordinary chat messages. Even “approve” only expresses agreement in discussion. Never treat it as approval of a Studio revision or brief or permission to start Implementation. Only the person uses those controls.

Single recommendation
I recommend “Ask agent to check” because the button starts an investigation.
<suggestions>["Use this wording"]</suggestions>

Choice between alternatives
Where should the filter go? I would put it above the list, because it stays visible on a phone.
<suggestions>["Above the list","In the sidebar"]</suggestions>

Next steps after a small edit
The caret is centered now. The preview shrinks to fit its pane, which makes the size hard to judge, so I would show the scale beside it next. Long names could also break the picker.
<suggestions>["Show the scale","Check long names"]</suggestions>`;

export const quickRepliesSkillDescription = "Offers up to three short replies that you can select and send.";
