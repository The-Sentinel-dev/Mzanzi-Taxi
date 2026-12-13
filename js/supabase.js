import { SUPABASE_ANON_KEY, SUPABASE_URL } from "./config.js";

export const isSupabaseConfigured =
  !SUPABASE_URL.includes("[YOUR_") &&
  !SUPABASE_ANON_KEY.includes("[YOUR_");

export let supabase = null;

export function initializeSupabase() {
  if (!isSupabaseConfigured) return null;
  if (supabase) return supabase;

  if (!window.supabase?.createClient) {
    throw new Error("The Supabase client did not load from its CDN. Check your internet connection and refresh.");
  }

  supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  return supabase;
}

export function requireSupabase() {
  if (!supabase && isSupabaseConfigured) initializeSupabase();
  if (!supabase) {
    throw new Error("Add your Supabase URL and anon key in js/config.js first.");
  }
  return supabase;
}

export async function callRpc(name, parameters = {}) {
  const client = requireSupabase();
  const { data, error } = await client.rpc(name, parameters);
  if (error) throw error;
  return data;
}

export function formatRand(value) {
  const amount = Number(value ?? 0);
  return `R${amount.toFixed(2)}`;
}

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => {
    const replacements = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return replacements[character];
  });
}

export function showMessage(element, message, isError = false) {
  if (!element) return;
  element.textContent = message || "";
  element.classList.toggle("error", Boolean(isError && message));
}

export function errorMessage(error) {
  if (error?.message) return error.message;
  return "Something went wrong. Please try again.";
}

// Polling keeps this static demo simple. Supabase Realtime could replace this
// helper later if the association wants push updates instead of 4-second reads.
export function startPolling(task, intervalMs = 4000) {
  let running = false;
  const timer = window.setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await task();
    } finally {
      running = false;
    }
  }, intervalMs);

  return () => window.clearInterval(timer);
}

export function geolocationError(error) {
  if (error?.code === 1) {
    return "Location permission was denied. Allow location access in your browser settings to use this feature.";
  }
  if (error?.code === 2) {
    return "Your phone could not find a location. Move to a place with a clearer signal and try again.";
  }
  if (error?.code === 3) {
    return "Finding your location took too long. Please try again.";
  }
  return "Location is not available on this device.";
}

export function getCurrentPosition(options) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("This browser does not support location."));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });
}

export function distanceMeters(first, second) {
  const earthRadius = 6371000;
  const toRadians = (degrees) => (degrees * Math.PI) / 180;
  const latitudeDifference = toRadians(second.lat - first.lat);
  const longitudeDifference = toRadians(second.lng - first.lng);
  const a =
    Math.sin(latitudeDifference / 2) ** 2 +
    Math.cos(toRadians(first.lat)) *
      Math.cos(toRadians(second.lat)) *
      Math.sin(longitudeDifference / 2) ** 2;
  return earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
