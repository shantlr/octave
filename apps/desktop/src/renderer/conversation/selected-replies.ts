import { returnToDraft } from "@octave/contracts";

/** In the order in which the reply offers them. Those from an earlier reply come first. */
export function toggleReply(selected: readonly string[], choices: readonly string[], label: string) {
  if (selected.includes(label)) return selected.filter((item) => item !== label);
  return [...selected.filter((item) => !choices.includes(item)), ...choices.filter((item) => item === label || selected.includes(item))];
}

/** The replies as sentences, and then what the person wrote. */
export function withReplies(labels: readonly string[], text: string) {
  const sentences = labels.map((label, index) => (index === labels.length - 1 || /[.!?…。！？]$/u.test(label) ? label : `${label}.`));
  return labels.length === 0 ? text : returnToDraft(sentences.join(" "), text);
}
