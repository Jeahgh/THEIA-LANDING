import { getCurrentUser } from '@/lib/authz';
import { locationSearchResponse, searchLocations } from '@/lib/location-search';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return locationSearchResponse({ message: 'No autorizado.' }, 401);
  return searchLocations(request, user.id, 'billing-location-search');
}
