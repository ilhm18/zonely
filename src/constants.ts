export interface AvatarPreset {
  id: string;
  label: string;
  emoji: string;
  color: string;
}

export const AVATAR_PRESETS: AvatarPreset[] = [
  { id: 'astronaut', label: 'Penjelajah', emoji: '🦊', color: '#4F46E5' },
  { id: 'cat', label: 'Kucing Kota', emoji: '🐱', color: '#0D9488' },
  { id: 'rocket', label: 'Pelari Cepat', emoji: '⚡', color: '#E11D48' },
  { id: 'panda', label: 'Panda Santai', emoji: '🐼', color: '#2563EB' },
  { id: 'koala', label: 'Koala Senja', emoji: '🐨', color: '#D97706' },
  { id: 'owl', label: 'Burung Hantu', emoji: '🦉', color: '#7C3AED' },
];

export interface QuickReactionPreset {
  emoji: string;
  label: string;
}

export const REACTION_PRESETS: QuickReactionPreset[] = [
  { emoji: '👋', label: 'Menyapa!' },
  { emoji: '⚡', label: 'Lagi OTW!' },
  { emoji: '📍', label: 'Lagi di mana?' },
  { emoji: '☕', label: 'Ngopi yuk!' },
  { emoji: '🍕', label: 'Cari makan!' },
  { emoji: '🚨', label: 'Jemput dong!' },
];

export function getDisplayName(name: string | undefined | null): string {
  const trimmed = (name || '').trim();
  return trimmed.length > 0 ? trimmed : 'Pengguna';
}

export function normalizeUsername(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_.]/g, '')
    .slice(0, 20);
}

// Legacy random names from earlier versions so they cleanly reset to empty default
const LEGACY_GENERATED_PATTERN =
  /^(Kancil|Elang|Panda|Rubah|Lumba|Koala) (Cepat|Santai|Senja|Ceria|Gesit|Setia)$/;

export function isLegacyAutoNickname(name: string): boolean {
  return LEGACY_GENERATED_PATTERN.test(name.trim());
}

export function mapPlaceTypesToIndonesianStatus(
  types: string[],
  displayName?: string
): { statusText: string; placeName: string | null } {
  const typeSet = new Set((types || []).map((t) => t.toLowerCase()));
  const cleanName = displayName ? displayName.trim() : null;

  if (
    typeSet.has('cafe') ||
    typeSet.has('coffee_shop') ||
    typeSet.has('tea_house') ||
    typeSet.has('bakery') ||
    typeSet.has('cat_cafe') ||
    typeSet.has('dog_cafe')
  ) {
    return { statusText: 'Lagi di cafe', placeName: cleanName };
  }

  if (
    typeSet.has('restaurant') ||
    typeSet.has('fast_food_restaurant') ||
    typeSet.has('meal_takeaway') ||
    typeSet.has('food_court') ||
    typeSet.has('indonesian_restaurant') ||
    typeSet.has('ramen_restaurant') ||
    typeSet.has('pizza_restaurant') ||
    typeSet.has('seafood_restaurant') ||
    typeSet.has('steak_house') ||
    typeSet.has('sushi_restaurant') ||
    typeSet.has('bar')
  ) {
    return { statusText: 'Lagi di tempat makan', placeName: cleanName };
  }

  if (
    typeSet.has('shopping_mall') ||
    typeSet.has('department_store') ||
    typeSet.has('supermarket') ||
    typeSet.has('grocery_store') ||
    typeSet.has('convenience_store') ||
    typeSet.has('market')
  ) {
    return { statusText: 'Lagi belanja / di mall', placeName: cleanName };
  }

  if (
    typeSet.has('school') ||
    typeSet.has('university') ||
    typeSet.has('primary_school') ||
    typeSet.has('secondary_school') ||
    typeSet.has('library')
  ) {
    return { statusText: 'Lagi di sekolah / kampus', placeName: cleanName };
  }

  if (
    typeSet.has('hospital') ||
    typeSet.has('doctor') ||
    typeSet.has('pharmacy') ||
    typeSet.has('dental_clinic') ||
    typeSet.has('medical_lab')
  ) {
    return { statusText: 'Lagi di fasilitas kesehatan', placeName: cleanName };
  }

  if (
    typeSet.has('mosque') ||
    typeSet.has('church') ||
    typeSet.has('hindu_temple') ||
    typeSet.has('buddhist_temple') ||
    typeSet.has('place_of_worship')
  ) {
    return { statusText: 'Lagi di tempat ibadah', placeName: cleanName };
  }

  if (
    typeSet.has('gym') ||
    typeSet.has('fitness_center') ||
    typeSet.has('sports_club') ||
    typeSet.has('stadium') ||
    typeSet.has('swimming_pool')
  ) {
    return { statusText: 'Lagi olahraga', placeName: cleanName };
  }

  if (
    typeSet.has('park') ||
    typeSet.has('amusement_park') ||
    typeSet.has('tourist_attraction') ||
    typeSet.has('museum') ||
    typeSet.has('movie_theater')
  ) {
    return { statusText: 'Lagi rekreasi / hangout', placeName: cleanName };
  }

  if (
    typeSet.has('train_station') ||
    typeSet.has('subway_station') ||
    typeSet.has('transit_station') ||
    typeSet.has('bus_station') ||
    typeSet.has('airport')
  ) {
    return { statusText: 'Di stasiun / terminal', placeName: cleanName };
  }

  if (
    typeSet.has('hotel') ||
    typeSet.has('lodging') ||
    typeSet.has('resort_hotel') ||
    typeSet.has('guest_house')
  ) {
    return { statusText: 'Lagi di hotel / penginapan', placeName: cleanName };
  }

  if (
    typeSet.has('corporate_office') ||
    typeSet.has('bank') ||
    typeSet.has('coworking_space') ||
    typeSet.has('government_office') ||
    typeSet.has('local_government_office')
  ) {
    return { statusText: 'Lagi di kantor', placeName: cleanName };
  }

  if (
    typeSet.has('gas_station') ||
    typeSet.has('electric_vehicle_charging_station') ||
    typeSet.has('car_repair')
  ) {
    return { statusText: 'Singgah di SPBU / bengkel', placeName: cleanName };
  }

  if (
    typeSet.has('apartment_building') ||
    typeSet.has('condominium_complex') ||
    typeSet.has('housing_complex')
  ) {
    return { statusText: 'Lagi di rumah', placeName: cleanName };
  }

  if (cleanName) {
    return { statusText: `Di ${cleanName}`, placeName: cleanName };
  }

  return { statusText: 'Lagi di rumah', placeName: null };
}

/**
 * Compresses and center-crops a user-selected image file into a crisp 160x160 JPEG Data URL
 * so it can be stored per-device in localStorage and synced live over WebSockets.
 */
export function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Format gambar tidak didukung.'));
      img.onload = () => {
        const size = 160;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas tidak tersedia.'));
          return;
        }
        const minDim = Math.min(img.width, img.height);
        const sx = (img.width - minDim) / 2;
        const sy = (img.height - minDim) / 2;
        ctx.drawImage(img, sx, sy, minDim, minDim, 0, 0, size, size);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        resolve(dataUrl);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function calculateDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function formatDistance(meters: number): string {
  if (meters < 50) return 'Di dekatmu (<50 m)';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 15) return 'Baru saja';
  if (diffSec < 60) return `${diffSec} dtk lalu`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} mnt lalu`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr} jam lalu`;
}

export function buildGoogleMapsDirectionsUrl(
  originLat: number,
  originLng: number,
  destLat: number,
  destLng: number,
  mode: 'DRIVING' | 'WALKING' = 'DRIVING'
): string {
  const travelmode = mode === 'WALKING' ? 'walking' : 'driving';
  const params = new URLSearchParams({
    api: '1',
    origin: `${originLat},${originLng}`,
    destination: `${destLat},${destLng}`,
    travelmode,
  });
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}
