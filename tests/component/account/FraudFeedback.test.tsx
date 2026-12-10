// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import FraudFeedback from '@/app/components/test/FraudFeedback';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('value-free Sandbox feedback control', () => {
  it('requests the selected API only after a click and displays safe metadata', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ requests: [{
      endpoint: 'UK property cumulative update', method: 'PUT', code: 'INVALID_HEADERS',
      headers: [{ header: 'gov-client-public-port', code: 'MISSING_HEADER', errors: 1, warnings: 0 }],
      crossValidation: [],
    }] }));
    vi.stubGlobal('fetch', fetchMock);
    render(<FraudFeedback />);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('HMRC API'), { target: { value: 'property-business-mtd' } });
    fireEvent.click(screen.getByRole('button', { name: 'Get value-free feedback' }));
    expect(await screen.findByRole('status')).toHaveTextContent('MISSING_HEADER');
    expect(screen.getByRole('status')).toHaveTextContent('API: property-business-mtd');
    expect(fetchMock).toHaveBeenCalledWith('/api/hmrc/fraud/feedback', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ api: 'property-business-mtd' }), cache: 'no-store',
    }));
    fireEvent.change(screen.getByLabelText('HMRC API'), { target: { value: 'obligations-mtd' } });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('does not display upstream error bodies', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: 'private value' }, { status: 403 })));
    render(<FraudFeedback />);
    fireEvent.click(screen.getByRole('button', { name: 'Get value-free feedback' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('HTTP 403'));
    expect(screen.queryByText(/private value/)).not.toBeInTheDocument();
  });
});
