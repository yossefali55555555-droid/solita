/** The address with one filter changed (an empty value removes it). Any filter but the page starts from the first page. */
export function withParam(params, key, value) {
  const next = new URLSearchParams(params);
  if (value) next.set(key, value);
  else next.delete(key);
  if (key !== 'page') next.delete('page');
  return next;
}
