import { createContext, useContext, useState, useEffect, useMemo, useCallback } from 'react';
import { useEvacuationCenters } from '../lib/evacuationCenters.js';

const MobileCenterContext = createContext(null);

export const ASSIGNED_CENTER_KEY = 'vinzons_mobile_assigned_center';
export const ASSIGNED_CENTER_ID_KEY = 'vinzons_mobile_assigned_center_id';

export function MobileCenterProvider({ children }) {
  const [centerConsumerCount, setCenterConsumerCount] = useState(0);
  const { centers, refetch: refreshCenters } = useEvacuationCenters({
    enabled: centerConsumerCount > 0,
  });

  const [assignedCenter, setAssignedCenterState] = useState(() => {
    try {
      const savedCenter = localStorage.getItem(ASSIGNED_CENTER_KEY) || '';
      return savedCenter === 'All Centers' ? '' : savedCenter;
    } catch {
      return '';
    }
  });

  const [assignedCenterId, setAssignedCenterIdState] = useState(() => {
    try {
      if (localStorage.getItem(ASSIGNED_CENTER_KEY) === 'All Centers') return '';
      return localStorage.getItem(ASSIGNED_CENTER_ID_KEY) || '';
    } catch {
      return '';
    }
  });

  const [isCenterPickerOpen, setIsCenterPickerOpen] = useState(false);

  // Match the assigned center object from the loaded centers list
  const assignedCenterObj = useMemo(() => {
    if (!assignedCenter || assignedCenter === 'All Centers') return null;
    const idMatch = centers.find((center) => center.id === assignedCenterId);
    const displayNameMatches = centers.filter((center) => center.displayName === assignedCenter);
    if (displayNameMatches.length === 1) return displayNameMatches[0];
    if (idMatch && displayNameMatches.some((center) => center.id === idMatch.id)) return idMatch;
    if (displayNameMatches.length > 1) return displayNameMatches[0];

    const nameMatches = centers.filter((center) => center.name === assignedCenter);
    if (idMatch && nameMatches.some((center) => center.id === idMatch.id)) return idMatch;
    return nameMatches[0] || idMatch || null;
  }, [centers, assignedCenter, assignedCenterId]);

  // Keep ID in sync if we only had the name or vice versa
  useEffect(() => {
    if (assignedCenterObj && assignedCenterObj.id !== assignedCenterId) {
      setAssignedCenterIdState(assignedCenterObj.id);
      try {
        localStorage.setItem(ASSIGNED_CENTER_ID_KEY, assignedCenterObj.id);
      } catch (e) {
        console.warn('Storage write error:', e);
      }
    }
  }, [assignedCenterObj, assignedCenterId]);

  const setAssignedCenter = useCallback(
    (centerName, centerId = null) => {
      const val = centerName === 'All Centers' ? '' : centerName || '';
      setAssignedCenterState(val);
      try {
        if (val) {
          localStorage.setItem(ASSIGNED_CENTER_KEY, val);
        } else {
          localStorage.removeItem(ASSIGNED_CENTER_KEY);
        }
      } catch (e) {
        console.warn('Storage write error:', e);
      }

      let cid = val ? centerId : null;
      if (!cid && val) {
        const match = centers.find((center) => center.displayName === val) ||
          centers.find((center) => center.name === val);
        cid = match?.id || '';
      }

      setAssignedCenterIdState(cid || '');
      try {
        if (cid) {
          localStorage.setItem(ASSIGNED_CENTER_ID_KEY, cid);
        } else {
          localStorage.removeItem(ASSIGNED_CENTER_ID_KEY);
        }
      } catch (e) {
        console.warn('Storage write error:', e);
      }
    },
    [centers]
  );

  const openCenterPicker = useCallback(() => setIsCenterPickerOpen(true), []);
  const closeCenterPicker = useCallback(() => setIsCenterPickerOpen(false), []);
  const retainCenters = useCallback(
    () => setCenterConsumerCount((count) => count + 1),
    []
  );
  const releaseCenters = useCallback(
    () => setCenterConsumerCount((count) => Math.max(0, count - 1)),
    []
  );

  const hasSelectedCenter = Boolean(assignedCenter);

  return (
    <MobileCenterContext.Provider
      value={{
        centers,
        refreshCenters,
        assignedCenter,
        assignedCenterId,
        assignedCenterObj,
        hasSelectedCenter,
        setAssignedCenter,
        isCenterPickerOpen,
        openCenterPicker,
        closeCenterPicker,
        retainCenters,
        releaseCenters,
      }}
    >
      {children}
    </MobileCenterContext.Provider>
  );
}

export function useMobileCenter({ loadCenters = true } = {}) {
  const context = useContext(MobileCenterContext);
  if (!context) {
    throw new Error('useMobileCenter must be used within a MobileCenterProvider');
  }

  const { retainCenters, releaseCenters } = context;
  useEffect(() => {
    if (!loadCenters) return undefined;
    retainCenters();
    return releaseCenters;
  }, [loadCenters, retainCenters, releaseCenters]);

  return context;
}
