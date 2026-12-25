import { isPlatformAdminEmail } from './auth.service';

describe('isPlatformAdminEmail (PLATFORM_ADMIN_EMAILS bootstrap)', () => {
  it('matches exact email case-insensitively with spaces', () => {
    expect(isPlatformAdminEmail('Owner@Example.com', ' owner@example.com , other@x.com ')).toBe(
      true,
    );
  });

  it('rejects non-listed, empty list and empty email', () => {
    expect(isPlatformAdminEmail('a@example.com', 'b@example.com')).toBe(false);
    expect(isPlatformAdminEmail('a@example.com', '')).toBe(false);
    expect(isPlatformAdminEmail('', 'a@example.com')).toBe(false);
    expect(isPlatformAdminEmail('a@example.com.evil.com', 'a@example.com')).toBe(false);
  });
});
