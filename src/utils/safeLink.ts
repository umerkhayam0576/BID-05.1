/**
 * Opens a phone link the server handed back, but only if it really is a phone link. Anything else (a script address, a web page that could
 * be a look-alike) is ignored, so a wrong or tampered answer cannot send the person somewhere unexpected.
 */
export function openDialLink(link: string | null | undefined): boolean {
  if (typeof link !== 'string' || !/^tel:\+?[0-9()\-\s.;,#*]{3,40}$/i.test(link)) return false;
  window.location.href = link;
  return true;
}
