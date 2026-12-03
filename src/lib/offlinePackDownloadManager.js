import {
  downloadCenterOfflinePack,
  getCenterHouseholdLatestUpdatedAt,
  getCenterOfflinePacks,
} from './syncService.js';
import { supabaseProjectStorageKey } from './supabase.js';
import { isOnline } from './offlineDb.js';
import { fetchBarangayEvacuationAssignments } from './barangayEvacuationAssignments.js';

const STORAGE_KEY = supabaseProjectStorageKey('mswdo_offline_pack_download_job');
const listeners = new Set();
let activePromise = null;

function readStoredJob() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (stored?.status === 'running') {
      return {
        ...stored,
        status: 'interrupted',
        label: 'Download stopped when the app was closed. Start again to continue.',
        finishedAt: new Date().toISOString(),
      };
    }
    return stored || { status: 'idle' };
  } catch {
    return { status: 'idle' };
  }
}

let jobState = readStoredJob();

function publishJob(patch) {
  const previousJob = jobState;
  jobState = { ...jobState, ...patch, updatedAt: new Date().toISOString() };
  const shouldPersist = jobState.status !== previousJob.status ||
    jobState.percent !== previousJob.percent ||
    jobState.completed !== previousJob.completed ||
    jobState.finishedAt !== previousJob.finishedAt;
  if (shouldPersist) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(jobState));
    } catch (error) {
      console.warn('Could not persist offline download progress:', error);
    }
  }
  listeners.forEach((listener) => listener());
}

export function getOfflinePackDownloadJob() {
  return jobState;
}

export function subscribeToOfflinePackDownloadJob(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isOfflinePackDownloadRunning() {
  return Boolean(activePromise);
}

export function startDownloadAllCenterPacks(centers) {
  if (activePromise) return activePromise;

  const validCenters = (Array.isArray(centers) ? centers : []).filter((center) => center?.id);
  if (!validCenters.length) {
    publishJob({
      status: 'failed',
      message: 'No evacuation centers are available to download.',
      failures: [],
      finishedAt: new Date().toISOString(),
    });
    return Promise.resolve(jobState);
  }

  const startedAt = new Date().toISOString();
  publishJob({
    status: 'running',
    startedAt,
    finishedAt: null,
    total: validCenters.length,
    completed: 0,
    percent: 0,
    currentCenterId: null,
    label: 'Preparing center downloads...',
    message: '',
    failures: [],
    skipped: 0,
  });

  const task = (async () => {
    const failures = [];
    let skipped = 0;

    try {
      if (!isOnline()) throw new Error('Connect to WiFi or mobile data to download offline center data.');

      const packs = await getCenterOfflinePacks();
      const assignments = await fetchBarangayEvacuationAssignments();

      for (let index = 0; index < validCenters.length; index += 1) {
        const center = validCenters[index];
        const centerName = center.displayName || center.name || 'Evacuation Center';
        publishJob({
          currentCenterId: center.id,
          label: `Checking ${centerName} (${index + 1} of ${validCenters.length})...`,
          percent: Math.round((index / validCenters.length) * 100),
        });

        if (!isOnline()) {
          failures.push(...validCenters.slice(index).map((item) => item.displayName || item.name || 'Evacuation Center'));
          publishJob({
            status: 'partial',
            completed: validCenters.length,
            percent: 100,
            currentCenterId: null,
            failures,
            skipped,
            finishedAt: new Date().toISOString(),
            message: `Download paused because the device went offline. ${failures.length} center(s) still need data.`,
          });
          return jobState;
        }

        const pack = packs[center.id];
        let isCurrent = false;
        if (pack) {
          try {
            const latestCloudUpdate = await getCenterHouseholdLatestUpdatedAt(center.id, validCenters, assignments);
            const downloadedUpdate = pack.latestHouseholdUpdatedAt;
            isCurrent = downloadedUpdate
              ? Boolean(latestCloudUpdate) && new Date(latestCloudUpdate) <= new Date(downloadedUpdate)
              : !latestCloudUpdate && Number(pack.householdCount) === 0;
          } catch (error) {
            console.warn(`Could not check whether ${centerName} offline data is current:`, error);
          }
        }

        if (isCurrent) {
          skipped += 1;
          publishJob({
            completed: index + 1,
            skipped,
            percent: Math.round(((index + 1) / validCenters.length) * 100),
            label: `${centerName} is already up to date.`,
          });
          continue;
        }

        try {
          await downloadCenterOfflinePack(center.id, validCenters, (progress) => {
            const percent = Math.round(((index + progress.percent / 100) / validCenters.length) * 100);
            publishJob({
              percent,
              label: `${centerName} (${index + 1} of ${validCenters.length}): ${progress.label}`,
            });
          });
        } catch (error) {
          console.error(`Could not download offline data for ${centerName}:`, error);
          failures.push(centerName);
        }

        publishJob({
          completed: index + 1,
          skipped,
          percent: Math.round(((index + 1) / validCenters.length) * 100),
        });
      }

      const status = failures.length ? 'partial' : 'complete';
      publishJob({
        status,
        currentCenterId: null,
        failures,
        skipped,
        finishedAt: new Date().toISOString(),
        message: failures.length
          ? `Downloaded or updated ${validCenters.length - skipped - failures.length} center(s). ${skipped} were already current. Failed: ${failures.join(', ')}.`
          : skipped === validCenters.length
            ? 'All center households are already downloaded and up to date.'
            : `Offline household data is ready for all ${validCenters.length} centers. ${skipped} current center pack(s) did not need re-downloading.`,
      });
      return jobState;
    } catch (error) {
      publishJob({
        status: 'failed',
        currentCenterId: null,
        finishedAt: new Date().toISOString(),
        message: error?.message || 'Could not download offline center data.',
      });
      return jobState;
    }
  })();

  activePromise = task.finally(() => {
    activePromise = null;
  });
  return activePromise;
}
