/** One word of a question, for places that have no room for all of it. */
export function topicOf(question: string) {
  const words = question.match(/[\p{L}\p{N}]+/gu) ?? [];
  const word = words.find(w => w.length > 3 && !/^(should|would|could|what|when|where|which|does|will|have|happens|chooses|picks|with|this|that|from|about|their|they|only|also)$/i.test(w)) ?? words.at(-1) ?? question;
  return word.charAt(0).toUpperCase() + word.slice(1, 25);
}
