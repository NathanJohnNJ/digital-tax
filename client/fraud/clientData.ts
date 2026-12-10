'use client';

const getScreenDetails = async () => {
  const width = window.screen.width;
  const height = window.screen.height;
  const scalingFactor = window.devicePixelRatio?.toString();
  const colourDepth = window.screen.colorDepth;

  return {
    width,
    height,
    scalingFactor,
    colourDepth
  };
};

function generateUUID(): string {
  // RFC4122 v4 UUID
  return crypto.randomUUID
  ? 
  crypto.randomUUID()
  : 
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

const getDeviceID = async () => {
  const DEVICE_ID_KEY = 'gov-client-device-id';
  if (typeof window === 'undefined') return;
  let existing = window.localStorage.getItem(DEVICE_ID_KEY);
  if (!existing) {
    existing = generateUUID();
    window.localStorage.setItem(DEVICE_ID_KEY, existing);
  }
  return existing;
}

export function getDeviceUtcOffset(date = new Date()) {
  // getTimezoneOffset is UTC minus local time, including local daylight saving.
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes < 0 ? '-' : '+';
  const hh = String(Math.floor(Math.abs(offsetMinutes) / 60)).padStart(2, '0');
  const mm = String(Math.abs(offsetMinutes) % 60).padStart(2, '0');
  return `UTC${sign}${hh}:${mm}`;
}

export async function buildClientPayload(){
  const deviceID = await getDeviceID();
  const screenDetails = await getScreenDetails();

  const userAgent = navigator.userAgent;
  const timezone = getDeviceUtcOffset();
  const windowSize = `width=${window.innerWidth}&height=${window.innerHeight}`;
  return {
    connectionMethod: 'WEB_APP_VIA_SERVER',
    browserUserAgent: userAgent,
    deviceID,
    screens: `width=${screenDetails.width}&height=${screenDetails.height}&scaling-factor=${screenDetails.scalingFactor}&colour-depth=${screenDetails.colourDepth}`,
    timezone,
    windowSize
  };
}