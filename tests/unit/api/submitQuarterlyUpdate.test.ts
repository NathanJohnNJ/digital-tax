import { describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/hmrc/userRestrictedAuth/submitQuarterlyUpdate/route';

describe('retired manual replacement submission route', () => {
  it('refuses direct submissions without calling HMRC', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const response = await POST();
    expect(response.status).toBe(410);
    expect((await response.json()).error).toContain('Manual replacement totals are not accepted');
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
