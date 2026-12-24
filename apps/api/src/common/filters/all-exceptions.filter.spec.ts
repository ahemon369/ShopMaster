import { AllExceptionsFilter } from './all-exceptions.filter';

function run(exception: unknown) {
  const filter = new AllExceptionsFilter();
  const json = jest.fn();
  const status = jest.fn(() => ({ json }));
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ method: 'POST', url: '/api/v1/auth/login' }),
      getResponse: () => ({ status }),
    }),
  } as never;
  filter.catch(exception, host);
  return { status, json, body: json.mock.calls[0]?.[0] as { error: { code: string } } };
}

describe('AllExceptionsFilter database-unavailable mapping (review fix)', () => {
  it('maps Prisma connection-closed errors to 503 DATABASE_UNAVAILABLE', () => {
    const err = Object.assign(new Error('Server has closed the connection.'), {
      code: 'P1017',
    });
    const { status, body } = run(err);
    expect(status).toHaveBeenCalledWith(503);
    expect(body.error.code).toBe('DATABASE_UNAVAILABLE');
  });

  it('maps pool-timeout P2024 to 503', () => {
    const err = Object.assign(new Error('Timed out fetching a connection'), {
      code: 'P2024',
    });
    expect(run(err).status).toHaveBeenCalledWith(503);
  });

  it('keeps unknown errors as 500 INTERNAL_ERROR without leaking message', () => {
    const { status, body } = run(new Error('boom secret detail'));
    expect(status).toHaveBeenCalledWith(500);
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(body)).not.toContain('boom secret detail');
  });
});
