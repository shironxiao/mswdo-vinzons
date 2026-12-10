import { useCallback, useMemo, useState } from 'react';

const ADMIN_LAST_CENTER_KEY = 'vinzons_admin_last_selected_center_id';
const ALL_CENTERS = 'All Centers';
const DEFAULT_CENTER_LABEL = 'VPHS';

function getCenterLabel(center) {
  return center.displayName || center.name || '';
}

function isDefaultCenter(center) {
  return [getCenterLabel(center), center.name].some((label) => {
    const normalized = String(label || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    return normalized.includes('vphs') || normalized.includes('vinzonspilothighschool');
  });
}

function readLastCenterId() {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(ADMIN_LAST_CENTER_KEY) || '';
  } catch (error) {
    console.warn('Could not read the last selected admin center:', error);
    return '';
  }
}

export function useAdminCenterFilter(centers = [], {
  valueAsId = false,
  defaultAll = false,
  requireSelection = false,
} = {}) {
  const [selection, setSelection] = useState(null);
  const [lastCenterId, setLastCenterId] = useState(readLastCenterId);
  const sortedCenters = useMemo(
    () => [...centers].sort((left, right) =>
      getCenterLabel(left).localeCompare(
        getCenterLabel(right),
        undefined,
        { sensitivity: 'base', numeric: true }
      )
    ),
    [centers]
  );
  const defaultCenter = sortedCenters.find(isDefaultCenter) ||
    sortedCenters.find((center) => center.id === lastCenterId) ||
    sortedCenters.find((center) => getCenterLabel(center).trim().toLowerCase() === DEFAULT_CENTER_LABEL.toLowerCase()) ||
    sortedCenters[0] ||
    null;
  const selectedCenter = selection && selection !== ALL_CENTERS
    ? centers.find((center) =>
      center.id === selection ||
      getCenterLabel(center) === selection ||
      center.name === selection
    )
    : null;
  const defaultFilterCenter = requireSelection
    ? ''
    : defaultAll || !defaultCenter
    ? ALL_CENTERS
    : valueAsId
      ? defaultCenter.id
      : getCenterLabel(defaultCenter);
  const filterCenter = selection === ALL_CENTERS
    ? ALL_CENTERS
    : selectedCenter
      ? (valueAsId ? selectedCenter.id : getCenterLabel(selectedCenter))
      : selection && !centers.length
        ? selection
        : defaultFilterCenter;

  const setFilterCenter = useCallback((value) => {
    if (value === ALL_CENTERS) {
      setSelection(ALL_CENTERS);
      return;
    }

    const center = centers.find((item) =>
      item.id === value ||
      getCenterLabel(item) === value ||
      item.name === value
    );
    if (!center?.id) {
      setSelection(value);
      return;
    }

    setSelection(center.id);
    setLastCenterId(center.id);
    try {
      window.localStorage.setItem(ADMIN_LAST_CENTER_KEY, center.id);
    } catch (error) {
      console.warn('Could not save the last selected admin center:', error);
    }
  }, [centers]);

  return { filterCenter, setFilterCenter, defaultFilterCenter };
}
