import { InvalidJsonBodyError, readJsonBodyWithLimit, RequestBodyTooLargeError } from '@/lib/http-body';
import { consumeRateLimit } from '@/lib/rate-limit';
import { searchGeoapifyLocations } from '@/lib/geoapify';
import { reserveLocationSearch } from '@/lib/location-search-budget';

export function locationSearchResponse(body: object, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store', ...headers } });
}

export async function searchLocations(request: Request, userId: string, scope: 'admin-location-search' | 'billing-location-search') {
  const json = locationSearchResponse;
  if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    return json({ message: 'La búsqueda debe enviarse como JSON.' }, 415);
  }
  try {
    const body = await readJsonBodyWithLimit(request, 2048);
    if (typeof body.query !== 'string' || body.query.trim().length > 200) return json({ message: 'La búsqueda no es válida.' }, 400);
    const query = body.query.trim();
    if (query.length < 3) return json({ suggestions: [] });
    const apiKey = process.env.GEOAPIFY_API_KEY?.trim();
    if (!apiKey) return json({ configured: false, message: 'Las sugerencias aún no están activadas. Puedes escribir la ubicación.' }, 503);
    const limit = consumeRateLimit({ scope, identifiers: [userId], limit: 60, windowMs: 60 * 1000 });
    if (!limit.allowed) return json({ message: 'Espera un momento antes de buscar otra ubicación.' }, 429, { 'Retry-After': String(limit.retryAfterSeconds) });
    const burst = consumeRateLimit({ scope: 'geoapify-search-burst', identifiers: ['all-admins'], limit: 4, windowMs: 1000 });
    if (!burst.allowed) return json({ message: 'Espera un momento antes de buscar otra ubicación.' }, 429, { 'Retry-After': String(burst.retryAfterSeconds) });
    const budget = await reserveLocationSearch();
    if (!budget.allowed) return json({ message: 'Se alcanzó el límite diario de sugerencias. Puedes escribir la ubicación.', dailyLimitReached: true }, 429, { 'Retry-After': String(budget.retryAfterSeconds) });
    const suggestions = await searchGeoapifyLocations(query, apiKey);
    return json({ suggestions });
  } catch (cause) {
    if (cause instanceof RequestBodyTooLargeError) return json({ message: 'La búsqueda es demasiado larga.' }, 413);
    if (cause instanceof InvalidJsonBodyError) return json({ message: 'La búsqueda no es válida.' }, 400);
    return json({ message: 'Las sugerencias no están disponibles. Puedes escribir la ubicación.' }, 503);
  }
}
