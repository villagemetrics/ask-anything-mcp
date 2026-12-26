/**
 * Answers small enough for an assistant to take whole. Claude Code's own limit is above this, so an
 * answer that keeps to it is never cut by the reader.
 */
export const MAX_ANSWER_CHARACTERS = 45_000;

/**
 * As many items as fit in one answer, from the first, and never part of one.
 *
 *   const { answer, taken } = fillPage(items, shown => ({ total: 63, entries: shown }));
 *   //   answer: JSON with no spaces or line breaks
 *
 * @param {Array} items
 * @param {Function} answerWith - the whole answer for the items shown
 * @returns {{answer: string, taken: number}} `taken` is 0 when not even the first one fits
 */
export function fillPage(items, answerWith) {
  let taken = items.length;
  let answer = JSON.stringify(answerWith(items));
  while (answer.length >= MAX_ANSWER_CHARACTERS && taken > 0) {
    // Drop what is over, by the items' own sizes, then check the real answer again.
    let over = answer.length - MAX_ANSWER_CHARACTERS + 1;
    while (over > 0 && taken > 0) over -= JSON.stringify(items[--taken]).length + 1;
    answer = JSON.stringify(answerWith(items.slice(0, taken)));
  }
  return { answer, taken };
}
