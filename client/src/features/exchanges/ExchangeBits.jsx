import { Badge } from '../../components/ui.jsx';
import { differenceText, KIND_LABELS, REQUEST_STATUS_LABELS, REQUEST_STATUS_TONES, STATUS_LABELS, STATUS_TONES, shoeText } from './exchangeUi.js';

export function ExchangeStatusBadge({ status }) {
  return <Badge tone={STATUS_TONES[status] || 'neutral'}>{STATUS_LABELS[status] || status}</Badge>;
}

export function RequestStatusBadge({ status }) {
  return <Badge tone={REQUEST_STATUS_TONES[status] || 'neutral'}>{REQUEST_STATUS_LABELS[status] || status}</Badge>;
}

export function ExchangeKindBadge({ kind }) {
  return <Badge tone={kind === 'return' ? 'danger' : 'indigo'}>{KIND_LABELS[kind] || kind}</Badge>;
}

/** Old shoe → new shoe, one line per pair. */
export function PairLines({ pairs }) {
  return (
    <ul className="simple-list small">
      {pairs.map((p) => (
        <li key={p.n || p.ref}>
          <div>يرجع: {shoeText(p.old)}</div>
          {p.fresh?.name && (
            <div>
              <strong>يستلم: {shoeText(p.fresh)}</strong>
              {p.difference ? <span className="muted"> ({differenceText(p.difference)})</span> : null}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
