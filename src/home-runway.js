// Saved runway indices are untrusted. The database orders the longest runway first;
// use the same resolved selection for labels, setup, scenery and actual starts.
export function resolveRunwaySelection(apt, rwy, end) {
  if (!Array.isArray(apt?.runways) || !apt.runways.length) return null;
  const usable = runway => Array.isArray(runway?.ends) && runway.ends.length > 0 && typeof runway.spawn === 'function';
  if (!Number.isInteger(rwy) || rwy < 0 || !usable(apt.runways[rwy])) {
    const longest = apt.runways.indexOf(apt.longest);
    rwy = longest >= 0 && usable(apt.runways[longest]) ? longest : apt.runways.findIndex(usable);
  }
  if (rwy < 0) return null;
  const runway = apt.runways[rwy];
  if (!Number.isInteger(end) || end < 0 || !runway.ends[end]) end = 0;
  if (!runway.ends[end]) return null;
  return { apt, rwy, end, runway, runwayEnd: runway.ends[end] };
}

export const DEFAULT_HOME_AIRPORT = 'LSZH';
export const DEFAULT_HOME_THRESHOLD = '16';

export function resolveHomeRunway(db, saved) {
  if (typeof saved?.ident === 'string') {
    const savedRunway = resolveRunwaySelection(db.get(saved.ident), saved.rwy, saved.end);
    if (savedRunway) return savedRunway;
  }
  // Use the threshold name so an airport database refresh cannot send the first
  // flight out the opposite end or onto a shorter runway.
  const apt = db.get(DEFAULT_HOME_AIRPORT);
  const rwy = apt?.runways?.findIndex(r => r?.ends?.some(e => e.ident === DEFAULT_HOME_THRESHOLD));
  const end = rwy >= 0 ? apt.runways[rwy].ends.findIndex(e => e.ident === DEFAULT_HOME_THRESHOLD) : 0;
  return resolveRunwaySelection(apt, rwy, end) || resolveRunwaySelection(db.get('KBAB'), 0, 1);
}
