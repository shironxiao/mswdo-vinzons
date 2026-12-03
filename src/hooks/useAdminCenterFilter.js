import { useCallback, useMemo, useState } from 'react';

const ADMIN_LAST_CENTER_KEY = 'vinzons_admin_last_selected_center_id';
const ALL_CENTERS = 'All Centers';
const DEFAULT_CENTER_LABEL = 'Adorno Fathers Center';

function getCenterLabel(center) {
  return center.displayName || center.name || '';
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

export function useAdminCenterFilter(centers = [], { valueAsId = false } = {}) {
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
  const defaultCenter = sortedCenters.find((center) => center.id === lastCenterId) ||
    sortedCenters.find((center) => (
      [getCenterLabel(center), center.name]
        .some((label) => label?.trim().toLowerCase() === DEFAULT_CENTER_LABEL.toLowerCase())
    )) ||
    sortedCenters[0] ||
    null;
  const selectedCenter = selection && selection !== ALL_CENTERS
    ? centers.find((center) =>
      center.id === selection ||
      getCenterLabel(center) === selection ||
      center.name === selection
    )
    : null;
  const defaultFilterCenter = defaultCenter
    ? (valueAsId ? defaultCenter.id : getCenterLabel(defaultCenter))
    : ALL_CENTERS;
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
