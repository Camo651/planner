import { randomUUID } from 'crypto';
import { Router } from 'express';
import { createAuthToken, getConfig } from '@planner/common';
import { UserRepository } from '@planner/db';

type GoogleTokenResponse = {
  access_token: string;
  id_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
};

type GoogleUserInfo = {
  sub: string;
  email: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
};

function getGoogleAuthRedirectUri(): string {
  return `${getConfig().PUBLIC_WEBHOOK_BASE_URL}/api/auth/google/callback`;
}

export function createAuthRouter(frontendUrl: string): Router {
  const router = Router();
  const users = new UserRepository();

  router.get('/google', (_req, res) => {
    const config = getConfig();
    if (!config.GOOGLE_CLIENT_ID || !config.GOOGLE_CLIENT_SECRET) {
      res.status(503).json({ error: 'Google sign-in is not configured' });
      return;
    }

    const state = Buffer.from(
      JSON.stringify({ nonce: randomUUID(), frontendUrl }),
    ).toString('base64url');

    const params = new URLSearchParams({
      client_id: config.GOOGLE_CLIENT_ID,
      redirect_uri: getGoogleAuthRedirectUri(),
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'online',
      prompt: 'select_account',
      state,
    });

    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  });

  router.get('/google/callback', async (req, res, next) => {
    try {
      const config = getConfig();
      const code = String(req.query.code ?? '');
      const error = String(req.query.error ?? '');

      if (error) {
        res.redirect(`${frontendUrl}/login?error=${encodeURIComponent(error)}`);
        return;
      }

      if (!code) {
        res.status(400).json({ error: 'Missing authorization code' });
        return;
      }

      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: config.GOOGLE_CLIENT_ID ?? '',
          client_secret: config.GOOGLE_CLIENT_SECRET ?? '',
          grant_type: 'authorization_code',
          code,
          redirect_uri: getGoogleAuthRedirectUri(),
        }),
      });

      if (!tokenResponse.ok) {
        throw new Error(`Google token exchange failed: ${await tokenResponse.text()}`);
      }

      const tokens = (await tokenResponse.json()) as GoogleTokenResponse;
      const profileResponse = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });

      if (!profileResponse.ok) {
        throw new Error(`Google profile fetch failed: ${await profileResponse.text()}`);
      }

      const profile = (await profileResponse.json()) as GoogleUserInfo;
      if (!profile.email || profile.email_verified === false) {
        res.redirect(`${frontendUrl}/login?error=${encodeURIComponent('Google account must have a verified email')}`);
        return;
      }

      const user = await users.findOrCreateFromGoogle({
        googleId: profile.sub,
        email: profile.email.toLowerCase(),
        timezone: 'UTC',
      });

      const jwt = createAuthToken(user.id, user.email);
      res.redirect(`${frontendUrl}/auth/callback?token=${encodeURIComponent(jwt)}`);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
