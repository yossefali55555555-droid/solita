import { EmptyState, ErrorState, LoadingState } from './States.jsx';

/**
 * What a list shows instead of its rows: loading, the error, or `empty`.
 * null = there are rows, so: {listState({ ... }) ?? (<table>…</table>)}. A function and not a
 * component, so the rows are not built before the data is there.
 */
export function listState({ data, error, loading, reload, empty }) {
  if (loading && !data) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  return data.items.length ? null : empty;
}
