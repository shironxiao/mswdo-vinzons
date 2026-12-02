import { parseHouseholdWorkbooks } from '../lib/householdWorkbookPreview.js';

self.addEventListener('message', (event) => {
  try {
    const preview = parseHouseholdWorkbooks(event.data.files || []);
    self.postMessage({ preview });
  } catch (error) {
    self.postMessage({ error: error.message || 'Could not read the selected workbook.' });
  }
});
