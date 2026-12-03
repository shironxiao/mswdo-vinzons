import { useCallback, useContext, useEffect, useRef } from 'react';
import { AdminRefreshContext } from '../context/AdminRefreshContext.js';

export function useRegisterAdminRefresh(refreshHandler) {
  const registerRefresh = useContext(AdminRefreshContext);
  const refreshHandlerRef = useRef(refreshHandler);
  const registeredHandler = useCallback(
    () => refreshHandlerRef.current(),
    []
  );

  useEffect(() => {
    refreshHandlerRef.current = refreshHandler;
  }, [refreshHandler]);

  useEffect(() => {
    if (!registerRefresh) return undefined;
    return registerRefresh(registeredHandler);
  }, [registerRefresh, registeredHandler]);
}
