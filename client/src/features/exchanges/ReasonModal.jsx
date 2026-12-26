import { useState } from 'react';
import { Button, Field, Modal } from '../../components/ui.jsx';

/** Refuse or cancel, with a reason. */
export function ReasonModal({ title, label, hint, rows = 2, confirmLabel, busy, onClose, onConfirm }) {
  const [reason, setReason] = useState('');
  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>رجوع</Button>
          <Button variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={() => onConfirm(reason.trim())}>{confirmLabel}</Button>
        </>
      }
    >
      <Field label={label} required hint={hint}>
        {(id) => <textarea id={id} className="input" rows={rows} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
    </Modal>
  );
}
