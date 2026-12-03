import { useCallback, useRef, useState } from 'react';

const PULL_THRESHOLD_PX = 72;

export function useMobilePullToRefresh(onRefresh) {
  const pullStartRef = useRef(null);
  const refreshInProgressRef = useRef(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const refresh = useCallback(async () => {
    if (refreshInProgressRef.current) return;
    refreshInProgressRef.current = true;
    setIsRefreshing(true);
    try {
      await onRefresh();
    } catch (error) {
      console.warn('Mobile pull-to-refresh failed:', error);
    } finally {
      refreshInProgressRef.current = false;
      setIsRefreshing(false);
    }
  }, [onRefresh]);

  const onTouchStart = useCallback((event) => {
    if (
      refreshInProgressRef.current ||
      event.target.closest?.('button, input, textarea, select, [role="button"], .vin-mob-sheet-overlay, .vin-room-result-overlay')
    ) {
      pullStartRef.current = null;
      return;
    }

    const scrollContainer = event.currentTarget.closest('.vin-mobile-content');
    const touch = event.touches[0];
    if (!scrollContainer || scrollContainer.scrollTop > 0 || !touch) {
      pullStartRef.current = null;
      return;
    }
    pullStartRef.current = { x: touch.clientX, y: touch.clientY };
  }, []);

  const onTouchEnd = useCallback((event) => {
    const start = pullStartRef.current;
    pullStartRef.current = null;
    if (!start || refreshInProgressRef.current) return;

    const touch = event.changedTouches[0];
    const scrollContainer = event.currentTarget.closest('.vin-mobile-content');
    if (!touch || !scrollContainer || scrollContainer.scrollTop > 0) return;

    const deltaY = touch.clientY - start.y;
    const deltaX = touch.clientX - start.x;
    if (deltaY >= PULL_THRESHOLD_PX && deltaY > Math.abs(deltaX) * 1.25) {
      void refresh();
    }
  }, [refresh]);

  const pullToRefreshProps = {
    onTouchStart,
    onTouchEnd,
    onTouchCancel: () => { pullStartRef.current = null; },
  };

  return { isRefreshing, pullToRefreshProps };
}
