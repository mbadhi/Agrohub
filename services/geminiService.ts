type LocationResult = { country: string; currencyCode: string; currencySymbol: string; regionName: string };
type PriceResult = { suggestedPrice: string; reasoning: string; trends: string };
type WeatherResult = { outlook: string; advice: string[]; riskLevel: string };

async function callAi<T>(route: string, payload: Record<string, unknown>): Promise<T> {
  const response = await fetch(route, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(`AI service request failed (${response.status})`);
  return response.json() as Promise<T>;
}

/** Resolve coordinates to regional currency information; preserve the existing offline fallback. */
export async function resolveLocation(lat: number, lng: number): Promise<LocationResult> {
  const fallback: LocationResult = { country: 'Uganda', currencyCode: 'UGX', currencySymbol: 'USh', regionName: 'Kampala' };
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return fallback;

  const cacheKey = `agrohub_loc_v2_${Math.round(lat * 10)}_${Math.round(lng * 10)}`;
  try {
    const cached = localStorage.getItem(cacheKey);
    if (cached) {
      const value = JSON.parse(cached) as Partial<LocationResult>;
      if (typeof value.country === 'string' && typeof value.currencyCode === 'string'
        && typeof value.currencySymbol === 'string' && typeof value.regionName === 'string') {
        return value as LocationResult;
      }
      localStorage.removeItem(cacheKey);
    }
  } catch {
    // Storage can be unavailable; proceed with the server request and fallback.
  }

  try {
    const result = await callAi<LocationResult>('/api/ai/location', { lat, lng });
    try { localStorage.setItem(cacheKey, JSON.stringify(result)); } catch { /* Cache is optional. */ }
    return result;
  } catch (error) {
    console.warn('Location resolution unavailable; using local fallback.', error);
    return fallback;
  }
}

export async function getPriceSuggestion(cropName: string, region: string, currency: string): Promise<PriceResult> {
  return callAi<PriceResult>('/api/ai/price', { cropName, region, currency });
}

export async function getWeatherAdvice(location: string): Promise<WeatherResult> {
  return callAi<WeatherResult>('/api/ai/weather', { location });
}
