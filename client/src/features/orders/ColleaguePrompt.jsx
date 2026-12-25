import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Modal } from '../../components/ui.jsx';
import { setColleagueHandler } from '../../services/api.js';
import { colleagueOrders } from './followUp.js';

/**
 * «الطلب ده مع (الاسم)، تكمل؟». Mounted once for the whole app, like the
 * identity check: when the server answers COLLEAGUE_ORDER this asks, and on
 * «كمّل» the original request is sent again. It never blocks the edit.
 */
export function ColleaguePrompt() {
  const [request, setRequest] = useState(null); // { details, resolve }
  const waiting = useRef(null);

  useEffect(() => {
    setColleagueHandler(
      (details) =>
        new Promise((resolve) => {
          if (waiting.current) return resolve(false); // one question at a time
          waiting.current = { details, resolve };
          setRequest(waiting.current);
        }),
    );
    return () => setColleagueHandler(null);
  }, []);

  const finish = useCallback((ok) => {
    waiting.current?.resolve(ok);
    waiting.current = null;
    setRequest(null);
  }, []);

  if (!request) return null;
  const { orders = [], selected = 1, tellsManager } = request.details;
  const many = selected > 1;

  return (
    <Modal
      open
      size="sm"
      title={many ? `${orders.length} من الطلبات دي مع زملاء، تكمل؟` : `الطلب ده مع ${orders[0]?.owner}، تكمل؟`}
      onClose={() => finish(false)}
      footer={
        <>
          <Button variant="secondary" onClick={() => finish(false)}>إلغاء</Button>
          <Button onClick={() => finish(true)}>كمّل</Button>
        </>
      }
    >
      {many && <p>{colleagueOrders(orders)}</p>}
      {tellsManager ? (
        <p className="muted">ملحوظة: لو عملت تعديل، هيوصل للمدير إنك عدلت في {many ? 'الطلبات دي' : 'الطلب ده'}.</p>
      ) : (
        <p className="muted">{many ? 'كل زميل هيوصله تنبيه بالتعديل على طلباته.' : `${orders[0]?.owner} هيوصله تنبيه بالتعديل.`}</p>
      )}
    </Modal>
  );
}
