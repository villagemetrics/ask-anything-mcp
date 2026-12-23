/** Throws, in words the assistant can act on, unless the value is a whole number in range. */
export function requireWholeNumber(name, value, min, max = Infinity) {
  if (Number.isInteger(value) && value >= min && value <= max) return;
  throw new Error(`Invalid ${name}. Must be a whole number ${max === Infinity ? `of at least ${min}` : `from ${min} to ${max}`}.`);
}

/**
 * One page of a list, and what tells the assistant whether there is more. nextOffset is given only
 * when there is a next page to ask for.
 *
 *   takePage(['a', 'b', 'c'], { limit: 2, offset: 0 });
 *   //   { items: ['a', 'b'], paging: { showing: 2, hasMore: true, nextOffset: 2 } }
 */
export function takePage(all, { limit, offset }) {
  const items = all.slice(offset, offset + limit);
  const hasMore = offset + items.length < all.length;
  return { items, paging: { showing: items.length, hasMore, ...(hasMore && { nextOffset: offset + items.length }) } };
}
