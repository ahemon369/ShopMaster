import { refreshCookieOptions } from './auth.controller';

describe('refreshCookieOptions', () => {
  it('production cross-site web/API uses SameSite=None + Secure', () => {
    expect(refreshCookieOptions({ NODE_ENV: 'production' } as never)).toEqual({
      httpOnly: true,
      sameSite: 'none',
      secure: true,
      path: '/api/v1/auth',
    });
  });

  it('local development stays Lax without Secure', () => {
    expect(refreshCookieOptions({ NODE_ENV: 'development' } as never)).toEqual({
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
      path: '/api/v1/auth',
    });
  });
});
