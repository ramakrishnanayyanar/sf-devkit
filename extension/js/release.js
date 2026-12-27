// Salesforce releases from the API version: v59 = Winter '24, then Spring, Summer, Winter each year.
const SEASONS = ['Winter', 'Spring', 'Summer'];
// The usual production months (sandbox preview comes about a month earlier).
const PROD_MONTH = { Winter: 'October', Spring: 'February', Summer: 'June' };

/** v68 -> { name: "Winter '27", season: 'Winter', year: 2027 } */
export function releaseOf(apiVersion) {
  const k = Math.floor(Number(apiVersion)) - 59;
  if (!(k >= 0)) return null;
  const season = SEASONS[k % 3]; const yy = 24 + Math.floor(k / 3);
  return { name: `${season} '${yy}`, season, year: 2000 + yy, api: k + 59, usual: `${PROD_MONTH[season]} ${2000 + yy - (season === 'Winter' ? 1 : 0)}` };
}
export const nextRelease = (apiVersion) => releaseOf(Math.floor(Number(apiVersion)) + 1);

/** Salesforce's release notes, and the maintenance calendar of an instance on Trust. */
export const RELEASE_NOTES_URL = 'https://help.salesforce.com/s/articleView?id=release-notes.salesforce_release_notes.htm&type=5';
export const trustUrl = (instance) => (instance ? `https://status.salesforce.com/instances/${encodeURIComponent(instance)}/maintenances` : 'https://status.salesforce.com/');
