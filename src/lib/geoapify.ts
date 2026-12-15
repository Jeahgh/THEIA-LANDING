export type LocationSuggestion = {
  id: string;
  label: string;
  address?: string;
  countryCode?: string;
  region?: string;
  city?: string;
  district?: string;
  municipality?: string;
};

function component(value: unknown, maxLength = 100) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

export function readLocationSuggestions(payload: unknown): LocationSuggestion[] {
  if (!payload || typeof payload !== 'object' || !('results' in payload) || !Array.isArray(payload.results)) return [];
  const suggestions: LocationSuggestion[] = [];
  for (const item of payload.results) {
    if (typeof item?.place_id !== 'string' || typeof item?.formatted !== 'string') continue;
    const id = item.place_id.trim();
    const label = item.formatted.trim();
    if (!id || !label || suggestions.some((suggestion) => suggestion.id === id)) continue;
    const suggestion: LocationSuggestion = { id, label: label.slice(0, 500) };
    const address = component(item.address_line1, 200);
    const countryCode = component(item.country_code).toUpperCase();
    const region = component(item.state);
    const city = component(item.city);
    const district = component(item.district);
    const municipality = component(item.municipality);
    if (address) suggestion.address = address;
    if (/^[A-Z]{2}$/.test(countryCode)) suggestion.countryCode = countryCode;
    if (region) suggestion.region = region;
    if (city) suggestion.city = city;
    if (district) suggestion.district = district;
    if (municipality) suggestion.municipality = municipality;
    suggestions.push(suggestion);
    if (suggestions.length === 5) break;
  }
  return suggestions;
}

export async function searchGeoapifyLocations(query: string, apiKey: string, fetcher: typeof fetch = fetch): Promise<LocationSuggestion[]> {
  const url = new URL('https://api.geoapify.com/v1/geocode/autocomplete');
  url.search = new URLSearchParams({ text: query, lang: 'es', bias: 'countrycode:cl', format: 'json', limit: '5', apiKey }).toString();
  const response = await fetcher(url.toString(), {
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('geoapify_unavailable');
  return readLocationSuggestions(await response.json());
}
