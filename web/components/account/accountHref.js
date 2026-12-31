/**
 * Link to an account-settings tab. The page is also opened by managers inside
 * /manager/as/{id}/..., and there /profile would be the manager's own profile,
 * so it stays on the current workspace path instead.
 */
export function accountHref(pathname, query = {}) {
  const base = pathname?.startsWith('/manager/as/') ? pathname : '/profile';
  const qs = new URLSearchParams(query).toString();
  return qs ? `${base}?${qs}` : base;
}
