import {
  CreateSocialInput,
  Payment,
  SocialSummary,
  UpdateSocialInput,
} from './types';

// The ybc Worker's dashboard API. In dev, Vite proxies /api to it (see vite.config.ts).
export const API_BASE = import.meta.env.VITE_API_URL || '/api';

const TOKEN_KEY = 'auth_token';

export function getAuthToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const token = getAuthToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const res = await fetch(`${API_BASE}${url}`, {
    ...init,
    headers: { ...headers, ...(init?.headers as Record<string, string> || {}) },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let message = text || `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) message = parsed.error;
    } catch {
      // not JSON: use the raw text
    }
    throw new Error(message);
  }
  return res.json();
}

export function login(username: string, password: string): Promise<{ token: string }> {
  return fetchJson<{ token: string }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
}

export function logout(): Promise<{ loggedOut: boolean }> {
  return fetchJson<{ loggedOut: boolean }>('/auth/logout', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function listSocials(): Promise<SocialSummary[]> {
  return fetchJson<SocialSummary[]>('/socials');
}

export function createSocial(payload: CreateSocialInput): Promise<SocialSummary> {
  return fetchJson<SocialSummary>('/socials', { method: 'POST', body: JSON.stringify(payload) });
}

export function updateSocial(id: string, payload: UpdateSocialInput): Promise<SocialSummary> {
  return fetchJson<SocialSummary>(`/socials/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
}

export function deleteSocial(id: string): Promise<{ deleted: boolean }> {
  return fetchJson<{ deleted: boolean }>(`/socials/${id}`, { method: 'DELETE' });
}

export function addPayments(
  socialId: string,
  payload: { participantName?: string; participantNames?: string[]; amount?: number }
): Promise<{ payments: Payment[]; social: SocialSummary }> {
  return fetchJson<{ payments: Payment[]; social: SocialSummary }>(
    `/socials/${socialId}/payments`,
    { method: 'POST', body: JSON.stringify(payload) }
  );
}

export function updatePayment(
  paymentId: string,
  payload: { paid?: boolean; amount?: number; participantName?: string }
): Promise<Payment> {
  return fetchJson<Payment>(`/payments/${paymentId}`, { method: 'PATCH', body: JSON.stringify(payload) });
}

export function deletePayment(paymentId: string): Promise<{ deleted: boolean }> {
  return fetchJson<{ deleted: boolean }>(`/payments/${paymentId}`, { method: 'DELETE' });
}
