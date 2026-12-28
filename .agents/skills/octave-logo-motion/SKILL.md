---
name: octave-logo-motion
description: Design, tune, or review animations for Octave’s 48 px sidebar logo. Use in the Octave project when adding a character state, refining a transition, adjusting fin or face movement, or changing how the logo reacts to user activity or discussion progress. Exclude unrelated interface motion.
---

# Octave logo motion

Start with the current sidebar and the latest project brief. Open [Following the caret](references/following-the-caret.html) for a working reference. It is a snapshot of Studio C1 with simulated events. Check the current project before describing shipped behavior. Keep the preview controls and magnifier out of the product.

## Design a reaction

1. Name the event, what Octave notices, and the smallest gesture that communicates it. Decide when the gesture ends, what can interrupt it, and how often it can recur.
2. Judge the silhouette first at 48 px in the sidebar. Preserve the purple gradient, smile, eye spacing and familiar proportions. Keep the mouth readable and the name and settings fixed. Use the magnifier to inspect details.
3. Give the character a reason to move. Let a glance or a small dip lead, shift the body, let the fins follow and counterbalance, then settle. Offset those beats slightly. Keep the fins continuous with the body. A separate outlined arm under the chin or a fin moving alone looks detached. Enlarged eyes felt awkward. Use gaze, posture and an occasional blink instead.
4. Keep one continuous character. Start from the pose visible at interruption, carry the motion into the next state and cancel obsolete timers. Avoid snapping to neutral, exchanging whole images or showing a second silhouette.
5. Keep incidental gestures quiet. A glance or greeting can wait while the person types or a reply needs attention. Avoid replaying an entrance for every key, wheel event or pointer movement.

## Preserve the existing vocabulary

- **Idle and sleep** — Float and blink gently. After inactivity, doze, then sleep under the moon. A click wakes Octave with a small compression, stretch and blink. Typing goes straight into Curious.
- **Curious** — Follow the caret with a subtle glide, gaze shift and tilt. Reverse smoothly when editing earlier text. Relax when movement stops. Keep eye size steady through the gesture.
- **Working and finished** — Show the three dots only during Standard working. Fade them out for other Working expressions and restore them when Standard working resumes. Celebrate a successful reply once with a small lift and gold sparkles. Settle afterward. A stopped or failed reply gets no celebration.
- **Deep in thought** — Use the quiet pause occasionally after two minutes of active work without a visible update. Dip gently, close both eyes for a beat, then open them and look up. Let the body follow the gaze and settle.
- **Standard working** — Start immediately when a task begins and return to it between Working expressions.
- **Trigger logic** — Use existing signals and local timers. Avoid extra AI calls, content analysis, persistent tracking and dedicated backend logic. Skip gestures that would require complex detection.
- **Eureka** — Show the burst only when existing events clearly indicate a previously failing check passed or a problem was resolved. Skip routine successes or unclear outcomes.
- **Skeptical** — Use the second look when a tool fails and Octave keeps investigating or retries. Glance away, pause, then look back with both eyes slightly narrowed and a small tilt. Keep the fins in balance and ease back to center.
- **Overheating** — Use occasionally after ten minutes of continuous work. Let Octave close his eyes, curl his fins and shiver once. Let the peach warmth at the forehead expand and recede with each breath. Blend through coral and pink into the original violet fins. Preserve the face contrast at 48 px. After the shiver, let faint, translucent vapor rise, spread and fade without visible outlines. If work continues, ease into Standard working over about 1.35 seconds. Uncurl the fins, reopen the eyes and let the warmth fade as Octave settles. Fade the three dots in last. Give immediate priority to completion, stopping, failure or a request for input.
- **Needs input and failed** — Tilt toward a question mark for input. Use a frown and exclamation mark for failure. Preserve the app’s explicit status cues.
- **Hover** — Occasionally greet a lingering pointer while idle. Dip once, lean into several small back-and-forth movements of the raised fin, sway with each pass and recover together. For a longer wave, add time or passes before increasing the reach.
- **Scroll** — Short scrolls quietly reset inactivity. Sustained scrolling may prompt a brief downward glance while idle. Let it finish even if scrolling continues.

## Iterate quickly

Keep the reference unchanged. When making a prototype, use the selected Studio version or start from a copy of the bundled page. Both SVGs share one pose so the magnified view and sidebar stay in sync. Search for `show` for state transitions, `type` and `pose` for caret motion, `swim` and `balance` for fin and body coordination, and `wave` or `glance` for triggers.

Change one perceptible quality per comparison, such as anticipation, travel, rhythm or recovery. Preserve the other reactions. Include a replay control that skips the wait and a way to try the real trigger. Explain the change in ordinary language and identify the remaining choice.

C1 timing examples are adjustable. Hover waits 400 ms, then allows three passes over about two seconds, at most once per minute. A glance lasts 850 ms after about 900 ms of sustained scrolling, with a 30 second cooldown. The demo accelerates dozing, sleep and simulated replies. Keep those demo delays separate from product behavior.

## Check before sharing

- Watch at actual size, then inspect the enlarged version. Check for clipping, layout shifts, distortion and a visible smile.
- Type, move the caret backward, pause, then send during a wake-up or wave. Look for a jump or a stale timer restoring the wrong pose.
- Try brief and repeated hovers, continuous scrolling, a stopped reply, a failure and a request for input. Confirm that incidental movement never hides a more important state.
- Test reduced motion. Keep meaningful static cues legible, suppress decorative loops and skip the gesture when appropriate.
- State what you tested and flag any motion you could not inspect visually. Update this guide when the project adopts a new behavior. Keep unchosen experiments separate.
