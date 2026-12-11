// Property video upload for the admin Add / Edit property pages.
//
// The video goes up the moment it is picked, with a REAL progress bar, to
// POST /upload-property-video (admin-only, no size limit, stored exactly as
// uploaded — no compression). The server returns the stored path
// ("uploads/....mp4"); the page keeps that string and sends it as
// `existingVideo` when the form is saved, which /update-rent-property stores.
import axios from 'axios';
import { getAdminToken } from './adminBase';

const VIDEO_EXT = /\.(mp4|webm|ogg|ogv|mov|avi|mkv|m4v|3gp|3gpp|wmv|flv|mpeg|mpg|ts|mts)$/i;

export const isVideoFile = (file) => {
  if (!file) return false;
  const type = (file.type || '').toLowerCase();
  if (type.startsWith('video/')) return true;
  if (type.startsWith('image/')) return false;
  return VIDEO_EXT.test(file.name || '');
};

export const formatBytes = (bytes) => {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
};

export const uploadErrorText = (err) => {
  const status = err && err.response && err.response.status;
  const data = (err && err.response && err.response.data) || {};
  if (status === 401) return 'Your admin login has expired. Please log out, log in again and re-select the video.';
  if (status === 413) return 'The server refused the file size. Please tell the tech team.';
  if (data.error || data.message) return data.error || data.message;
  if (err && err.message === 'Network Error') return 'Network problem: the internet connection dropped during the upload. Please try again.';
  return (err && err.message) || 'Unknown error';
};

/**
 * Upload one video. Resolves to the stored path ("uploads/xxx.mp4").
 * onProgress(percent 0-100, loadedBytes, totalBytes)
 */
export async function uploadPropertyVideo(file, { rentId, onProgress } = {}) {
  // No admin token = an old session from before the 3 Dec login lock. Stop
  // here with a clear message: a 401 would make the global interceptor reload
  // the page and the half-filled property form would be lost.
  if (!getAdminToken()) {
    const e = new Error('Please log out and log in again once, then select the video. (Your login is from before the security update.)');
    e.noToken = true;
    throw e;
  }
  const fd = new FormData();
  // rentId must come BEFORE the file so the server can use it in the file name.
  if (rentId) fd.append('rentId', String(rentId));
  fd.append('video', file);

  const res = await axios.post(`${process.env.REACT_APP_API_URL}/upload-property-video`, fd, {
    timeout: 0, // no client-side time limit for big videos
    onUploadProgress: (e) => {
      if (!onProgress) return;
      const total = e.total || file.size || 0;
      const pct = total ? Math.round((e.loaded * 100) / total) : 0;
      // Hold at 99% until the server confirms the file is saved.
      onProgress(Math.min(99, pct), e.loaded, total);
    },
  });

  const stored = res && res.data && res.data.path;
  if (!stored) throw new Error('The server did not confirm the video. Please try again.');
  if (onProgress) onProgress(100, file.size, file.size);
  return stored;
}
