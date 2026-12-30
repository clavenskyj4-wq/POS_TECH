export const PLATFORM_SUPER_ADMIN_EMAIL = 'manofthetech22@gmail.com';

export function isPlatformSuperAdminEmail(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === PLATFORM_SUPER_ADMIN_EMAIL;
}
