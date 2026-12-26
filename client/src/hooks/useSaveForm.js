import { useState } from 'react';
import { useToast } from '../components/Toast.jsx';
import { api } from '../services/api.js';
import { useAction } from './useAsync.js';

/** Save a settings form; `issues` = what the server refused, field by field. */
export function useSaveForm(url, form, { success, reload }) {
  const toast = useToast();
  const [issues, setIssues] = useState([]);
  const [save, saving] = useAction(async () => {
    setIssues([]);
    try {
      await api.patch(url, form);
      toast.success(success);
      reload({ silent: true });
    } catch (err) {
      setIssues(err.details || []);
      toast.error(err.message);
    }
  });
  return { save, saving, issues };
}
